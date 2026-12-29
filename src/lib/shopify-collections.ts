// v761 · Manage Collections · Shopify — xem / tạo / xoá collection và thêm bớt listing ngay trong FUSION.
// Phần đầu là hàm THUẦN (test được); phần cuối gọi Shopify Admin GraphQL.
import { shopifyGraphQL, type ShopifyCred } from "@/lib/shopify";

export type ShopCollection = {
  id: string; title: string; handle: string;
  kind: "manual" | "automated";      // automated = Shopify tự lọc theo điều kiện, không thêm / gỡ tay được
  products: number | null;           // null = Shopify không trả số đếm
  published: boolean | null;         // đang hiện trên Online Store? null = không biết
  updatedAt: string | null;
};
export type ShopCollectionProduct = { gid: string; title: string; handle: string; status: string };

/** Tiêu đề collection người dùng gõ: gọn khoảng trắng, tối đa 255 ký tự (giới hạn Shopify). */
export function cleanCollectionTitle(v: unknown): string {
  return String(v ?? "").replace(/\s+/g, " ").trim().slice(0, 255);
}

/** Cột `collections` (jsonb) của listing sau khi THÊM / GỠ một collection — cùng cách bulk-action đang ghi. */
export function patchCollections(cur: unknown, col: { id: string; title: string }, add: boolean): { id: string; title: string }[] {
  const list = (Array.isArray(cur) ? cur : []) as { id?: unknown; title?: unknown }[];
  const rest: { id: string; title: string }[] = [];
  for (let i = 0; i < list.length; i++) {
    const c = list[i];
    const id = c && c.id != null ? String(c.id) : "";
    if (!id || id === col.id) continue;
    rest.push({ id, title: String(c.title ?? "") });
  }
  if (add) rest.push({ id: col.id, title: col.title });
  return rest;
}

/** "https://lynapparel.com/products/x?y" → "https://lynapparel.com". Không phải http(s) → "". */
export function originOf(url: unknown): string {
  const m = /^(https?:\/\/[^/?#\s]+)/i.exec(String(url ?? "").trim());
  return m ? m[1].toLowerCase() : "";
}

/** Link collection cho khách (để seller gắn vào bài đăng): <domain chính của store>/collections/<handle>. Thiếu một trong hai → null. */
export function collectionUrl(base: string, handle: string): string | null {
  const b = originOf(base);
  const h = String(handle ?? "").trim();
  return b && h ? `${b}/collections/${encodeURIComponent(h)}` : null;
}

/** Xếp theo tên (không phân biệt hoa thường), trùng tên thì theo handle — thứ tự ổn định giữa các lần tải. */
export function sortCollections<T extends { title: string; handle: string }>(list: T[]): T[] {
  return list.slice().sort((a, b) => {
    const x = a.title.toLowerCase(), y = b.title.toLowerCase();
    return x < y ? -1 : x > y ? 1 : (a.handle < b.handle ? -1 : a.handle > b.handle ? 1 : 0);
  });
}

/** Listing có đang nằm trong collection này không (theo cột `collections` local). */
export function inCollection(cur: unknown, collectionId: string): boolean {
  const list = (Array.isArray(cur) ? cur : []) as { id?: unknown }[];
  for (let i = 0; i < list.length; i++) if (list[i] && String(list[i].id ?? "") === collectionId) return true;
  return false;
}

// ---------------------------------------------------------------------------
//  SHOPIFY
// ---------------------------------------------------------------------------
type UserErr = { field?: string[] | null; message?: string | null };
const userErr = (what: string, errs: UserErr[] | undefined | null) => {
  if (errs && errs.length) throw new Error(`${what}: ${errs.map((e) => e.message).filter(Boolean).join("; ").slice(0, 240)}`);
};

type ListNode = { id?: string; title?: string; handle?: string; updatedAt?: string | null; productsCount?: { count?: number } | null; ruleSet?: { appliedDisjunctively?: boolean } | null; published?: boolean };
type ListPage = { collections?: { pageInfo?: { hasNextPage?: boolean; endCursor?: string | null }; nodes?: ListNode[] } };

async function listPass(cred: ShopifyCred, pubId: string | null, withCount: boolean): Promise<ShopCollection[]> {
  const fields = `id title handle updatedAt ruleSet { appliedDisjunctively }${withCount ? " productsCount { count }" : ""}${pubId ? " published: publishedOnPublication(publicationId: $pub)" : ""}`;
  const q = pubId
    ? `query FusionCollections($after: String, $pub: ID!) { collections(first: 100, after: $after) { pageInfo { hasNextPage endCursor } nodes { ${fields} } } }`
    : `query FusionCollections($after: String) { collections(first: 100, after: $after) { pageInfo { hasNextPage endCursor } nodes { ${fields} } } }`;
  const out: ShopCollection[] = [];
  let after: string | null = null;
  for (let page = 0; page < 10; page++) {
    const vars: Record<string, unknown> = pubId ? { after, pub: pubId } : { after };
    const d: ListPage = await shopifyGraphQL<ListPage>(cred, q, vars);
    const nodes = d.collections?.nodes ?? [];
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i];
      if (!n?.id) continue;
      const cnt = n.productsCount && typeof n.productsCount.count === "number" ? n.productsCount.count : null;
      out.push({
        id: String(n.id), title: String(n.title ?? ""), handle: String(n.handle ?? ""),
        kind: n.ruleSet ? "automated" : "manual",
        products: withCount ? cnt : null,
        published: pubId ? !!n.published : null,
        updatedAt: n.updatedAt ? String(n.updatedAt) : null,
      });
    }
    if (!d.collections?.pageInfo?.hasNextPage) break;
    after = d.collections.pageInfo.endCursor ?? null;
    if (!after) break;
  }
  return out;
}

/**
 * Mọi collection của store (tối đa 1.000), xếp theo tên (sortCollections). pubId = publication "Online Store" của store.
 * Số sản phẩm lấy bằng productsCount { count }; phiên bản API nào không có trường đó thì đọc lại không kèm số đếm
 * (products = null) thay vì báo lỗi cả trang.
 */
export async function listShopCollections(cred: ShopifyCred, pubId: string | null): Promise<ShopCollection[]> {
  let list: ShopCollection[];
  try { list = await listPass(cred, pubId, true); }
  catch (e) {
    if (!/productsCount|Field .* doesn't exist/i.test(String((e as Error)?.message ?? e))) throw e;
    list = await listPass(cred, pubId, false);
  }
  return sortCollections(list);
}

type ProdPage = { collection?: { id?: string; title?: string; handle?: string; ruleSet?: { appliedDisjunctively?: boolean } | null; products?: { pageInfo?: { hasNextPage?: boolean; endCursor?: string | null }; nodes?: { id?: string; title?: string; handle?: string; status?: string }[] } } | null };

/** Sản phẩm trong một collection (tối đa 1.000) + loại collection. Collection đã bị xoá → null. */
export async function readShopCollection(cred: ShopifyCred, collectionId: string): Promise<{ id: string; title: string; handle: string; kind: "manual" | "automated"; products: ShopCollectionProduct[]; more: boolean } | null> {
  const products: ShopCollectionProduct[] = [];
  let after: string | null = null;
  let head: { id: string; title: string; handle: string; kind: "manual" | "automated" } | null = null;
  let more = false;
  for (let page = 0; page < 4; page++) {
    const d: ProdPage = await shopifyGraphQL<ProdPage>(
      cred,
      `query FusionCollection($id: ID!, $after: String) { collection(id: $id) { id title handle ruleSet { appliedDisjunctively } products(first: 250, after: $after) { pageInfo { hasNextPage endCursor } nodes { id title handle status } } } }`,
      { id: collectionId, after },
    );
    const c = d.collection;
    if (!c?.id) return null;
    if (!head) head = { id: String(c.id), title: String(c.title ?? ""), handle: String(c.handle ?? ""), kind: c.ruleSet ? "automated" : "manual" };
    const nodes = c.products?.nodes ?? [];
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i];
      if (n?.id) products.push({ gid: String(n.id), title: String(n.title ?? ""), handle: String(n.handle ?? ""), status: String(n.status ?? "") });
    }
    more = !!c.products?.pageInfo?.hasNextPage;
    if (!more) break;
    after = c.products?.pageInfo?.endCursor ?? null;
    if (!after) break;
  }
  return head ? { id: head.id, title: head.title, handle: head.handle, kind: head.kind, products, more } : null;
}

/**
 * Xoá collection. KHÔNG hoàn tác được; sản phẩm trong collection vẫn còn trên store, chỉ hết nằm trong nhóm đó
 * (tài liệu Shopify collectionDelete, đọc 29-12-2026). Cần scope write_products.
 */
export async function deleteShopCollection(cred: ShopifyCred, collectionId: string): Promise<void> {
  const d = await shopifyGraphQL<{ collectionDelete?: { deletedCollectionId?: string | null; userErrors?: UserErr[] } }>(
    cred,
    `mutation FusionCollectionDelete($input: CollectionDeleteInput!) { collectionDelete(input: $input) { deletedCollectionId userErrors { field message } } }`,
    { input: { id: collectionId } },
  );
  userErr("collectionDelete", d.collectionDelete?.userErrors);
  if (!d.collectionDelete?.deletedCollectionId) throw new Error("collectionDelete: the collection no longer exists on Shopify");
}

/** Domain chính khách đang thấy (vd https://lynapparel.com) — hỏi thẳng Shopify; lỗi thì trả "". */
export async function readPrimaryOrigin(cred: ShopifyCred): Promise<string> {
  try {
    const d = await shopifyGraphQL<{ shop?: { primaryDomain?: { url?: string | null } | null } }>(cred, `query FusionPrimaryDomain { shop { primaryDomain { url } } }`);
    return originOf(d.shop?.primaryDomain?.url);
  } catch { return ""; }
}
