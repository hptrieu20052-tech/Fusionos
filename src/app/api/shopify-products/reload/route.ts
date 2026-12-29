import { NextRequest, NextResponse } from "next/server";
import { db, schema } from "@/lib/db";
import { eq } from "drizzle-orm";
import { getSession } from "@/lib/auth";
import { levelOf } from "@/lib/rbac";
import { storeOwnerScopeIds, sharedStoreIds, storeInScope } from "@/lib/scope";
import { shopHost, type ShopifyCred } from "@/lib/shopify";
import { fetchOneShopifyProduct } from "@/lib/shopify-products";
import { canEditListing } from "@/lib/listing-access";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * POST /api/shopify-products/reload { id }
 *
 * v765 · BỎ bản sửa đang lưu trong FUSION của MỘT listing và nạp lại từ Shopify. Sync cả store cố ý không đè listing
 * đang dirty (để không mất chỉnh sửa chưa Push) — nên khi bản local hỏng (variant mất ID Shopify sau khi sửa Options,
 * giá bị đổi nhầm…) trước đây không có cách nào quay lại. Chỉ thay những cột đọc từ Shopify; custom options, feed,
 * template, người tạo, kết quả policy giữ nguyên. Quyền: như sửa listing (admin / chủ store / người tạo).
 */
export async function POST(req: NextRequest) {
  const session = await getSession();
  if (!session || (await levelOf(session, "products")) < 2) return NextResponse.json({ ok: false, error: "forbidden" }, { status: 403 });
  const b = await req.json().catch(() => null);
  const id = String(b?.id ?? "");
  if (!/^[0-9a-f-]{36}$/i.test(id)) return NextResponse.json({ ok: false, error: "id required" }, { status: 400 });

  const [r] = await db.select({ p: schema.shopifyProducts, cred: schema.stores.apiCredentials, storeSeller: schema.stores.sellerId, sStoreId: schema.stores.id, mk: schema.stores.marketplace })
    .from(schema.shopifyProducts).leftJoin(schema.stores, eq(schema.stores.id, schema.shopifyProducts.storeId))
    .where(eq(schema.shopifyProducts.id, id)).limit(1);
  if (!r) return NextResponse.json({ ok: false, error: "listing not found" }, { status: 404 });
  const scopeIds = await storeOwnerScopeIds(session);
  const shared = await sharedStoreIds(scopeIds);
  if (!r.sStoreId || !storeInScope(scopeIds, shared, r.storeSeller, r.sStoreId)) return NextResponse.json({ ok: false, error: "forbidden" }, { status: 403 });
  const viewer = { userId: session.sub, role: session.role as string, scopeIds, admins: [] as string[] };
  if (!canEditListing(viewer, { storeSellerId: r.storeSeller, createdBy: r.p.createdBy })) {
    return NextResponse.json({ ok: false, error: "forbidden: you can only reload listings you created" }, { status: 403 });
  }
  const gid = String(r.p.shopifyProductId ?? "");
  if (!gid) return NextResponse.json({ ok: false, error: "This listing is not on Shopify yet, so there is nothing to reload" }, { status: 400 });
  const cred = (r.cred ?? {}) as ShopifyCred;
  if (r.mk !== "shopify" || !shopHost(cred) || !(cred.adminToken || (cred.clientId && cred.clientSecret))) {
    return NextResponse.json({ ok: false, error: "This store has no Shopify API connected" }, { status: 400 });
  }

  let fresh: Awaited<ReturnType<typeof fetchOneShopifyProduct>> = null;
  try { fresh = await fetchOneShopifyProduct(cred, gid); }
  catch (e) { return NextResponse.json({ ok: false, error: "Could not read the product from Shopify: " + String((e as Error)?.message ?? e).slice(0, 200) }, { status: 502 }); }
  if (!fresh) return NextResponse.json({ ok: false, error: "This product no longer exists on Shopify" }, { status: 404 });

  await db.update(schema.shopifyProducts).set({
    handle: fresh.handle, title: fresh.title, bodyHtml: fresh.bodyHtml, vendor: fresh.vendor, productType: fresh.productType,
    tags: fresh.tags, status: fresh.status, seoTitle: fresh.seoTitle, seoDescription: fresh.seoDescription,
    category: fresh.category, collections: fresh.collections, options: fresh.options,
    variants: fresh.variants, images: fresh.images,
    onlineStoreUrl: fresh.onlineStoreUrl, totalInventory: fresh.totalInventory,
    dirty: false, syncedAt: new Date(), updatedAt: new Date(),
  }).where(eq(schema.shopifyProducts.id, id));
  return NextResponse.json({ ok: true, variants: Array.isArray(fresh.variants) ? fresh.variants.length : 0, status: fresh.status });
}
