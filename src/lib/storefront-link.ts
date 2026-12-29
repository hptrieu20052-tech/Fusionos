// v765 · LINK STOREFRONT sau khi sản phẩm ACTIVE — dùng chung cho nút Set Active từng dòng (/set-status) và
// More actions → Set as Active (/bulk-action). Trước đây bulk-action chỉ đổi status: sản phẩm chưa nằm trên kênh
// Online Store thì khách không thấy, và FUSION không đọc lại link nên dòng Active không có nút xem / copy link.
import { shopHost, type ShopifyCred } from "@/lib/shopify";
import { listPublications, publishToPublications } from "@/lib/shopify-bulk";
import { fetchOneShopifyProduct } from "@/lib/shopify-products";

const short = (e: unknown) => String((e as Error)?.message ?? e).slice(0, 180);

/** Tra publication "Online Store" của từng store, nhớ theo host trong phạm vi một request. */
export function onlineStoreFinder(): (cred: ShopifyCred) => Promise<string | null> {
  const cache: Record<string, string | null> = {};
  return async (cred: ShopifyCred) => {
    const host = shopHost(cred);
    if (!(host in cache)) {
      try {
        const l = await listPublications(cred);
        const os = l.filter((x) => x.name.trim().toLowerCase() === "online store")[0];
        cache[host] = os ? os.id : null;
      } catch { cache[host] = null; }
    }
    return cache[host];
  };
}

export type StoreLink = { read: boolean; url: string | null; handle: string; status: string; note: string };

/**
 * Sản phẩm đã ACTIVE: chưa có link storefront thì đăng lên Online Store rồi đọc lại. Không ném lỗi — lỗi nằm ở `note`
 * (việc đổi status đã xong, không huỷ vì bước này).
 */
export async function ensureStoreLink(cred: ShopifyCred, gid: string, findOnlineStore: (cred: ShopifyCred) => Promise<string | null>): Promise<StoreLink> {
  const out: StoreLink = { read: false, url: null, handle: "", status: "", note: "" };
  try {
    let fresh = await fetchOneShopifyProduct(cred, gid);
    if (fresh && !fresh.onlineStoreUrl) {
      const os = await findOnlineStore(cred);
      if (os) { await publishToPublications(cred, gid, [os]); fresh = await fetchOneShopifyProduct(cred, gid); }
      else out.note = "Active, but the Online Store channel was not found — publish it in Shopify";
    }
    if (fresh) { out.read = true; out.url = fresh.onlineStoreUrl ?? null; out.handle = fresh.handle || ""; out.status = fresh.status || ""; }
  } catch (e) { out.note = "Active, but the store link could not be read yet: " + short(e); }
  return out;
}
