import { NextRequest, NextResponse } from "next/server";
import { db, schema } from "@/lib/db";
import { eq } from "drizzle-orm";
import { getSession } from "@/lib/auth";
import { levelOf } from "@/lib/rbac";
import { storeOwnerScopeIds, sharedStoreIds, adminUserIds, storeInScope } from "@/lib/scope";
import { titleKey } from "@/lib/title-key";
import { cloneDraftValues, matchTemplateByName, sourceTemplateOf, type CloneSrcProduct, type CloneTpl } from "@/lib/store-clone";
import { copyPolicy, copySkus } from "@/lib/shopify-draft";
import { canSeeListing, etsyChainOwner } from "@/lib/listing-access";

export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f-]{36}$/i;

/**
 * POST /api/shopify-products/duplicate { id, title, storeId?, images? }
 *
 * v761 · COPY LISTING: nhân một listing thành BẢN NHÁP mới (không gọi Shopify — sửa ảnh / title rồi Push như
 * mọi bản nháp). Dùng thay template: làm một listing chuẩn, các mẫu sau chỉ việc Copy.
 *
 *  - Nguồn: listing người này MỞ được (cùng luật GET ?id=): admin mọi listing; chủ store mọi listing của store;
 *    seller được share chỉ listing mình tạo.
 *  - Đích: mặc định cùng store; storeId khác phải là store Shopify của mình / được share.
 *  - Mang theo: mô tả, tags, product type, vendor, category, options, variants + giá, ảnh (images=false thì bỏ),
 *    custom options, template. Cùng store thì giữ luôn collections + template đang gắn; sang store khác thì template
 *    khớp theo TÊN, tên store trong nội dung được đổi, collections để trống (ID riêng từng store).
 *  - KHÔNG mang: ID Shopify, handle, SEO, feed copy, dấu AI, video, liên kết Etsy ⇒ bản mới là bản nháp thô của người
 *    copy (created_by = người copy, đơn về người đó; seller sửa được title / mô tả / tags trước khi Push).
 *  - SKU: xem copySkus (SKU riêng của listing gốc không mang sang mẫu mới). Policy: cờ high / medium được giữ.
 *  - Trùng title trong store đích (titleKey) → 409.
 */
export async function POST(req: NextRequest) {
  const session = await getSession();
  if (!session || (await levelOf(session, "products")) < 2) return NextResponse.json({ ok: false, error: "forbidden" }, { status: 403 });
  const b = await req.json().catch(() => null);
  const id = String(b?.id ?? "").trim();
  const title = String(b?.title ?? "").replace(/\s+/g, " ").trim();
  const wantStore = String(b?.storeId ?? "").trim();
  const withImages = b?.images !== false;
  if (!UUID.test(id)) return NextResponse.json({ ok: false, error: "id required" }, { status: 400 });
  if (!title) return NextResponse.json({ ok: false, error: "Title is required" }, { status: 400 });
  if (title.length > 255) return NextResponse.json({ ok: false, error: "Title is too long — Shopify allows 255 characters" }, { status: 400 });
  if (wantStore && !UUID.test(wantStore)) return NextResponse.json({ ok: false, error: "storeId is not valid" }, { status: 400 });

  const [src] = await db.select({ p: schema.shopifyProducts, store: schema.stores })
    .from(schema.shopifyProducts).leftJoin(schema.stores, eq(schema.stores.id, schema.shopifyProducts.storeId))
    .where(eq(schema.shopifyProducts.id, id)).limit(1);
  if (!src || !src.store) return NextResponse.json({ ok: false, error: "listing not found" }, { status: 404 });

  const scopeIds = await storeOwnerScopeIds(session);
  const shared = await sharedStoreIds(scopeIds);
  if (!storeInScope(scopeIds, shared, src.store.sellerId, src.store.id)) return NextResponse.json({ ok: false, error: "forbidden" }, { status: 403 });
  const viewer = { userId: session.sub, role: session.role as string, scopeIds, admins: scopeIds && session.role !== "admin" ? await adminUserIds() : [] };
  let visible = canSeeListing(viewer, { storeSellerId: src.store.sellerId, createdBy: src.p.createdBy });
  if (!visible && session.role === "seller" && !src.p.createdBy) {
    visible = (await etsyChainOwner(src.p.etsyProductId ?? null, src.p.shopifyProductId ?? null)) === session.sub;
  }
  if (!visible) return NextResponse.json({ ok: false, error: "forbidden: you can only copy listings you can open" }, { status: 403 });

  // Store đích
  let target = src.store;
  if (wantStore && wantStore !== src.store.id) {
    const [t] = await db.select().from(schema.stores).where(eq(schema.stores.id, wantStore)).limit(1);
    if (!t || t.marketplace !== "shopify" || (t.status as string) === "deleted") return NextResponse.json({ ok: false, error: "destination is not a Shopify store" }, { status: 400 });
    if (!storeInScope(scopeIds, shared, t.sellerId, t.id)) return NextResponse.json({ ok: false, error: "forbidden: destination store not in your scope" }, { status: 403 });
    target = t;
  }
  const sameStore = target.id === src.store.id;

  // Chống trùng mẫu trong store đích.
  const tk = titleKey(title);
  const catalog = await db.select({ title: schema.shopifyProducts.title, handle: schema.shopifyProducts.handle })
    .from(schema.shopifyProducts).where(eq(schema.shopifyProducts.storeId, target.id));
  const dup = tk ? catalog.find((c) => titleKey(c.title) === tk) : undefined;
  if (dup) {
    return NextResponse.json({ ok: false, error: `A listing with this title already exists on ${target.name}` + (dup.handle ? ` ("${dup.handle}")` : "") + ". Change the title — not copied." }, { status: 409 });
  }

  // Template: cùng store → giữ template đang gắn; khác store → khớp theo TÊN.
  const srcTplRows = await db.select().from(schema.shopifyTemplates).where(eq(schema.shopifyTemplates.storeId, src.store.id));
  const srcTpls = srcTplRows as unknown as (CloneTpl & { variants?: { options?: Record<string, string>; sku?: string }[] })[];
  const srcTpl = sourceTemplateOf({ templateId: src.p.templateId, productType: src.p.productType }, srcTpls) as (CloneTpl & { variants?: { options?: Record<string, string>; sku?: string }[] }) | null;
  let targetTpl: CloneTpl | null = null;
  if (sameStore) {
    targetTpl = src.p.templateId ? (srcTpls.filter((t) => t.id === src.p.templateId)[0] ?? null) : null;
  } else {
    const tRows = await db.select().from(schema.shopifyTemplates).where(eq(schema.shopifyTemplates.storeId, target.id));
    targetTpl = matchTemplateByName(srcTpl, tRows as unknown as CloneTpl[]);
  }

  const base = cloneDraftValues(src.p as unknown as CloneSrcProduct, {
    targetStoreId: target.id, targetStoreName: target.name, sourceStoreName: src.store.name,
    createdBy: session.sub, keepStatus: false, srcTpl, targetTpl,
  });
  const sameProduct = !sameStore && titleKey(src.p.title) === tk;
  const variants = copySkus(base.variants, srcTpl?.variants ?? null, sameProduct);
  const pol = copyPolicy(src.p);
  const [row] = await db.insert(schema.shopifyProducts).values({
    ...base,
    title,
    handle: null,
    status: "DRAFT",
    seoTitle: null, seoDescription: null,
    feedTitle: null, feedDescription: null, feedAt: null, aiAt: null,
    variants,
    images: withImages ? base.images : [],
    // Cùng store: collections (ID còn đúng) + cách ăn theo template giữ nguyên như listing gốc.
    collections: sameStore && Array.isArray(src.p.collections) ? src.p.collections : [],
    personalization: sameStore ? (Array.isArray(src.p.personalization) ? src.p.personalization : null) : base.personalization,
    policyRisk: pol.policyRisk, policyHits: pol.policyHits, policyCheckedAt: pol.policyCheckedAt,
  }).returning({ id: schema.shopifyProducts.id });

  return NextResponse.json({
    ok: true, id: row.id, store: target.name, sameStore,
    template: targetTpl?.name ?? null, images: withImages ? base.images.length : 0, variants: variants.length,
    skusCleared: variants.filter((v, i) => !String(v.sku ?? "") && !!String(base.variants[i]?.sku ?? "")).length,
  });
}
