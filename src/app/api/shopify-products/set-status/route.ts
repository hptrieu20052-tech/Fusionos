import { NextRequest, NextResponse } from "next/server";
import { db, schema } from "@/lib/db";
import { eq, inArray } from "drizzle-orm";
import { getSession } from "@/lib/auth";
import { levelOf } from "@/lib/rbac";
import { storeOwnerScopeIds, sharedStoreIds, storeInScope } from "@/lib/scope";
import { shopHost, type ShopifyCred } from "@/lib/shopify";
import { setProductStatus, listPublications, publishToPublications } from "@/lib/shopify-bulk";
import { fetchOneShopifyProduct } from "@/lib/shopify-products";
import { hitsSummary, type PolicyHit } from "@/lib/policy-scan";
import { auditIsFresh, auditListing } from "@/lib/policy-audit";
import { canEditListing } from "@/lib/listing-access";
import { sellerActivateStoreIds } from "@/lib/store-flags";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

const UUID = /^[0-9a-f-]{36}$/i;
const MAX_IDS = 5;
const short = (e: unknown) => String((e as Error)?.message ?? e).slice(0, 220);

/**
 * POST /api/shopify-products/set-status { ids (≤5), status: "ACTIVE" | "DRAFT" }
 *
 * v763 · SELLER TỰ BẬT ACTIVE / đưa về DRAFT listing của mình (trước đây chỉ admin, qua More actions).
 *
 * Ai được gọi:
 *   - admin / role không giới hạn store: mọi listing trong tầm nhìn, không qua các cổng bên dưới.
 *   - seller: listing MÌNH tạo (hoặc store mình làm chủ) VÀ store phải bật "Sellers can set their own listings Active"
 *     (Stores → Edit store; lib/store-flags). Store chưa bật → 403.
 *
 * Cổng khi SELLER bật ACTIVE (theo thứ tự, lỗi nào báo lỗi đó, không bật):
 *   1. Listing đã lên Shopify (có GID) — chưa thì Push trước.
 *   2. Có ít nhất 1 ảnh, và mọi variant có giá > 0.
 *   3. AI POLICY CHECK: chưa soi, hoặc listing đã sửa sau lần soi → soi lại ngay tại đây (ảnh + chữ). Kết quả HIGH
 *      (thương hiệu, nhân vật có bản quyền, tên / hình người nổi tiếng…) → CHẶN, chỉ admin quyết định được.
 *      Không chạy được policy check → cũng chặn (không bật "mù").
 * Bật xong: nếu sản phẩm chưa có link storefront thì đăng lên kênh Online Store và đọc lại link — nút Copy link có ngay.
 */
export async function POST(req: NextRequest) {
  const session = await getSession();
  if (!session || (await levelOf(session, "products")) < 2) return NextResponse.json({ ok: false, error: "forbidden" }, { status: 403 });
  const b = await req.json().catch(() => null);
  const status = String(b?.status ?? "").toUpperCase();
  if (status !== "ACTIVE" && status !== "DRAFT") return NextResponse.json({ ok: false, error: "status must be ACTIVE or DRAFT" }, { status: 400 });
  const ids = Array.from(new Set((Array.isArray(b?.ids) ? b.ids : []).map(String).filter((x: string) => UUID.test(x)))).slice(0, MAX_IDS) as string[];
  if (!ids.length) return NextResponse.json({ ok: false, error: "ids required" }, { status: 400 });
  const deadline = Date.now() + 280_000;

  const rows = await db.select({ p: schema.shopifyProducts, cred: schema.stores.apiCredentials, storeSeller: schema.stores.sellerId, sStoreId: schema.stores.id, storeName: schema.stores.name, mk: schema.stores.marketplace })
    .from(schema.shopifyProducts).leftJoin(schema.stores, eq(schema.stores.id, schema.shopifyProducts.storeId))
    .where(inArray(schema.shopifyProducts.id, ids));
  if (!rows.length) return NextResponse.json({ ok: false, error: "listing not found" }, { status: 404 });

  const scopeIds = await storeOwnerScopeIds(session);
  const shared = await sharedStoreIds(scopeIds);
  if (rows.some((r) => !r.sStoreId || !storeInScope(scopeIds, shared, r.storeSeller, r.sStoreId))) return NextResponse.json({ ok: false, error: "forbidden" }, { status: 403 });
  const restricted = session.role !== "admin" && !!scopeIds;
  const viewer = { userId: session.sub, role: session.role as string, scopeIds, admins: [] as string[] };
  if (rows.some((r) => !canEditListing(viewer, { storeSellerId: r.storeSeller, createdBy: r.p.createdBy }))) {
    return NextResponse.json({ ok: false, error: "forbidden: you can only change the status of listings you created" }, { status: 403 });
  }
  if (restricted) {
    const allowed = await sellerActivateStoreIds();
    const off = rows.filter((r) => allowed.indexOf(String(r.sStoreId)) < 0)[0];
    if (off) return NextResponse.json({ ok: false, error: `forbidden: ${off.storeName ?? "this store"} does not let sellers change listing status — ask an admin` }, { status: 403 });
  }

  const results: { id: string; title: string; ok: boolean; status?: string; risk?: string; url?: string | null; error?: string }[] = [];
  const osCache: Record<string, string | null> = {};
  const onlineStore = async (cred: ShopifyCred): Promise<string | null> => {
    const host = shopHost(cred);
    if (!(host in osCache)) {
      try { const l = await listPublications(cred); const os = l.filter((x) => x.name.trim().toLowerCase() === "online store")[0]; osCache[host] = os ? os.id : null; }
      catch { osCache[host] = null; }
    }
    return osCache[host];
  };

  for (const r of rows) {
    const fail = (error: string, risk?: string) => { results.push({ id: r.p.id, title: r.p.title, ok: false, error, ...(risk ? { risk } : {}) }); };
    const cred = (r.cred ?? {}) as ShopifyCred;
    if (r.mk !== "shopify" || !shopHost(cred) || !(cred.adminToken || (cred.clientId && cred.clientSecret))) { fail("This store has no Shopify API connected"); continue; }
    const gid = String(r.p.shopifyProductId ?? "");
    try {
      if (status === "DRAFT") {
        if (gid) await setProductStatus(cred, gid, "DRAFT");
        // Đổi status KHÔNG phải sửa nội dung → không đụng updated_at (auditIsFresh dựa vào cột đó để biết listing có bị sửa sau lần soi).
        await db.update(schema.shopifyProducts).set({ status: "DRAFT" }).where(eq(schema.shopifyProducts.id, r.p.id));
        results.push({ id: r.p.id, title: r.p.title, ok: true, status: "DRAFT" });
        continue;
      }
      // ---- ACTIVE
      if (!gid) { fail("Push this listing to Shopify first, then set it Active"); continue; }
      let risk = String(r.p.policyRisk ?? "");
      if (restricted) {
        const imgs = (Array.isArray(r.p.images) ? r.p.images : []) as { src?: string }[];
        if (!imgs.some((im) => /^https?:\/\//i.test(String(im?.src ?? "")))) { fail("Add at least one photo before setting it Active"); continue; }
        const vars = (Array.isArray(r.p.variants) ? r.p.variants : []) as { price?: string }[];
        if (!vars.length || vars.some((v) => !(parseFloat(String(v?.price ?? "0")) > 0))) { fail("Every variant needs a price above 0 before it can be Active"); continue; }
        let hits = (Array.isArray(r.p.policyHits) ? r.p.policyHits : []) as PolicyHit[];
        if (!auditIsFresh({ policyRisk: r.p.policyRisk, policyCheckedAt: r.p.policyCheckedAt, updatedAt: r.p.updatedAt })) {
          try {
            const a = await auditListing({
              id: r.p.id, title: r.p.title, bodyHtml: r.p.bodyHtml, tags: r.p.tags, images: r.p.images, seoTitle: r.p.seoTitle, seoDescription: r.p.seoDescription,
              feedTitle: r.p.feedTitle, feedDescription: r.p.feedDescription, productType: r.p.productType, vendor: r.p.vendor,
            }, { timeoutMs: Math.max(8000, deadline - Date.now() - 20000) });
            risk = a.risk; hits = a.findings;
          } catch (e) {
            fail("The policy check could not run, so the listing was not activated — try again, or ask an admin (" + short(e) + ")");
            continue;
          }
        }
        if (risk === "high") {
          fail("BLOCKED — the policy check found HIGH risk: " + (hitsSummary(hits) || "see the risk details on the listing") + ". Fix the listing and try again; only an admin can activate it as it is.", "high");
          continue;
        }
      }
      await setProductStatus(cred, gid, "ACTIVE");
      await db.update(schema.shopifyProducts).set({ status: "ACTIVE" }).where(eq(schema.shopifyProducts.id, r.p.id));
      // Link storefront: sản phẩm chưa nằm trên Online Store thì đăng lên rồi đọc lại (lỗi ở bước này không huỷ việc đã Active).
      let url: string | null = r.p.onlineStoreUrl ?? null;
      let note = "";
      try {
        let fresh = await fetchOneShopifyProduct(cred, gid);
        if (fresh && !fresh.onlineStoreUrl) {
          const os = await onlineStore(cred);
          if (os) { await publishToPublications(cred, gid, [os]); fresh = await fetchOneShopifyProduct(cred, gid); }
          else note = "Active, but the Online Store channel was not found — publish it in Shopify";
        }
        if (fresh) {
          url = fresh.onlineStoreUrl ?? null;
          await db.update(schema.shopifyProducts).set({ onlineStoreUrl: url, handle: fresh.handle || r.p.handle, status: fresh.status || "ACTIVE" }).where(eq(schema.shopifyProducts.id, r.p.id));
        }
      } catch (e) { note = "Active, but the store link could not be read yet: " + short(e); }
      results.push({ id: r.p.id, title: r.p.title, ok: true, status: "ACTIVE", url, ...(risk ? { risk } : {}), ...(note ? { error: note } : {}) });
    } catch (e) { fail(short(e)); }
  }

  const done = results.filter((x) => x.ok).length;
  return NextResponse.json({ ok: done > 0, done, failed: results.length - done, results });
}
