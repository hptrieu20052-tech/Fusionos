import crypto from "crypto";
import type { InOrder, InItem } from "@/lib/ingest-etsy";

// ============================================================================
//  SHOPIFY — kết nối store Shopify với FUSION.
//  Credentials lưu ở stores.api_credentials (jsonb):
//    { shopDomain: "xxx.myshopify.com", adminToken: "shpat_...", webhookSecret: "..." }
//  KHÔNG commit token vào code — nhập ở UI Stores hoặc SQL.
// ============================================================================

// clientId/clientSecret = app Dev Dashboard (token cấp qua client_credentials, tự hết hạn 24h).
// adminToken = token cố định kiểu legacy custom app (nếu có thì dùng thẳng).
// webhookSecret = bí mật ký webhook; app Dev Dashboard ký bằng CHÍNH clientSecret.
export type ShopifyCred = { shopDomain?: string; adminToken?: string; clientId?: string; clientSecret?: string; webhookSecret?: string };
const API_VER = "2024-10";

/**
 * v749 · Chuẩn hoá thứ người dùng dán vào ô "Shop domain" về đúng host API `xxx.myshopify.com`:
 *  - link admin kiểu mới  https://admin.shopify.com/store/<handle>[/...]  →  <handle>.myshopify.com
 *  - có https://, có đường dẫn phía sau, chữ hoa                           →  bỏ hết
 *  - chỉ gõ handle (không có dấu chấm)                                      →  <handle>.myshopify.com
 * Domain riêng (talewix.com) giữ nguyên để nơi gọi tự báo lỗi cho rõ.
 */
export function normalizeShopDomain(raw: unknown): string {
  const s = String(raw ?? "").trim().toLowerCase().replace(/^https?:\/\//, "").replace(/[?#].*$/, "");
  const m = /^admin\.shopify\.com\/store\/([a-z0-9][a-z0-9-]*)/.exec(s);
  if (m) return `${m[1]}.myshopify.com`;
  const host = s.replace(/\/.*$/, "");
  if (host && /^[a-z0-9][a-z0-9-]*$/.test(host)) return `${host}.myshopify.com`;
  return host;
}
// Dùng normalizeShopDomain ngay cả khi ĐỌC: store lỡ lưu link admin vẫn gọi API + khớp webhook đúng.
export function shopHost(cred: ShopifyCred): string {
  return normalizeShopDomain(cred.shopDomain);
}
// Secret dùng verify HMAC: ưu tiên webhookSecret, else clientSecret (app Dev Dashboard).
export function webhookSecretOf(cred: ShopifyCred): string {
  return String(cred.webhookSecret ?? cred.clientSecret ?? "").trim();
}

// Cache access token theo shop (client_credentials trả token sống ~24h → xin lại trước hạn).
const tokenCache = new Map<string, { token: string; exp: number }>();
async function getAccessToken(cred: ShopifyCred): Promise<string> {
  const host = shopHost(cred);
  if (cred.adminToken && String(cred.adminToken).trim()) return String(cred.adminToken).trim(); // legacy token cố định
  const id = String(cred.clientId ?? "").trim(), secret = String(cred.clientSecret ?? "").trim();
  if (!host || !id || !secret) throw new Error("Shopify store chưa cấu hình shopDomain + clientId + clientSecret (hoặc adminToken)");
  const hit = tokenCache.get(host);
  if (hit && hit.exp - 120_000 > Date.now()) return hit.token;
  // v749 · Lần 1 GIỮ NGUYÊN cách cũ (JSON) — đang chạy tốt với store hiện có, không đổi gì cho họ.
  // Hỏng thì thử lại 1 lần theo ĐÚNG định dạng tài liệu Shopify (form-urlencoded) + User-Agent rõ ràng.
  // Lý do: store mới từng bị lớp chống bot của Shopify trả 403 HTML "Verifying your connection…".
  const url = `https://${host}/admin/oauth/access_token`;
  const ua = "FusionOS/1.0 (+https://os.fusiondn.com)";
  const ask = async (form: boolean): Promise<{ ok: boolean; status: number; text: string; reqId: string }> => {
    const r = await fetch(url, {
      method: "POST",
      headers: form
        ? { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json", "User-Agent": ua }
        : { "Content-Type": "application/json", Accept: "application/json" },
      body: form
        ? `grant_type=client_credentials&client_id=${encodeURIComponent(id)}&client_secret=${encodeURIComponent(secret)}`
        : JSON.stringify({ client_id: id, client_secret: secret, grant_type: "client_credentials" }),
      signal: AbortSignal.timeout(15000),
    });
    // x-request-id: mã Shopify dùng để tra 1 yêu cầu cụ thể — support của họ luôn hỏi mã này.
    return { ok: r.ok, status: r.status, text: await r.text(), reqId: String(r.headers.get("x-request-id") ?? "") };
  };
  let res = await ask(false);
  // Shopify đã trả lời rõ là lỗi OAuth (sai khoá, chưa cài app, khác tổ chức) → thử lại cũng vô ích.
  // (invalid_request KHÔNG tính: có thể do định dạng body → vẫn thử lại bằng form.)
  const definite = /shop_not_permitted|app_not_installed|application_cannot_be_found|invalid_client/i;
  if (!res.ok && !definite.test(res.text)) {
    const first = res;
    if (isShopifyBotChallenge(first.status, first.text)) await new Promise((done) => setTimeout(done, 1200));
    const second = await ask(true).catch(() => first);
    // Báo lỗi của lần nào NÓI RÕ HƠN: lỗi OAuth thật thắng trang chống bot.
    res = second.ok || !isShopifyBotChallenge(second.status, second.text) ? second : first;
  }
  const text = res.text;
  if (!res.ok) throw new Error(explainShopifyTokenError(res.status, text, host, res.reqId));
  let d: { access_token?: string; expires_in?: number };
  try { d = JSON.parse(text); } catch { throw new Error("Shopify token: phản hồi không phải JSON"); }
  if (!d.access_token) throw new Error("Shopify token: không có access_token");
  tokenCache.set(host, { token: d.access_token, exp: Date.now() + (Number(d.expires_in) || 86399) * 1000 });
  return d.access_token;
}

// v749 · Trang HTML chống bot của Shopify ("Verifying your connection…" / "Your connection needs to be
// verified before you can proceed") — bị chặn TRƯỚC khi tới API, không liên quan Client Secret hay scope.
export function isShopifyBotChallenge(status: number, text: string): boolean {
  return (status === 403 || status === 429) && /^\s*</.test(text) && /verif|challenge|captcha/i.test(text);
}

/**
 * v749 · Đổi phản hồi lỗi của endpoint xin token thành 1 câu nói đúng nguyên nhân + việc cần làm.
 * Luôn mở đầu "Shopify token HTTP <mã>" (giữ tiền tố cũ) và KHÔNG bao giờ dán nguyên trang HTML.
 */
export function explainShopifyTokenError(status: number, text: string, host: string, reqId?: string): string {
  const head = `Shopify token HTTP ${status}: `;
  const rid = reqId ? ` (Shopify request id ${reqId.slice(0, 60)})` : "";
  if (/shop_not_permitted/i.test(text)) return head + "the app and this store are not in the same Shopify organization (shop_not_permitted). Create the app from this store's own Dev Dashboard.";
  if (/app_not_installed/i.test(text)) return head + "the app is not installed on this store yet (app_not_installed). Dev Dashboard → the app → Install app.";
  if (/application_cannot_be_found/i.test(text)) return head + "Client ID not found (application_cannot_be_found). Copy it from the app's Settings → Credentials, not the number in the URL.";
  if (isShopifyBotChallenge(status, text)) return head + "Shopify's bot protection stopped the request before it reached the API (\"Verifying your connection\"). This is not a wrong secret or a missing scope. Wait a few minutes, then try once." + rid;
  if (status === 404) return head + `store ${host} was not found. Use the .myshopify.com domain from Shopify → Settings → Domains.`;
  if (/invalid_client|invalid_request/i.test(text) || status === 401) return head + "Shopify rejected the Client ID / Client Secret. Paste both again from the app's Settings → Credentials.";
  const plain = text.replace(/<style[\s\S]*?<\/style>|<script[\s\S]*?<\/script>/gi, " ").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
  return head + (plain.slice(0, 180) || "empty response") + rid;
}

// Scope THỰC TẾ mà token đang cầm (khác với scope KHAI BÁO trong app config). Shopify:
// GET /admin/oauth/access_scopes.json — endpoint nằm NGOÀI /admin/api/{ver}/ nên tự fetch riêng.
// Dùng để chẩn đoán "config có scope nhưng token cũ chưa được cấp" — nguyên nhân #1 khiến
// fulfillment_orders.json trả rỗng dù app đã tick đủ quyền (chưa reinstall để mint token mới).
export async function shopifyGrantedScopes(cred: ShopifyCred): Promise<string[]> {
  const host = shopHost(cred);
  const token = await getAccessToken(cred);
  const res = await fetch(`https://${host}/admin/oauth/access_scopes.json`, {
    headers: { "X-Shopify-Access-Token": token, Accept: "application/json" },
    signal: AbortSignal.timeout(15000),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`Shopify access_scopes HTTP ${res.status}: ${text.slice(0, 160)}`);
  try {
    const d = JSON.parse(text) as { access_scopes?: { handle?: string }[] };
    return (d.access_scopes ?? []).map((s) => String(s.handle ?? "")).filter(Boolean);
  } catch { return []; }
}

// Gọi Admin REST API. Trả JSON (hoặc ném lỗi có nội dung để log).
export async function shopifyApi(cred: ShopifyCred, path: string, init: RequestInit = {}): Promise<Record<string, unknown>> {
  const host = shopHost(cred);
  const token = await getAccessToken(cred);
  if (!host) throw new Error("Shopify store chưa cấu hình shopDomain");
  const res = await fetch(`https://${host}/admin/api/${API_VER}/${path.replace(/^\/+/, "")}`, {
    ...init,
    headers: { "X-Shopify-Access-Token": token, "Content-Type": "application/json", Accept: "application/json", ...(init.headers ?? {}) },
    signal: AbortSignal.timeout(20000),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`Shopify HTTP ${res.status}: ${text.slice(0, 300)}`);
  try { return text ? JSON.parse(text) : {}; } catch { throw new Error("Shopify: phản hồi không phải JSON"); }
}

// Gọi Admin GraphQL API — DÙNG CHO PRODUCTS (REST products/variants đã bị Shopify deprecate).
// Trả về data; ném lỗi nếu có top-level errors hoặc userErrors (gộp message để log).
export async function shopifyGraphQL<T = Record<string, unknown>>(
  cred: ShopifyCred, query: string, variables: Record<string, unknown> = {},
): Promise<T> {
  const host = shopHost(cred);
  const token = await getAccessToken(cred);
  if (!host) throw new Error("Shopify store chưa cấu hình shopDomain");
  const res = await fetch(`https://${host}/admin/api/${API_VER}/graphql.json`, {
    method: "POST",
    headers: { "X-Shopify-Access-Token": token, "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ query, variables }),
    signal: AbortSignal.timeout(30000),
  });
  const textBody = await res.text();
  if (!res.ok) throw new Error(`Shopify GraphQL HTTP ${res.status}: ${textBody.slice(0, 300)}`);
  let j: { data?: T; errors?: { message?: string }[] };
  try { j = JSON.parse(textBody); } catch { throw new Error("Shopify GraphQL: phản hồi không phải JSON"); }
  if (j.errors?.length) throw new Error("Shopify GraphQL: " + j.errors.map((e) => e.message).join("; ").slice(0, 300));
  return (j.data ?? {}) as T;
}

// Xác thực webhook: HMAC-SHA256(raw body, secret) → base64, so với header X-Shopify-Hmac-Sha256.
// So sánh timing-safe. secret = "API secret key" của Custom App.
export function verifyShopifyHmac(rawBody: string, hmacHeader: string, secret: string): boolean {
  if (!hmacHeader || !secret) return false;
  try {
    const digest = crypto.createHmac("sha256", secret).update(rawBody, "utf8").digest("base64");
    const a = Buffer.from(digest); const b = Buffer.from(hmacHeader);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  } catch { return false; }
}

const num = (v: unknown) => { const n = Number(v); return isNaN(n) ? 0 : n; };
const strv = (v: unknown) => (v == null ? "" : String(v)).trim();

// Gom line_items[].properties (cá nhân hoá) → mỗi field MỘT DÒNG "Name: Value" + tách ảnh khách upload.
// v189 · đổi " · " thành xuống dòng — trước đây cả chục field dính thành 1 cục, không đọc nổi.
function splitProperties(props: unknown): { personalization: string; files: { name: string; url: string }[] } {
  const arr = Array.isArray(props) ? (props as { name?: unknown; value?: unknown }[]) : [];
  const parts: string[] = []; const files: { name: string; url: string }[] = [];
  for (const p of arr) {
    const name = strv(p?.name); const value = strv(p?.value);
    if (!name || !value || name.startsWith("_")) { // Shopify dùng "_" cho property ẩn (hệ thống)
      if (/^https?:\/\/\S+\.(jpe?g|png|webp|heic|pdf)/i.test(value)) files.push({ name: name || "upload", url: value });
      continue;
    }
    if (/^https?:\/\/\S+/i.test(value)) { files.push({ name, url: value }); parts.push(`${name}: ${value}`); }
    else parts.push(`${name}: ${value}`);
  }
  return { personalization: parts.join("\n"), files };
}

// Tách utm_source/medium/campaign từ URL landing_site (có thể là URL đầy đủ hoặc chỉ "/path?query").
function parseUtm(landing: string): { source?: string; medium?: string; campaign?: string } {
  if (!landing || !landing.includes("?")) return {};
  try {
    const qs = landing.slice(landing.indexOf("?") + 1);
    const p = new URLSearchParams(qs);
    const g = (k: string) => { const v = (p.get(k) ?? "").trim().slice(0, 120); return v || undefined; };
    return { source: g("utm_source"), medium: g("utm_medium"), campaign: g("utm_campaign") };
  } catch { return {}; }
}

// Chuẩn hoá đơn Shopify (Admin API / webhook orders/create) → InOrder cho insertEtsyOrders.
export function normalizeShopifyOrder(o: Record<string, unknown>): InOrder {
  const ship = (o.shipping_address ?? o.customer ?? {}) as Record<string, unknown>;
  const items = (Array.isArray(o.line_items) ? o.line_items : []) as Record<string, unknown>[];
  const mapped: InItem[] = items.map((li) => {
    const { personalization, files } = splitProperties(li.properties);
    return {
      title: strv(li.title) || strv(li.name) || "Shopify item",
      sku: strv(li.sku) || undefined,
      qty: num(li.quantity) || 1,
      price: num(li.price),
      variant: strv(li.variant_title) || undefined,
      personalization: personalization || undefined,
      listingId: strv(li.product_id) || undefined,
      files: files.length ? files : undefined,
    };
  });
  const fullName = strv(ship.name) || `${strv(ship.first_name)} ${strv(ship.last_name)}`.trim();
  const sp = fullName.split(/\s+/);
  // Mức ship khách chọn (Express/Standard…) — lấy title của shipping_lines đầu tiên.
  const shipLines = (Array.isArray(o.shipping_lines) ? o.shipping_lines : []) as Record<string, unknown>[];
  const shippingMethod = strv(shipLines[0]?.title) || strv(shipLines[0]?.code) || undefined;
  // UTM để quy đơn về video × kênh — đọc từ landing_site (URL trang khách vào đầu tiên) hoặc referring_site.
  const utm = parseUtm(strv(o.landing_site) || strv(o.landing_site_ref) || strv(o.referring_site) || "");
  return {
    externalId: strv(o.id) || strv(o.name) || strv(o.order_number), // id SỐ để round-trip API (fulfillment) chắc chắn
    shippingMethod,
    utmSource: utm.source,
    utmMedium: utm.medium,
    utmCampaign: utm.campaign,
    buyerFirst: strv(ship.first_name) || sp.slice(0, -1).join(" ") || sp[0] || undefined,
    buyerLast: strv(ship.last_name) || (sp.length > 1 ? sp[sp.length - 1] : undefined),
    addr1: strv(ship.address1) || undefined,
    addr2: strv(ship.address2) || undefined,
    city: strv(ship.city) || undefined,
    state: strv(ship.province) || strv(ship.province_code) || undefined,
    zip: strv(ship.zip) || undefined,
    country: strv(ship.country) || strv(ship.country_code) || "United States",
    total: num(o.total_price) || num(o.current_total_price),
    // fee KHÔNG lấy từ Shopify (phí thanh toán chỉ có ở payout) → để 0 = ước tính theo % shop (Fee est.)
    note: strv(o.note) || undefined,
    platformStatus: strv(o.financial_status) || strv(o.fulfillment_status) || undefined,
    items: mapped,
  };
}

// Tách đơn Shopify theo SELLER (khớp product_id ↔ listing đã Push ↔ seller gốc).
// Trả về [{ sellerId, order }]. 1 nhóm → 1 đơn (mã gốc). Nhiều nhóm (giỏ trộn seller) → đơn gốc + -CLONE-n,
// total chia theo TỈ LỆ giá trị item của từng seller (fee ước tính theo % shop sẽ tự tỉ lệ theo total).
// Item không map được (list tay trên Shopify) → gán adminSellerId để support/admin vẫn thấy mà fulfill.
export function splitShopifyOrderBySeller(
  o: Record<string, unknown>,
  resolveSeller: (productId: string) => string | null,
  adminSellerId: string | null,
): { sellerId: string | null; order: InOrder }[] {
  const base = normalizeShopifyOrder(o);
  const groups = new Map<string, { sellerId: string | null; items: InItem[]; subtotal: number }>();
  for (const it of (base.items ?? [])) {
    const pid = String(it.listingId ?? "").replace(/\D/g, "");
    const sid = (pid && resolveSeller(pid)) || adminSellerId || null;
    const key = sid ?? "∅";
    const g = groups.get(key) ?? { sellerId: sid, items: [], subtotal: 0 };
    g.items.push(it);
    g.subtotal += num(it.price) * (num(it.qty) || 1);
    groups.set(key, g);
  }
  const arr = Array.from(groups.values());
  if (arr.length <= 1) return [{ sellerId: arr[0]?.sellerId ?? adminSellerId ?? null, order: base }];

  const totalOrder = num(o.total_price) || num(o.current_total_price) || arr.reduce((a, g) => a + g.subtotal, 0);
  const sumSub = arr.reduce((a, g) => a + g.subtotal, 0) || 1;
  const baseExt = base.externalId;
  // v662 · Chia theo CENT, phần dư dồn vào đơn cuối — tổng các phần LUÔN = total đơn thật
  // (trước đây mỗi phần round riêng, cả cụm có thể lệch ±1-2 cent so với Shopify).
  let remaining = Math.round(totalOrder * 100);
  return arr.map((g, i) => {
    const cents = i === arr.length - 1 ? remaining : Math.round(totalOrder * 100 * (g.subtotal / sumSub));
    remaining -= cents;
    return {
      sellerId: g.sellerId,
      order: {
        ...base,
        externalId: i === 0 ? baseExt : `${baseExt}-CLONE-${i}`,
        items: g.items,
        total: cents / 100,
      },
    };
  });
}

// ---- ĐẨY TRACKING NGƯỢC LÊN SHOPIFY (tạo fulfillment → khách nhận email "đã gửi hàng") ----
// Shopify 2024-10: cần fulfillment_order_id (lấy từ /orders/{id}/fulfillment_orders) rồi POST /fulfillments.
export async function createShopifyFulfillment(
  cred: ShopifyCred, shopifyOrderId: string, tracking: { number: string; carrier?: string; url?: string },
): Promise<void> {
  const foRes = await shopifyApi(cred, `orders/${encodeURIComponent(shopifyOrderId)}/fulfillment_orders.json`);
  const fos = (Array.isArray(foRes.fulfillment_orders) ? foRes.fulfillment_orders : []) as Record<string, unknown>[];
  // MẢNG RỖNG = gần như luôn do THIẾU SCOPE. Shopify KHÔNG 403 khi app thiếu quyền đọc fulfillment
  // order — nó trả 200 kèm fulfillment_orders:[]. Đơn đang Unfulfilled trên Shopify chắc chắn có ff order
  // mở, nên rỗng nghĩa là token không có read_merchant_managed_fulfillment_orders. Phân biệt rõ để khỏi
  // đổ oan "đã fulfill".
  if (!fos.length) {
    throw new Error("Shopify: API trả 0 fulfillment order (app thiếu quyền read/write_merchant_managed_fulfillment_orders) — cấp scope cho app rồi kết nối lại store");
  }
  const open = fos.filter((f) => ["open", "in_progress", "scheduled"].includes(String(f.status)));
  if (!open.length) throw new Error(`Shopify: đơn không còn fulfillment order MỞ (trạng thái: ${fos.map((f) => f.status).join(", ")}) — có thể đã fulfill`);
  await shopifyApi(cred, "fulfillments.json", {
    method: "POST",
    body: JSON.stringify({
      fulfillment: {
        line_items_by_fulfillment_order: open.map((f) => ({ fulfillment_order_id: f.id })),
        tracking_info: { number: tracking.number, company: tracking.carrier || undefined, url: tracking.url || undefined },
        notify_customer: true,
      },
    }),
  });
}

// ---- Đẩy tracking của 1 đơn Shopify (gọi tay + tự động sau khi nhà in trả tracking) ----
import { db, schema } from "@/lib/db";
import { and, eq, isNotNull, isNull, sql } from "drizzle-orm";

const platformExtId = (ext: string) => ext.replace(/-CLONE-\d+$/, ""); // đơn split dùng mã đơn THẬT

export async function pushShopifyTrackingForOrder(orderId: string): Promise<{ ok: boolean; pushed: number; reason?: string; errors: string[] }> {
  const [order] = await db.select({
    id: schema.orders.id, platform: schema.orders.platform, externalId: schema.orders.externalId, storeId: schema.orders.storeId,
  }).from(schema.orders).where(eq(schema.orders.id, orderId)).limit(1);
  if (!order) return { ok: false, pushed: 0, reason: "order not found", errors: [] };
  if (order.platform !== "shopify") return { ok: false, pushed: 0, reason: "not a Shopify order", errors: [] };
  if (!order.storeId) return { ok: false, pushed: 0, reason: "order has no store", errors: [] };

  const [store] = await db.select({ c: schema.stores.apiCredentials }).from(schema.stores).where(eq(schema.stores.id, order.storeId)).limit(1);
  const cred = (store?.c ?? {}) as ShopifyCred;
  if (!shopHost(cred) || !(cred.adminToken || (cred.clientId && cred.clientSecret))) return { ok: false, pushed: 0, reason: "store not connected to Shopify API", errors: [] };

  // Bản ghi fulfill CÓ tracking mà CHƯA đẩy lên Shopify
  const ffos = await db.select({
    id: schema.fulfillmentOrders.id, tracking: schema.fulfillmentOrders.trackingNumber,
    carrier: schema.fulfillmentOrders.trackingCarrier, url: schema.fulfillmentOrders.trackingUrl,
    attempts: schema.fulfillmentOrders.shopifyPushAttempts,
  }).from(schema.fulfillmentOrders).where(and(
    eq(schema.fulfillmentOrders.orderId, order.id),
    isNotNull(schema.fulfillmentOrders.trackingNumber),
    isNull(schema.fulfillmentOrders.shopifyTrackingPushedAt),
  ));
  if (!ffos.length) return { ok: true, pushed: 0, reason: "no new tracking to push", errors: [] };

  // Backoff tăng dần: 10' · 30' · 2h · 6h · 24h (chặn tối đa) — giống retry TikTok.
  const backoffMin = (n: number) => [10, 30, 120, 360, 1440][Math.min(n, 4)];

  let pushed = 0; const errors: string[] = []; const done = new Set<string>();
  for (const f of ffos) {
    const code = (f.tracking || "").trim();
    if (!code) continue;
    try {
      if (!done.has(code)) {
        await createShopifyFulfillment(cred, platformExtId(order.externalId), { number: code, carrier: f.carrier || undefined, url: f.url || undefined });
        done.add(code); pushed++;
      }
      // Thành công → xoá cờ lỗi/đếm/hẹn giờ để không bị cron quét lại.
      await db.update(schema.fulfillmentOrders).set({
        shopifyTrackingPushedAt: new Date(),
        shopifyPushError: null, shopifyPushNextAt: null,
      }).where(eq(schema.fulfillmentOrders.id, f.id));
    } catch (e) {
      const msg = String((e as Error)?.message ?? e).slice(0, 300);
      errors.push(`${code}: ${msg.slice(0, 140)}`);
      const n = (f.attempts ?? 0) + 1;
      await db.update(schema.fulfillmentOrders).set({
        shopifyPushError: msg, shopifyPushAttempts: n,
        shopifyPushNextAt: new Date(Date.now() + backoffMin(n) * 60_000),
      }).where(eq(schema.fulfillmentOrders.id, f.id));
    }
  }
  return { ok: errors.length === 0, pushed, errors };
}

// Gọi an toàn từ webhook/sync — không phải Shopify hoặc lỗi thì bỏ qua êm.
export async function autoPushShopifyTracking(orderId: string) {
  try { return await pushShopifyTrackingForOrder(orderId); } catch { return null; }
}

// ---- v659 · BACKFILL order_label cho đơn Shopify CŨ (trước v652) ----
// Webhook v652 chỉ gắn nhãn TALEWIX-1451-<id dài> cho đơn MỚI từ lúc deploy; đơn cũ không có
// nhãn nên search mã ngắn trên Shopify admin (1037, 1307…) không ra. Hàm này kéo order_number
// từ Shopify REST (orders.json?ids=… — tối đa 250 đơn/call) rồi điền order_label CÙNG KHUÔN
// webhook: STORETAG-<số ngắn>-<id dài> (đơn split giữ hậu tố -CLONE-n ở id dài).
// Gọi từ cron tick — tự hết việc: mọi đơn có nhãn rồi thì SELECT trả rỗng, tick sau chỉ tốn 1 query.
export async function backfillShopifyOrderLabels(limit = 250): Promise<{ scanned: number; labeled: number; errors: string[] }> {
  // Chỉ lấy đơn của store ĐÃ cấu hình API (store chưa kết nối thì khỏi chọn — tránh retry vô ích mỗi tick).
  // external_id phải là id số Shopify (± -CLONE-n) — loại đơn nhập tay MANUAL-… không tra API được.
  const rows = (await db.execute(sql`
    SELECT o.id, o.external_id, s.id AS store_id, s.name AS store_name, s.api_credentials AS cred
    FROM orders o JOIN stores s ON s.id = o.store_id
    WHERE o.platform = 'shopify' AND o.order_label IS NULL
      AND o.external_id ~ '^[0-9]+(-CLONE-[0-9]+)?$'
      AND s.api_credentials->>'shopDomain' IS NOT NULL
      AND (s.api_credentials->>'adminToken' IS NOT NULL OR s.api_credentials->>'clientId' IS NOT NULL)
    ORDER BY o.ordered_at DESC
    LIMIT ${limit}
  `)).rows as { id: string; external_id: string; store_id: string; store_name: string; cred: ShopifyCred }[];
  const out = { scanned: rows.length, labeled: 0, errors: [] as string[] };
  if (!rows.length) return out;

  // Gom theo store → 1 call API/store (ids=…,… — đọc hàng loạt, không gọi lẻ từng đơn)
  const byStore = new Map<string, typeof rows>();
  for (const r of rows) { const g = byStore.get(r.store_id) ?? []; g.push(r); byStore.set(r.store_id, g); }

  for (const group of Array.from(byStore.values())) {
    const cred = (group[0].cred ?? {}) as ShopifyCred;
    const tag = String(group[0].store_name ?? "").replace(/\s+/g, "").toUpperCase();
    const baseIds = Array.from(new Set(group.map((r) => platformExtId(r.external_id))));
    const numOf = new Map<string, string>();
    try {
      const j = await shopifyApi(cred, `orders.json?ids=${baseIds.join(",")}&status=any&fields=id,order_number,name&limit=250`);
      for (const od of (Array.isArray(j.orders) ? j.orders : []) as Record<string, unknown>[]) {
        const n = String(od.order_number ?? "").trim() || String(od.name ?? "").replace(/^#/, "").trim();
        if (n) numOf.set(String(od.id), n);
      }
    } catch (e) {
      out.errors.push(`${tag}: ${String((e as Error)?.message ?? e).slice(0, 160)}`);
      continue; // token/API lỗi → để lại, tick sau thử lại (1 call/tick nên rẻ)
    }
    for (const r of group) {
      const n = numOf.get(platformExtId(r.external_id));
      // Không tìm thấy trên Shopify (đơn đã xoá/archive sâu) → vẫn gắn nhãn KHÔNG số ngắn
      // để không bị quét lại vô hạn; search theo id dài vốn đã chạy.
      const label = n ? `${tag}-${n}-${r.external_id}` : `${tag}-${r.external_id}`;
      await db.update(schema.orders).set({ orderLabel: label }).where(eq(schema.orders.id, r.id));
      out.labeled++;
    }
  }
  return out;
}
