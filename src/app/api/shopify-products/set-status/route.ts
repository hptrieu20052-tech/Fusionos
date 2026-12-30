import { NextRequest, NextResponse } from "next/server";
import { db, schema } from "@/lib/db";
import { eq, inArray } from "drizzle-orm";
import { getSession } from "@/lib/auth";
import { levelOf } from "@/lib/rbac";
import { storeOwnerScopeIds, sharedStoreIds, storeInScope } from "@/lib/scope";
import { shopHost, type ShopifyCred } from "@/lib/shopify";
import { setProductStatus } from "@/lib/shopify-bulk";
import { channelFinder, ensureStoreLink } from "@/lib/storefront-link";
import { hitsSummary, type PolicyHit } from "@/lib/policy-scan";
import { canEditListing } from "@/lib/listing-access";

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
 *   - seller: listing MÌNH tạo, hoặc mọi listing của store mình làm chủ — trên BẤT KỲ store nào seller được gắn
 *     (chủ store / được share). v765 · bỏ công tắc theo từng store của v763 (user: "seller nào được gắn vào store thì
 *     có quyền listing, chỉnh sửa listing").
 *
 * Cổng khi SELLER bật ACTIVE (theo thứ tự, lỗi nào báo lỗi đó, không bật):
 *   1. Listing đã lên Shopify (có GID) — chưa thì Push trước.
 *   2. Có ít nhất 1 ảnh, và mọi variant có giá > 0.
 *   3. v768 · KHÔNG còn chạy AI policy check ở đây. Chỉ chặn khi listing ĐÃ mang cờ HIGH từ một lần soi trước
 *      (admin chạy AI policy check ở More actions) — cùng luật với /push. Listing chưa soi → bật thẳng.
 * Bật xong: đăng sản phẩm lên TẤT CẢ kênh bán của store (v766 — Online Store, Shop, Google & YouTube…) và đọc lại link
 * storefront — nút Copy link có ngay.
 */
export async function POST(req: NextRequest) {
  const session = await getSession();
  if (!session || (await levelOf(session, "products")) < 2) return NextResponse.json({ ok: false, error: "forbidden" }, { status: 403 });
  const b = await req.json().catch(() => null);
  const status = String(b?.status ?? "").toUpperCase();
  if (status !== "ACTIVE" && status !== "DRAFT") return NextResponse.json({ ok: false, error: "status must be ACTIVE or DRAFT" }, { status: 400 });
  const ids = Array.from(new Set((Array.isArray(b?.ids) ? b.ids : []).map(String).filter((x: string) => UUID.test(x)))).slice(0, MAX_IDS) as string[];
  if (!ids.length) return NextResponse.json({ ok: false, error: "ids required" }, { status: 400 });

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

  const results: { id: string; title: string; ok: boolean; status?: string; risk?: string; url?: string | null; error?: string }[] = [];
  const channels = channelFinder();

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
      const risk = String(r.p.policyRisk ?? "");
      if (restricted) {
        const imgs = (Array.isArray(r.p.images) ? r.p.images : []) as { src?: string }[];
        if (!imgs.some((im) => /^https?:\/\//i.test(String(im?.src ?? "")))) { fail("Add at least one photo before setting it Active"); continue; }
        const vars = (Array.isArray(r.p.variants) ? r.p.variants : []) as { price?: string }[];
        if (!vars.length || vars.some((v) => !(parseFloat(String(v?.price ?? "0")) > 0))) { fail("Every variant needs a price above 0 before it can be Active"); continue; }
        // v768 · KHÔNG chạy AI policy check lúc bật Active nữa (user: "Bỏ qua bước check policy đi" — bước này còn làm
        // seller kẹt hẳn khi model AI không gọi được). Chỉ còn dùng kết quả ĐÃ LƯU: listing từng bị một lần soi trước
        // đó gắn HIGH thì seller vẫn không bật được (cùng luật với /push từ v179); listing chưa soi thì bật thẳng.
        const hits = (Array.isArray(r.p.policyHits) ? r.p.policyHits : []) as PolicyHit[];
        if (risk === "high") {
          fail("BLOCKED — this listing was flagged HIGH risk by an earlier policy check: " + (hitsSummary(hits) || "see the risk details on the listing") + ". Only an admin can activate it as it is.", "high");
          continue;
        }
      }
      await setProductStatus(cred, gid, "ACTIVE");
      await db.update(schema.shopifyProducts).set({ status: "ACTIVE" }).where(eq(schema.shopifyProducts.id, r.p.id));
      // Link storefront: sản phẩm chưa nằm trên Online Store thì đăng lên rồi đọc lại (lỗi ở bước này không huỷ việc đã Active).
      let url: string | null = r.p.onlineStoreUrl ?? null;
      const link = await ensureStoreLink(cred, gid, channels);
      const note = link.note;
      if (link.read) {
        url = link.url;
        await db.update(schema.shopifyProducts).set({ onlineStoreUrl: url, handle: link.handle || r.p.handle, status: link.status || "ACTIVE" }).where(eq(schema.shopifyProducts.id, r.p.id));
      }
      results.push({ id: r.p.id, title: r.p.title, ok: true, status: "ACTIVE", url, ...(risk ? { risk } : {}), ...(note ? { error: note } : {}) });
    } catch (e) { fail(short(e)); }
  }

  const done = results.filter((x) => x.ok).length;
  return NextResponse.json({ ok: done > 0, done, failed: results.length - done, results });
}
