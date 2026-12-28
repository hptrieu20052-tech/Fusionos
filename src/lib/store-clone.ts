// v757 · CHÉP CATALOG từ một store Shopify (vd Trendbn) sang store Shopify khác trong FUSION:
//   (1) sản phẩm → BẢN NHÁP ở store đích (không gọi Shopify; Push bên Manage Products mới tạo trên Shopify)
//   (2) collection → tạo thẳng trên Shopify của store đích theo đúng định nghĩa của store nguồn
// Phần đầu file là hàm THUẦN (test được); phần cuối là các lệnh gọi Shopify.
import { shopifyGraphQL, type ShopifyCred } from "@/lib/shopify";
import { titleKey } from "@/lib/title-key";
import { swapStoreName } from "@/lib/template-copy";

// ---------------------------------------------------------------------------
// 1) SẢN PHẨM
// ---------------------------------------------------------------------------
export type CloneSrcProduct = {
  id: string; title: string; handle?: string | null; bodyHtml?: string | null; vendor?: string | null;
  productType?: string | null; tags?: string | null; status?: string | null;
  seoTitle?: string | null; seoDescription?: string | null; category?: unknown;
  options?: unknown; variants?: unknown; images?: unknown;
  templateId?: string | null; personalization?: unknown;
  policyRisk?: string | null; policyHits?: unknown; policyCheckedAt?: Date | string | null;
  feedTitle?: string | null; feedDescription?: string | null; feedAt?: Date | string | null;
  aiAt?: Date | string | null;
};
export type CloneTpl = { id: string; storeId: string; name: string; productType?: string | null; status?: string | null; personalization?: unknown };

const lc = (s: unknown) => String(s ?? "").trim().toLowerCase();

/** Template của store ĐÍCH trùng TÊN với template của store nguồn (sau khi "Copy templates"). */
export function matchTemplateByName(srcTpl: CloneTpl | null | undefined, targetTpls: CloneTpl[]): CloneTpl | null {
  if (!srcTpl) return null;
  const want = lc(srcTpl.name);
  if (!want) return null;
  for (let i = 0; i < targetTpls.length; i++) if (lc(targetTpls[i].name) === want) return targetTpls[i];
  return null;
}

/**
 * Template mà một listing của store NGUỒN đang dùng — cùng luật với push-personalization / AI Optimize:
 * template gắn tay → trùng Product type → store chỉ có 1 template ACTIVE → store chỉ có 1 template.
 */
export function sourceTemplateOf(p: { templateId?: string | null; productType?: string | null }, srcTpls: CloneTpl[]): CloneTpl | null {
  if (p.templateId) { for (let i = 0; i < srcTpls.length; i++) if (srcTpls[i].id === p.templateId) return srcTpls[i]; }
  const pt = lc(p.productType);
  if (pt) { for (let i = 0; i < srcTpls.length; i++) if (lc(srcTpls[i].productType) === pt) return srcTpls[i]; }
  const active = srcTpls.filter((t) => t.status === "ACTIVE");
  if (active.length === 1) return active[0];
  if (srcTpls.length === 1) return srcTpls[0];
  return null;
}

type AnyVariant = { title?: string; selectedOptions?: { name: string; value: string }[]; price?: string; compareAtPrice?: string | null; sku?: string; barcode?: string };
type AnyImage = { src?: string; altText?: string; position?: number };

/**
 * Giá trị để INSERT một bản nháp ở store đích từ 1 listing của store nguồn.
 *  - Bỏ mọi ID riêng của store nguồn: GID sản phẩm / variant / ảnh, inventory item, collection.
 *  - Giữ: title, mô tả, tags, product type, category (taxonomy dùng chung), options, variants + giá + SKU,
 *    ảnh (URL công khai — Shopify tự tải về khi Push), SEO, feed copy, kết quả policy audit, dấu AI.
 *  - Tên store nguồn trong vendor / mô tả / SEO / feed → tên store đích.
 *  - Template: trùng TÊN ở store đích thì gắn; custom options: bộ riêng giữ nguyên; listing đang ăn theo
 *    template mà store đích KHÔNG có template trùng tên → chép bộ của template nguồn thành bộ riêng
 *    (không để trang sản phẩm mất ô cá nhân hoá).
 *  - keepStatus: ACTIVE ở nguồn → bản nháp ACTIVE (Push là lên store ở trạng thái Active). Mặc định DRAFT.
 */
export function cloneDraftValues(
  p: CloneSrcProduct,
  o: { targetStoreId: string; targetStoreName: string; sourceStoreName: string; createdBy: string; keepStatus: boolean; srcTpl: CloneTpl | null; targetTpl: CloneTpl | null },
) {
  const sw = (v: string | null | undefined) => swapStoreName(v, o.sourceStoreName, o.targetStoreName).text;
  const variants = (Array.isArray(p.variants) ? (p.variants as AnyVariant[]) : []).map((v) => ({
    id: "", title: String(v?.title ?? "") || "Default Title",
    selectedOptions: Array.isArray(v?.selectedOptions) ? v.selectedOptions.map((s) => ({ name: String(s?.name ?? ""), value: String(s?.value ?? "") })) : [],
    price: String(v?.price ?? "0.00"), compareAtPrice: v?.compareAtPrice == null || String(v.compareAtPrice).trim() === "" ? null : String(v.compareAtPrice),
    sku: String(v?.sku ?? ""), barcode: String(v?.barcode ?? ""), inventoryItemId: null, inventoryQty: null,
  }));
  const images = (Array.isArray(p.images) ? (p.images as AnyImage[]) : [])
    .filter((im) => /^https?:\/\//i.test(String(im?.src ?? "")))
    .map((im, i) => ({ id: "", src: String(im.src), altText: String(im?.altText ?? ""), position: i + 1 }));
  const own = Array.isArray(p.personalization);
  const tplFields = Array.isArray(o.srcTpl?.personalization) ? (o.srcTpl!.personalization as unknown[]) : [];
  const personalization = own ? p.personalization : (o.targetTpl ? null : (tplFields.length ? tplFields : null));
  const st = String(p.status ?? "").toUpperCase();
  const vendorSrc = String(p.vendor ?? "").trim();
  return {
    storeId: o.targetStoreId,
    shopifyProductId: "",
    handle: p.handle ?? null,
    title: p.title,
    bodyHtml: sw(p.bodyHtml) ?? "",
    vendor: !vendorSrc ? o.targetStoreName : (sw(vendorSrc) ?? vendorSrc),
    productType: p.productType ?? null,
    tags: p.tags ?? "",
    status: o.keepStatus && st === "ACTIVE" ? "ACTIVE" : "DRAFT",
    seoTitle: sw(p.seoTitle),
    seoDescription: sw(p.seoDescription),
    category: p.category ?? null,
    collections: [] as unknown[],           // ID collection là riêng từng store — collection chép bằng lệnh riêng
    options: Array.isArray(p.options) ? p.options : [],
    variants,
    images,
    templateId: o.targetTpl ? o.targetTpl.id : null,
    personalization: personalization as unknown,
    createdBy: o.createdBy,
    policyRisk: p.policyRisk ?? null, policyHits: p.policyHits ?? null,
    policyCheckedAt: p.policyCheckedAt ? new Date(p.policyCheckedAt as string) : null,
    feedTitle: sw(p.feedTitle), feedDescription: sw(p.feedDescription),
    feedAt: p.feedAt ? new Date(p.feedAt as string) : null,
    aiAt: p.aiAt ? new Date(p.aiAt as string) : null,
    dirty: true,
    updatedAt: new Date(),
  };
}

/** Khoá chống trùng trong store đích: titleKey (cùng luật Etsy → Shopify / Woo → Shopify / New product). */
export function dupKey(title: string): string { return titleKey(title); }

// ---------------------------------------------------------------------------
// 2) COLLECTION
// ---------------------------------------------------------------------------
export type CloneRule = { column: string; relation: string; condition: string };
export type CloneCollection = {
  id: string; title: string; handle: string; descriptionHtml: string; sortOrder: string; templateSuffix: string | null;
  image: { url: string; altText: string } | null;
  seo: { title: string; description: string } | null;
  ruleSet: { appliedDisjunctively: boolean; rules: CloneRule[] } | null;   // null = collection THỦ CÔNG
  published: boolean | null;                                                // có trên Online Store của store đó không (null = không biết)
};

// Điều kiện trỏ vào ĐỊNH NGHĨA metafield của riêng store nguồn → không mang sang store khác được.
const STORE_BOUND_COLUMNS = ["PRODUCT_METAFIELD_DEFINITION", "VARIANT_METAFIELD_DEFINITION"];

/** Collection tự động có chép được nguyên điều kiện sang store khác không. */
export function rulesPortable(c: Pick<CloneCollection, "ruleSet">): { ok: boolean; reason: string } {
  if (!c.ruleSet) return { ok: true, reason: "" };
  const rules = Array.isArray(c.ruleSet.rules) ? c.ruleSet.rules : [];
  if (!rules.length) return { ok: false, reason: "automated collection without conditions" };
  for (let i = 0; i < rules.length; i++) {
    if (STORE_BOUND_COLUMNS.indexOf(String(rules[i].column)) >= 0) return { ok: false, reason: "a condition uses a metafield definition of the source store" };
  }
  return { ok: true, reason: "" };
}

/** Input cho collectionCreate(input:) từ collection của store nguồn. */
export function collectionCreateInput(c: CloneCollection, sourceStoreName: string, targetStoreName: string): Record<string, unknown> {
  const sw = (v: string | null | undefined) => swapStoreName(v, sourceStoreName, targetStoreName).text;
  const input: Record<string, unknown> = { title: c.title, handle: c.handle };
  const desc = sw(c.descriptionHtml);
  if (desc) input.descriptionHtml = desc;
  if (c.sortOrder) input.sortOrder = c.sortOrder;
  if (c.templateSuffix) input.templateSuffix = c.templateSuffix;
  if (c.image && /^https?:\/\//i.test(c.image.url)) input.image = c.image.altText ? { src: c.image.url, altText: c.image.altText } : { src: c.image.url };
  const st = sw(c.seo?.title), sd = sw(c.seo?.description);
  if (st || sd) input.seo = { title: st ?? "", description: sd ?? "" };
  if (c.ruleSet) {
    input.ruleSet = {
      appliedDisjunctively: !!c.ruleSet.appliedDisjunctively,
      rules: c.ruleSet.rules.map((r) => ({ column: r.column, relation: r.relation, condition: r.condition })),
    };
  }
  return input;
}

/** Chia mảng thành lô n phần tử. */
export function chunk<T>(list: T[], n: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += n) out.push(list.slice(i, i + n));
  return out;
}

// ---------------------------------------------------------------------------
// 3) SHOPIFY
// ---------------------------------------------------------------------------
type UserErr = { field?: string[] | null; message?: string | null };
const userErr = (what: string, errs: UserErr[] | undefined | null) => {
  if (errs && errs.length) throw new Error(`${what}: ${errs.map((e) => e.message).filter(Boolean).join("; ").slice(0, 240)}`);
};

type CollNode = {
  id?: string; title?: string; handle?: string; descriptionHtml?: string; sortOrder?: string; templateSuffix?: string | null;
  image?: { url?: string; altText?: string | null } | null;
  seo?: { title?: string | null; description?: string | null } | null;
  ruleSet?: { appliedDisjunctively?: boolean; rules?: { column?: string; relation?: string; condition?: string }[] } | null;
  published?: boolean;
};
type CollPage = { collections?: { pageInfo?: { hasNextPage?: boolean; endCursor?: string | null }; nodes?: CollNode[] } };
type CollProductsPage = { collection?: { products?: { pageInfo?: { hasNextPage?: boolean; endCursor?: string | null }; nodes?: { handle?: string }[] } } | null };
const COLL_FIELDS = `id title handle descriptionHtml sortOrder templateSuffix image { url altText } seo { title description } ruleSet { appliedDisjunctively rules { column relation condition } }`;

/**
 * Mọi collection của store (tối đa 500). pubId = publication "Online Store" của CHÍNH store đó để biết
 * collection nào đang hiện với khách; không truyền thì published = null.
 */
export async function readCollections(cred: ShopifyCred, pubId?: string | null): Promise<CloneCollection[]> {
  const out: CloneCollection[] = [];
  let after: string | null = null;
  const q = pubId
    ? `query Colls($after: String, $pub: ID!) { collections(first: 50, after: $after) { pageInfo { hasNextPage endCursor } nodes { ${COLL_FIELDS} published: publishedOnPublication(publicationId: $pub) } } }`
    : `query Colls($after: String) { collections(first: 50, after: $after) { pageInfo { hasNextPage endCursor } nodes { ${COLL_FIELDS} } } }`;
  for (let page = 0; page < 10; page++) {
    const vars: Record<string, unknown> = pubId ? { after, pub: pubId } : { after };
    const d: CollPage = await shopifyGraphQL<CollPage>(cred, q, vars);
    const nodes = d.collections?.nodes ?? [];
    for (const n of nodes) {
      if (!n?.id || !n.handle) continue;
      out.push({
        id: String(n.id), title: String(n.title ?? ""), handle: String(n.handle), descriptionHtml: String(n.descriptionHtml ?? ""),
        sortOrder: String(n.sortOrder ?? ""), templateSuffix: n.templateSuffix ? String(n.templateSuffix) : null,
        image: n.image?.url ? { url: String(n.image.url), altText: String(n.image.altText ?? "") } : null,
        seo: n.seo ? { title: String(n.seo.title ?? ""), description: String(n.seo.description ?? "") } : null,
        ruleSet: n.ruleSet
          ? { appliedDisjunctively: !!n.ruleSet.appliedDisjunctively, rules: (n.ruleSet.rules ?? []).map((r) => ({ column: String(r.column ?? ""), relation: String(r.relation ?? ""), condition: String(r.condition ?? "") })) }
          : null,
        published: pubId ? !!n.published : null,
      });
    }
    if (!d.collections?.pageInfo?.hasNextPage) break;
    after = d.collections.pageInfo.endCursor ?? null;
    if (!after) break;
  }
  return out;
}

/** Handle của các sản phẩm trong 1 collection (thủ công) — tối đa 1.000. */
export async function readCollectionProductHandles(cred: ShopifyCred, collectionId: string): Promise<string[]> {
  const out: string[] = [];
  let after: string | null = null;
  for (let page = 0; page < 4; page++) {
    const d: CollProductsPage = await shopifyGraphQL<CollProductsPage>(
      cred,
      `query CollProducts($id: ID!, $after: String) { collection(id: $id) { products(first: 250, after: $after) { pageInfo { hasNextPage endCursor } nodes { handle } } } }`,
      { id: collectionId, after },
    );
    const conn = d.collection?.products;
    for (const n of conn?.nodes ?? []) if (n?.handle) out.push(String(n.handle));
    if (!conn?.pageInfo?.hasNextPage) break;
    after = conn.pageInfo.endCursor ?? null;
    if (!after) break;
  }
  return out;
}

/**
 * Tạo collection. Dùng collectionCreate(input: CollectionInput!) + ruleSet: FUSION gọi Admin API bằng URL
 * phiên bản cũ nên Shopify phục vụ bằng bản stable cũ nhất còn hỗ trợ — tham số `input` có ở mọi bản đó
 * (tài liệu 2026-10 đánh dấu deprecated, hướng tới `collection` + `sources`). Khi nâng API_VER lên bản đã gỡ
 * `input` thì phải chuyển hàm này. Collection mới tạo CHƯA đăng lên kênh nào (phải publishablePublish).
 */
export async function createCollection(cred: ShopifyCred, input: Record<string, unknown>): Promise<{ id: string; handle: string }> {
  const d = await shopifyGraphQL<{ collectionCreate?: { collection?: { id?: string; handle?: string } | null; userErrors?: UserErr[] } }>(
    cred,
    `mutation CollCreate($input: CollectionInput!) { collectionCreate(input: $input) { collection { id handle } userErrors { field message } } }`,
    { input },
  );
  userErr("collectionCreate", d.collectionCreate?.userErrors);
  const c = d.collectionCreate?.collection;
  if (!c?.id) throw new Error("collectionCreate returned no collection");
  return { id: String(c.id), handle: String(c.handle ?? "") };
}
