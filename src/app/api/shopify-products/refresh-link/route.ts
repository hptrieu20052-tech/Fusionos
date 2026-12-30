import { NextRequest, NextResponse } from "next/server";
import { db, schema } from "@/lib/db";
import { eq, inArray } from "drizzle-orm";
import { getSession } from "@/lib/auth";
import { levelOf } from "@/lib/rbac";
import { storeOwnerScopeIds, sharedStoreIds, storeInScope } from "@/lib/scope";
import { shopHost, type ShopifyCred } from "@/lib/shopify";
import { fetchOneShopifyProduct } from "@/lib/shopify-products";
import { canEditListing } from "@/lib/listing-access";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const UUID = /^[0-9a-f-]{36}$/i;
const MAX_IDS = 10;

/**
 * POST /api/shopify-products/refresh-link { ids (≤10) }
 *
 * v769 · ĐỌC LẠI link storefront + status của vài listing từ Shopify (seller không có nút Sync nên listing đang Active mà
 * FUSION chưa có link thì không cách nào lấy). CHỈ ĐỌC Shopify — không đăng kênh, không đổi status trên Shopify, không
 * đụng nội dung / cờ dirty; chỉ ghi 3 cột local: online_store_url, handle, status. Trang Manage Products tự gọi sau khi
 * nạp danh sách cho các dòng Active chưa có link. Quyền: listing người gọi sửa được (admin / chủ store / người tạo).
 * Listing ngoài quyền bị bỏ qua êm (không lộ gì), không làm hỏng cả lô.
 */
export async function POST(req: NextRequest) {
  const session = await getSession();
  if (!session || (await levelOf(session, "products")) < 1) return NextResponse.json({ ok: false, error: "forbidden" }, { status: 403 });
  const b = await req.json().catch(() => null);
  const ids = Array.from(new Set((Array.isArray(b?.ids) ? b.ids : []).map(String).filter((x: string) => UUID.test(x)))).slice(0, MAX_IDS) as string[];
  if (!ids.length) return NextResponse.json({ ok: false, error: "ids required" }, { status: 400 });
  const deadline = Date.now() + 45_000;

  const rows = await db.select({ p: schema.shopifyProducts, cred: schema.stores.apiCredentials, storeSeller: schema.stores.sellerId, sStoreId: schema.stores.id, mk: schema.stores.marketplace })
    .from(schema.shopifyProducts).leftJoin(schema.stores, eq(schema.stores.id, schema.shopifyProducts.storeId))
    .where(inArray(schema.shopifyProducts.id, ids));
  const scopeIds = await storeOwnerScopeIds(session);
  const shared = await sharedStoreIds(scopeIds);
  const viewer = { userId: session.sub, role: session.role as string, scopeIds, admins: [] as string[] };

  const results: { id: string; url: string | null; status: string; changed: boolean }[] = [];
  for (const r of rows) {
    if (Date.now() > deadline) break;
    if (!r.sStoreId || !storeInScope(scopeIds, shared, r.storeSeller, r.sStoreId)) continue;
    if (!canEditListing(viewer, { storeSellerId: r.storeSeller, createdBy: r.p.createdBy })) continue;
    const gid = String(r.p.shopifyProductId ?? "");
    const cred = (r.cred ?? {}) as ShopifyCred;
    if (!gid || r.mk !== "shopify" || !shopHost(cred) || !(cred.adminToken || (cred.clientId && cred.clientSecret))) continue;
    try {
      const fresh = await fetchOneShopifyProduct(cred, gid);
      if (!fresh) continue;
      const url = fresh.onlineStoreUrl ?? null;
      const status = String(fresh.status || r.p.status || "");
      const changed = url !== (r.p.onlineStoreUrl ?? null) || status !== String(r.p.status ?? "") || (!!fresh.handle && fresh.handle !== r.p.handle);
      // Không đụng updated_at / dirty: đây không phải sửa nội dung.
      if (changed) await db.update(schema.shopifyProducts).set({ onlineStoreUrl: url, handle: fresh.handle || r.p.handle, status }).where(eq(schema.shopifyProducts.id, r.p.id));
      results.push({ id: r.p.id, url, status, changed });
    } catch { /* một sản phẩm đọc lỗi không chặn các sản phẩm còn lại */ }
  }
  return NextResponse.json({ ok: true, changed: results.filter((x) => x.changed).length, results });
}
