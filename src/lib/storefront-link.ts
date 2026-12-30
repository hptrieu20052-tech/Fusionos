// v765 · LINK STOREFRONT sau khi sản phẩm ACTIVE — dùng chung cho nút Set Active từng dòng (/set-status) và
// More actions → Set as Active (/bulk-action). Trước đây bulk-action chỉ đổi status: sản phẩm chưa nằm trên kênh
// Online Store thì khách không thấy, và FUSION không đọc lại link nên dòng Active không có nút xem / copy link.
// v766 · bật Active = đăng lên TẤT CẢ kênh bán của store (Online Store, Shop, Google & YouTube, Facebook & Instagram…),
// không riêng Online Store (user: listing chỉ nằm trên kênh Shop nên không có link; "seller publish thì active tất cả
// channel của store"). Catalog (Markets / B2B) KHÔNG tính là kênh bán — vẫn chọn tay ở More actions → Catalogs.
import { shopHost, type ShopifyCred } from "@/lib/shopify";
import { listCatalogs, listPublications, publishToPublications } from "@/lib/shopify-bulk";
import { fetchOneShopifyProduct } from "@/lib/shopify-products";

const short = (e: unknown) => String((e as Error)?.message ?? e).slice(0, 180);
// Khoảng nghỉ giữa các lần đọc lại link (test đặt FUSION_LINK_WAIT_MS=1 cho nhanh).
const LINK_WAIT_MS = Math.max(1, Number(process.env.FUSION_LINK_WAIT_MS) || 1500);

export type StoreChannels = { all: { id: string; name: string }[]; onlineStore: string | null };

/** Kênh bán của từng store (trừ publication của catalog), nhớ theo host trong phạm vi một request. */
export function channelFinder(): (cred: ShopifyCred) => Promise<StoreChannels> {
  const cache: Record<string, StoreChannels> = {};
  return async (cred: ShopifyCred) => {
    const host = shopHost(cred);
    if (!cache[host]) {
      let all: { id: string; name: string }[] = [];
      try {
        const pubs = await listPublications(cred);
        let catalogPubs: string[] = [];
        try { catalogPubs = (await listCatalogs(cred)).map((c) => c.publicationId); } catch { catalogPubs = []; }
        all = pubs.filter((p) => catalogPubs.indexOf(p.id) < 0);
      } catch { all = []; }
      const os = all.filter((x) => x.name.trim().toLowerCase() === "online store")[0];
      cache[host] = { all, onlineStore: os ? os.id : null };
    }
    return cache[host];
  };
}

export type StoreLink = { read: boolean; url: string | null; handle: string; status: string; note: string; channels: number };

/**
 * Sản phẩm đã ACTIVE: đăng lên mọi kênh bán của store rồi đọc lại link storefront. Không ném lỗi — lỗi nằm ở `note`
 * (việc đổi status đã xong, không huỷ vì bước này). Một kênh từ chối không chặn các kênh còn lại.
 */
export async function ensureStoreLink(cred: ShopifyCred, gid: string, findChannels: (cred: ShopifyCred) => Promise<StoreChannels>): Promise<StoreLink> {
  const out: StoreLink = { read: false, url: null, handle: "", status: "", note: "", channels: 0 };
  const notes: string[] = [];
  try {
    const ch = await findChannels(cred);
    if (ch.all.length) {
      const ids = ch.all.map((c) => c.id);
      try { await publishToPublications(cred, gid, ids); out.channels = ids.length; }
      catch {
        const refused: string[] = [];
        for (let i = 0; i < ch.all.length; i++) {
          try { await publishToPublications(cred, gid, [ch.all[i].id]); out.channels++; }
          catch { refused.push(ch.all[i].name); }
        }
        if (refused.length) notes.push("not published to " + refused.slice(0, 3).join(", ") + (refused.length > 3 ? ` (+${refused.length - 3} more)` : "") + " — that channel refused it");
      }
    }
    if (!ch.onlineStore) notes.push("Active, but the Online Store channel was not found — publish it in Shopify");
    // v769 · đăng kênh xong Shopify cần một nhịp mới có link storefront — đọc lại vài lần (tối đa ~6 giây) thay vì
    // lưu "chưa có link" rồi bắt người dùng tự lấy (seller không có nút Sync).
    let fresh = await fetchOneShopifyProduct(cred, gid);
    for (let i = 0; i < 4 && fresh && !fresh.onlineStoreUrl && ch.onlineStore && String(fresh.status || "").toUpperCase() === "ACTIVE"; i++) {
      await new Promise((res) => setTimeout(res, LINK_WAIT_MS));
      const again = await fetchOneShopifyProduct(cred, gid);
      if (again) fresh = again;
    }
    if (fresh) { out.read = true; out.url = fresh.onlineStoreUrl ?? null; out.handle = fresh.handle || ""; out.status = fresh.status || ""; }
  } catch (e) { notes.push("Active, but the store link could not be read yet: " + short(e)); }
  out.note = notes.join("; ");
  return out;
}
