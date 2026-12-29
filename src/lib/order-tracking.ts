// v759 · TRACK YOUR ORDER — tra đơn công khai cho khách trên storefront Shopify. Hàm THUẦN (test được).
//
// Khách nhập SỐ ĐƠN + ZIP / mã bưu chính của địa chỉ giao hàng. Không dùng email như form WooCommerce của
// Sorawix vì FUSION không lưu email khách của đơn Shopify (app chỉ xin Protected customer data: tên + địa chỉ).
// Chỉ trả về: số đơn, ngày đặt, trạng thái, tên sản phẩm + số lượng, mã vận đơn + link. KHÔNG trả tên,
// địa chỉ, điện thoại, giá tiền.

export type TrackStore = { id: string; shopDomain: string; domain: string };

/** "www.Trendbn.com/", "https://trendbn.com" → "trendbn.com" */
export function normHost(v: unknown): string {
  return String(v ?? "").trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "").replace(/^www\./, "");
}

/** Store Shopify ứng với storefront đang gọi: theo xxx.myshopify.com (Shopify.shop) hoặc domain riêng. */
export function matchStore(stores: TrackStore[], shop: unknown): TrackStore | null {
  const want = normHost(shop);
  if (!want || want.indexOf(".") < 0) return null;
  for (let i = 0; i < stores.length; i++) if (normHost(stores[i].shopDomain) === want) return stores[i];
  for (let i = 0; i < stores.length; i++) if (stores[i].domain && normHost(stores[i].domain) === want) return stores[i];
  return null;
}

/** "#1983", " 1983 ", "Order 1983" → "1983". Rỗng nếu không phải 3–13 chữ số liền nhau (số đơn Shopify từ 1001). */
export function normOrderRef(v: unknown): string {
  const m = /\d{3,13}/.exec(String(v ?? ""));
  return m ? m[0] : "";
}

/** "46705-1234" → "467051234", "sw1a 1aa" → "SW1A1AA" */
export function normZip(v: unknown): string {
  return String(v ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 12);
}

/** ZIP khách gõ khớp ZIP của đơn: bằng nhau, hoặc cùng 5 số đầu (ZIP+4 của Mỹ). ZIP đơn trống → không khớp. */
export function zipMatches(input: unknown, orderZip: unknown): boolean {
  const a = normZip(input), b = normZip(orderZip);
  if (a.length < 3 || !b) return false;
  if (a === b) return true;
  return /^\d{5}/.test(a) && /^\d{5}/.test(b) && a.slice(0, 5) === b.slice(0, 5);
}

/** Mẫu regex Postgres: số đơn đứng thành MỘT cụm số riêng trong order_label ("TAG-1983-4262055299"). */
export function labelPattern(ref: string): string {
  return `(^|[^0-9])${ref}([^0-9]|$)`;
}

export type TrackOrderRow = { id: string; externalId: string; orderLabel: string | null; status: string; zip: string | null; orderedOn: string };
export type TrackShipRow = { orderId: string; status: string; trackingNumber: string | null; trackingCarrier: string | null; trackingUrl: string | null };
export type TrackItemRow = { orderId: string; qty: number; productTitle: string };

export type PublicStatus = "received" | "in_production" | "shipped" | "delivered" | "cancelled";
export type PublicShipment = { number: string; carrier: string; url: string };
export type PublicOrder = {
  number: string; placedOn: string; status: PublicStatus;
  items: { title: string; qty: number }[];
  shipments: PublicShipment[];
};

/** Link theo dõi: link nhà in/hãng vận chuyển đưa nếu là https; không có thì trang tra cứu đa hãng theo mã vận đơn. */
export function trackingLink(url: unknown, number: string): string {
  const u = String(url ?? "").trim();
  if (/^https:\/\/[^\s"'<>]+$/i.test(u)) return u;
  return "https://t.17track.net/en#nums=" + encodeURIComponent(number);
}

/** Số đơn khách nhìn thấy: cụm số ngắn trong label ("TB-1983-4262…" → 1983); không có thì dùng số khách gõ. */
export function shownNumber(rows: TrackOrderRow[], ref: string): string {
  for (let i = 0; i < rows.length; i++) {
    const m = /-(\d{1,8})-/.exec(rows[i].orderLabel ?? "");
    if (m) return m[1];
  }
  return ref;
}

/**
 * Gộp các dòng đơn FUSION của CÙNG một đơn Shopify (đơn gốc + các bản -CLONE-n tách theo seller) thành một
 * kết quả cho khách. Trạng thái nội bộ (has_issues, out_of_stock, lỗi đẩy nhà in…) KHÔNG lộ ra: chỉ 5 mức.
 */
export function buildPublicOrder(rows: TrackOrderRow[], ships: TrackShipRow[], items: TrackItemRow[], ref: string): PublicOrder | null {
  const live = rows.filter((r) => r.status !== "trash");
  if (!live.length) return null;
  const ids: Record<string, boolean> = {};
  for (let i = 0; i < live.length; i++) ids[live[i].id] = true;

  const shipments: PublicShipment[] = [];
  let anyDelivered = false, anyProd = false;
  for (let i = 0; i < ships.length; i++) {
    const s = ships[i];
    if (!ids[s.orderId] || s.status === "cancelled" || s.status === "error") continue;
    if (s.status === "delivered") anyDelivered = true;
    if (s.status === "pushed" || s.status === "in_production" || s.status === "shipped" || s.status === "delivered") anyProd = true;
    const num = String(s.trackingNumber ?? "").trim();
    if (!num) continue;
    if (shipments.some((x) => x.number === num)) continue;
    shipments.push({ number: num, carrier: String(s.trackingCarrier ?? "").trim(), url: trackingLink(s.trackingUrl, num) });
  }

  const st = live.map((r) => r.status);
  const all = (list: string[]) => st.every((x) => list.indexOf(x) >= 0);
  const some = (list: string[]) => st.some((x) => list.indexOf(x) >= 0);
  let status: PublicStatus = "received";
  if (all(["cancel"])) status = "cancelled";
  else if (all(["delivered", "completed", "cancel"]) || (anyDelivered && !some(["new", "created", "in_production", "has_issues", "out_of_stock"]))) status = "delivered";
  else if (shipments.length > 0 || some(["shipped", "delivered", "completed"])) status = "shipped";
  else if (anyProd || some(["in_production", "created"])) status = "in_production";

  const out: { title: string; qty: number }[] = [];
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    if (!ids[it.orderId]) continue;
    out.push({ title: String(it.productTitle ?? "").slice(0, 160), qty: Number(it.qty) || 1 });
    if (out.length >= 20) break;
  }
  const dates = live.map((r) => r.orderedOn).filter(Boolean).sort();
  return { number: shownNumber(live, ref), placedOn: dates[0] ?? "", status, items: out, shipments };
}

/** Giới hạn tần suất theo IP (bộ nhớ của 1 instance — chặn dò thô, không phải hàng rào tuyệt đối). */
export function makeLimiter(max: number, windowMs: number) {
  const hits: Record<string, number[]> = {};
  let sweep = 0;
  return function allow(key: string, now: number): boolean {
    if (++sweep % 200 === 0) { for (const k of Object.keys(hits)) { if (!hits[k].length || now - hits[k][hits[k].length - 1] > windowMs) delete hits[k]; } }
    const list = (hits[key] ?? []).filter((t) => now - t < windowMs);
    if (list.length >= max) { hits[key] = list; return false; }
    list.push(now);
    hits[key] = list;
    return true;
  };
}
