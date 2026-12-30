import { NextRequest, NextResponse } from "next/server";
import { db, schema } from "@/lib/db";
import { eq } from "drizzle-orm";
import { getSession } from "@/lib/auth";
import { levelOf } from "@/lib/rbac";
import { storeOwnerScopeIds, sharedStoreIds, adminUserIds, storeInScope } from "@/lib/scope";
import { titleKey } from "@/lib/title-key";
import type { Template } from "@/lib/shopify-template";
import { applyOptionPrices, cleanTags, comboCount, descriptionToHtml, draftFromOptions, draftFromTemplate, parseOptionRows } from "@/lib/shopify-draft";

export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f-]{36}$/i;

/**
 * POST /api/shopify-products/create { storeId, title, templateId?, description?, tags?, price?, options?, productType?, priceBy?, prices? }
 *
 * v756 · Tạo bản nháp Shopify TỪ ĐẦU ngay trong Manage Products · Shopify (sách, lịch, pijama… không có
 * listing Etsy / Woo nguồn). KHÔNG gọi Shopify: chỉ ghi bản nháp local (shopify_product_id = '', DRAFT,
 * dirty) — thêm ảnh / chỉnh giá trong Edit rồi bấm Push mới tạo trên Shopify, y như bản nháp stage từ Etsy.
 *
 *  - Store: của mình HOẶC được share (store_members) — nhiều seller cùng list 1 store.
 *  - created_by = người tạo ⇒ "của ai người đó thấy/sửa", đơn về người đó (webhook v597).
 *  - Template (tuỳ chọn): options + variants + giá + SKU + product type lấy theo template; category,
 *    theme template, collections, kênh bán, custom options của template được áp lúc Push lần đầu.
 *  - Chống trùng mẫu trong store theo titleKey (cùng luật Etsy → Shopify / Woo → Shopify).
 *  - v761 · KHÔNG chọn template (mặc định): giá + options (tối đa 3, vd Size: S, M, L) + product type gõ ngay
 *    trong hộp tạo, như trang Add product của Shopify — variants = tổ hợp các option, cùng một giá, tối đa 100.
 *    Có template thì ba ô này bị bỏ qua (theo template).
 *  - v762 · priceBy + prices: giá THEO MỘT option (vd priceBy "Size", prices { "2XL": "23.99" }) — variant có giá trị
 *    đó lấy giá riêng, còn lại dùng `price`. Chỉ áp khi không dùng template.
 *  - v769 · images: URL ảnh đã tải lên (POST /api/product-image/upload) — bản nháp có ảnh ngay, Publish được từ hộp tạo.
 */
export async function POST(req: NextRequest) {
  const session = await getSession();
  if (!session || (await levelOf(session, "products")) < 2) return NextResponse.json({ ok: false, error: "forbidden" }, { status: 403 });
  const b = await req.json().catch(() => null);
  const storeId = String(b?.storeId ?? "").trim();
  const title = String(b?.title ?? "").replace(/\s+/g, " ").trim();
  const templateId = UUID.test(String(b?.templateId ?? "")) ? String(b.templateId) : "";
  if (!UUID.test(storeId)) return NextResponse.json({ ok: false, error: "storeId required" }, { status: 400 });
  if (!title) return NextResponse.json({ ok: false, error: "Title is required" }, { status: 400 });
  if (title.length > 255) return NextResponse.json({ ok: false, error: "Title is too long — Shopify allows 255 characters" }, { status: 400 });

  const [store] = await db.select().from(schema.stores).where(eq(schema.stores.id, storeId)).limit(1);
  if (!store || store.marketplace !== "shopify" || (store.status as string) === "deleted") {
    return NextResponse.json({ ok: false, error: "store is not a Shopify store" }, { status: 400 });
  }
  const scopeIds = await storeOwnerScopeIds(session);
  if (!storeInScope(scopeIds, await sharedStoreIds(scopeIds), store.sellerId, store.id)) {
    return NextResponse.json({ ok: false, error: "forbidden: store not in your scope" }, { status: 403 });
  }

  // Template: phải thuộc đúng store và là template người này XEM được (cùng luật GET /api/shopify-templates).
  let tpl: (typeof schema.shopifyTemplates.$inferSelect) | null = null;
  if (templateId) {
    const [t] = await db.select().from(schema.shopifyTemplates).where(eq(schema.shopifyTemplates.id, templateId)).limit(1);
    if (!t) return NextResponse.json({ ok: false, error: "template not found" }, { status: 404 });
    if (t.storeId !== storeId) return NextResponse.json({ ok: false, error: "template belongs to another store — pick a template of this store" }, { status: 400 });
    if (session.role !== "admin" && t.createdBy && t.createdBy !== session.sub && (await adminUserIds()).indexOf(t.createdBy) < 0) {
      return NextResponse.json({ ok: false, error: "forbidden: template not available to you" }, { status: 403 });
    }
    tpl = t;
  }

  // Chống trùng mẫu: store đã có listing cùng titleKey (của BẤT KỲ ai) → không tạo bản thứ hai.
  const tk = titleKey(title);
  const catalog = await db.select({ id: schema.shopifyProducts.id, title: schema.shopifyProducts.title, handle: schema.shopifyProducts.handle })
    .from(schema.shopifyProducts).where(eq(schema.shopifyProducts.storeId, storeId));
  const dup = tk ? catalog.find((c) => titleKey(c.title) === tk) : undefined;
  if (dup) {
    return NextResponse.json({ ok: false, error: "A listing with this title already exists on this store" + (dup.handle ? ` ("${dup.handle}")` : "") + ". Not created." }, { status: 409 });
  }

  // v761 · không template → giá / options / product type người tạo gõ trong hộp New product.
  const optRows = tpl ? [] : parseOptionRows(b?.options);
  if (!tpl && comboCount(optRows) > 100) {
    return NextResponse.json({ ok: false, error: `These options make ${comboCount(optRows)} variants — FUSION handles up to 100 per listing. Remove some values.` }, { status: 400 });
  }
  const ownType = String(b?.productType ?? "").replace(/\s+/g, " ").trim().slice(0, 255);
  // v769 · ảnh tải lên ngay trong hộp New product (để bấm Publish được luôn): chỉ nhận URL http(s), bỏ trùng, tối đa 20.
  const newImages: { id: string; src: string; altText: string; position: number }[] = [];
  const rawImgs: unknown[] = Array.isArray(b?.images) ? b.images : [];
  for (let i = 0; i < rawImgs.length && newImages.length < 20; i++) {
    const src = String(rawImgs[i] ?? "").trim();
    if (!/^https?:\/\//i.test(src) || src.length > 2000 || newImages.some((x) => x.src === src)) continue;
    newImages.push({ id: "", src, altText: "", position: newImages.length + 1 });
  }
  const built = tpl ? draftFromTemplate(tpl as unknown as Template) : draftFromOptions(optRows, b?.price);
  // v762 · giá theo một option (Size / Color / …) gõ ngay trong hộp New product.
  if (!tpl && optRows.length) built.variants = applyOptionPrices(built.variants, b?.priceBy, b?.prices).variants;
  const [row] = await db.insert(schema.shopifyProducts).values({
    storeId,
    shopifyProductId: "",
    title,
    bodyHtml: descriptionToHtml(b?.description),
    vendor: (tpl?.vendor ?? "").trim() || store.name,
    productType: (tpl ? (tpl.productType ?? "").trim() : ownType) || null,
    tags: cleanTags(b?.tags),
    status: "DRAFT",
    options: built.options,
    variants: built.variants,
    images: newImages,
    personalization: null,                 // NULL = ăn theo template (Push lần đầu ghi bộ của template)
    templateId: templateId || null,
    createdBy: session.sub,
    policyRisk: null, policyHits: null, policyCheckedAt: null, // chưa audit — quét bằng AI trước khi bật Active
    dirty: true,
    updatedAt: new Date(),
  }).returning({ id: schema.shopifyProducts.id });

  return NextResponse.json({ ok: true, id: row.id, store: store.name, template: tpl?.name ?? null, variants: built.variants.length });
}
