import { NextRequest, NextResponse } from "next/server";
import { db, schema } from "@/lib/db";
import { eq } from "drizzle-orm";
import { getSession } from "@/lib/auth";
import { levelOf } from "@/lib/rbac";
import { storeOwnerScopeIds, sharedStoreIds, storeInScope } from "@/lib/scope";
import { wooApi, wooConfigured, type WooCred } from "@/lib/woocommerce";
import { payloadOf } from "@/lib/personalization";
import { titleKey } from "@/lib/title-key";
import type { Template } from "@/lib/shopify-template";
import type { SyncedImage, SyncedOption, SyncedVariant } from "@/lib/shopify-products";
import { deent, draftTags, fromWoo, strv, wooCustomToPQ } from "@/lib/woo-to-shopify";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * POST /api/woo-products/push-shopify { storeId, productIds: number[], shopifyStoreId, templateId? }
 *
 * v752 · "Copy to Shopify" trên Manage Products · WooCommerce.
 * Cùng luật với Etsy → Shopify (etsy-products/push-shopify): KHÔNG gọi Shopify. Mỗi sản phẩm Woo
 * được STAGE thành BẢN NHÁP trong Manage Products · Shopify (shopify_products, shopify_product_id = '').
 * Hoàn thiện ở đó rồi bấm Push bên ĐÓ mới tạo thật trên Shopify.
 *
 * Bản nháp mang theo: title, mô tả (HTML của Woo), ảnh (URL trên store Woo — Push sẽ upload),
 * tags = tags Woo + tên category (để lập collection tự động theo tag), Custom options của listing
 * (meta _custom_options) → personalization, handle = slug Woo.
 * Options / variants / giá: theo TEMPLATE Shopify nếu chọn; không chọn thì 1 variant theo giá Woo
 * (sản phẩm Woo ở đây là sản phẩm đơn — Style/Size/Color do plugin Product Types sinh, không nằm
 * trong sản phẩm nên không chép được).
 *
 * Chống trùng: bản nháp cũ có cùng handle ở store đích → GHI ĐÈ; đã lên Shopify thật → từ chối;
 * trùng mẫu (titleKey) với sản phẩm khác của store đích → từ chối.
 */
const UUID = /^[0-9a-f-]{36}$/i;
// Options + variants theo TEMPLATE Shopify (y hệt etsy-products/push-shopify · fromTemplate).
function fromTemplate(tpl: Template): { options: SyncedOption[]; variants: SyncedVariant[] } {
  const options: SyncedOption[] = tpl.options.map((o, i) => ({ name: o.name, position: i + 1, values: o.values.slice() }));
  const cartesian = (): Record<string, string>[] => tpl.options.reduce<Record<string, string>[]>(
    (acc, opt) => acc.flatMap((c) => opt.values.map((v) => ({ ...c, [opt.name]: v }))), [{}]);
  const key = (o: Record<string, string>) => Object.keys(o).sort().map((k) => `${k}=${o[k]}`).join("|");
  const priceMap = new Map(tpl.variants.map((v) => [key(v.options), v]));
  const combos = tpl.variants.length ? tpl.variants.map((v) => v.options) : (tpl.options.length ? cartesian() : [{}]);
  const variants: SyncedVariant[] = combos.slice(0, 100).map((opts) => {
    const hit = priceMap.get(key(opts));
    const sel = tpl.options.map((o) => ({ name: o.name, value: opts[o.name] ?? "" })).filter((x) => x.value);
    return {
      id: "", title: sel.map((s) => s.value).join(" / ") || "Default Title", selectedOptions: sel,
      price: hit?.price && /^\d/.test(String(hit.price)) ? String(hit.price) : "0.00",
      compareAtPrice: null, sku: String(hit?.sku ?? ""), barcode: "", inventoryItemId: null, inventoryQty: null,
    };
  });
  return { options, variants };
}

type Res = { id: number; title: string; ok: boolean; error?: string };

export async function POST(req: NextRequest) {
  const session = await getSession();
  if (!session || (await levelOf(session, "products")) < 2) {
    return NextResponse.json({ ok: false, error: "forbidden" }, { status: 403 });
  }
  const b = await req.json().catch(() => null);
  const wooStoreId = strv(b?.storeId);
  const shopStoreId = strv(b?.shopifyStoreId);
  const templateId = UUID.test(strv(b?.templateId)) ? strv(b?.templateId) : "";
  const ids: number[] = [];
  for (const x of (Array.isArray(b?.productIds) ? b.productIds : []) as unknown[]) {
    const n = Math.floor(Number(x));
    if (n > 0 && ids.indexOf(n) < 0) ids.push(n);
  }
  if (!UUID.test(wooStoreId) || !UUID.test(shopStoreId) || !ids.length) {
    return NextResponse.json({ ok: false, error: "storeId + shopifyStoreId + productIds required" }, { status: 400 });
  }
  const batch = ids.slice(0, 50);

  const scopeIds = await storeOwnerScopeIds(session);

  // Store Woo nguồn — cùng luật xem với Manage Products · WooCommerce (chủ store hoặc được share).
  const [ws] = await db.select().from(schema.stores).where(eq(schema.stores.id, wooStoreId)).limit(1);
  if (!ws || ws.marketplace !== "woocommerce") return NextResponse.json({ ok: false, error: "source store is not WooCommerce" }, { status: 400 });
  if (scopeIds && !(ws.sellerId && scopeIds.includes(ws.sellerId))) {
    const shared = await sharedStoreIds(scopeIds);
    if (!shared.includes(ws.id)) return NextResponse.json({ ok: false, error: "forbidden: source store not in your scope" }, { status: 403 });
  }
  const cred = (((ws.apiCredentials ?? {}) as Record<string, unknown>).woocommerce ?? {}) as WooCred;
  if (!wooConfigured(cred)) return NextResponse.json({ ok: false, error: "Source store has no WooCommerce API configured" }, { status: 400 });

  // Store Shopify đích — stage không gọi Shopify nên không cần credentials, chỉ cần đúng store.
  const [store] = await db.select().from(schema.stores).where(eq(schema.stores.id, shopStoreId)).limit(1);
  if (!store || store.marketplace !== "shopify" || (store.status as string) === "deleted") {
    return NextResponse.json({ ok: false, error: "target store is not Shopify" }, { status: 400 });
  }
  // v755 · store đích: của mình HOẶC được share (store_members) — nhiều seller cùng list 1 store.
  // Bản nháp mang created_by = người bấm Copy ⇒ ai list người đó thấy/sửa, đơn về người đó.
  if (!storeInScope(scopeIds, await sharedStoreIds(scopeIds), store.sellerId, store.id)) {
    return NextResponse.json({ ok: false, error: "forbidden: target store not in your scope" }, { status: 403 });
  }

  let tpl: Template | null = null;
  if (templateId) {
    const [t] = await db.select().from(schema.shopifyTemplates).where(eq(schema.shopifyTemplates.id, templateId)).limit(1);
    if (!t) return NextResponse.json({ ok: false, error: "template not found" }, { status: 404 });
    if (t.storeId !== shopStoreId) return NextResponse.json({ ok: false, error: "template belongs to another store — pick a template of the destination store" }, { status: 400 });
    tpl = t as unknown as Template;
  }

  // Đọc sản phẩm trên store Woo (1 lệnh cho cả lô).
  let raw: Record<string, unknown>[] = [];
  try {
    const j = await wooApi(cred, `products?include=${batch.join(",")}&per_page=${batch.length}`);
    raw = Array.isArray(j) ? (j as Record<string, unknown>[]) : [];
  } catch (e) {
    return NextResponse.json({ ok: false, error: "WooCommerce: " + String((e as Error)?.message ?? e).slice(0, 200) }, { status: 502 });
  }
  const byId: Record<number, Record<string, unknown>> = {};
  for (const p of raw) byId[Number(p.id) || 0] = p;

  // Catalog của store đích: chống trùng theo handle (bản nháp cũ) và theo titleKey (trùng mẫu).
  const catalog = await db.select({
    id: schema.shopifyProducts.id, title: schema.shopifyProducts.title,
    handle: schema.shopifyProducts.handle, gid: schema.shopifyProducts.shopifyProductId,
  }).from(schema.shopifyProducts).where(eq(schema.shopifyProducts.storeId, shopStoreId));
  const byHandle: Record<string, { id: string; gid: string }> = {};
  const byTitle: Record<string, { id: string; handle: string | null }> = {};
  for (const c of catalog) {
    if (c.handle && !byHandle[c.handle]) byHandle[c.handle] = { id: c.id, gid: c.gid };
    const k = titleKey(c.title);
    if (k && !byTitle[k]) byTitle[k] = { id: c.id, handle: c.handle };
  }

  const results: Res[] = [];
  let staged = 0;
  for (const id of batch) {
    const p = byId[id];
    if (!p) { results.push({ id, title: `#${id}`, ok: false, error: "not found on the WooCommerce store" }); continue; }
    const title = deent(strv(p.name));
    try {
      if (!title) { results.push({ id, title: `#${id}`, ok: false, error: "product has no title" }); continue; }
      const handle = strv(p.slug) || null;
      const cur = handle ? byHandle[handle] : undefined;
      if (cur && cur.gid) {
        results.push({ id, title, ok: false, error: "already on Shopify — edit it in Manage Products · Shopify" });
        continue;
      }
      const tk = titleKey(title);
      const dup = tk ? byTitle[tk] : undefined;
      if (dup && (!cur || dup.id !== cur.id)) {
        results.push({ id, title, ok: false, error: `duplicate design — already on this store as "${dup.handle ?? "?"}". Not copied.` });
        continue;
      }

      const built = tpl ? fromTemplate(tpl) : fromWoo(p);
      const images: SyncedImage[] = ((Array.isArray(p.images) ? p.images : []) as Record<string, unknown>[])
        .map((i) => strv(i.src)).filter((u) => /^https?:\/\//i.test(u)).slice(0, 20)
        .map((src, i) => ({ id: "", src, altText: "", position: i + 1 }));
      const meta = (Array.isArray(p.meta_data) ? p.meta_data : []) as Record<string, unknown>[];
      const customRaw = strv(meta.find((m) => strv(m.key) === "_custom_options")?.value);
      const persFields = payloadOf(wooCustomToPQ(customRaw));

      const draft = {
        storeId: shopStoreId,
        handle,
        title,
        bodyHtml: strv(p.description),
        vendor: store.name,
        productType: (tpl?.productType ?? "").trim(),
        tags: draftTags(p),
        status: "DRAFT",
        options: built.options,
        variants: built.variants,
        images,
        personalization: persFields.length ? persFields : null,
        templateId: templateId || null,
        createdBy: session.sub,
        policyRisk: null, policyHits: null, policyCheckedAt: null, // chưa audit — quét bằng AI trước khi Push
        dirty: true,
        updatedAt: new Date(),
      };

      if (cur) {
        await db.update(schema.shopifyProducts).set(draft).where(eq(schema.shopifyProducts.id, cur.id));
      } else {
        const [row] = await db.insert(schema.shopifyProducts).values({ ...draft, shopifyProductId: "" }).returning({ id: schema.shopifyProducts.id });
        // ghi vào catalog trong bộ nhớ để 2 sản phẩm trùng mẫu trong CÙNG một lô không lọt cả hai
        if (handle) byHandle[handle] = { id: row.id, gid: "" };
        if (tk) byTitle[tk] = { id: row.id, handle };
      }
      staged++;
      results.push({ id, title, ok: true });
    } catch (e) {
      results.push({ id, title: title || `#${id}`, ok: false, error: String((e as Error)?.message ?? e).slice(0, 200) });
    }
  }

  return NextResponse.json({
    ok: staged > 0, created: staged, failed: results.length - staged, store: store.name,
    skipped: ids.length - batch.length, // quá 50 sản phẩm một lần thì phần dư chưa xử lý
    results,
  });
}
