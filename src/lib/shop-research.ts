// v741 · SHOP RESEARCH — kéo toàn bộ listing của 1 shop Etsy bất kỳ (đối thủ) để tham khảo ý tưởng,
// CHỤP SỐ LIỆU MỖI NGÀY để so "hôm nay vs hôm trước" và lộ ra mẫu đang bán tốt.
//
// Nguồn: Etsy Open API v3, các endpoint CÔNG KHAI (chỉ cần x-api-key của 1 app Etsy bất kỳ):
//   GET /shops?shop_name=        → tìm shop theo tên        GET /shops/{id}           → số liệu shop
//   GET /shops/{id}/listings/active?limit=100&offset=       → toàn bộ listing đang bán
//   GET /listings/batch?listing_ids=…&includes=Images       → ảnh (chỉ gọi cho listing MỚI)
//
// SỰ THẬT QUAN TRỌNG: Etsy KHÔNG công bố số sale của từng listing. Thứ đo được:
//   - Tổng sale CẢ SHOP (transaction_sold_count) → chênh lệch theo ngày là số CHÍNH XÁC.
//   - Từng listing: favorite, views, tồn kho (quantity). Tồn kho GIẢM giữa 2 lần chụp ≈ số đã bán
//     (seller sửa tồn kho tay thì nhiễu) → "bán ước tính". Favorite/views tăng = đà quan tâm.
// Vì vậy cần ≥ 2 ngày dữ liệu mới có cột chênh lệch; ngày đầu xếp theo tốc độ favorite/ngày.
//
// API key: lấy từ 1 store Etsy đã kết nối API chính thức (stores.api_credentials.etsy_keystring),
// hoặc env ETSY_RESEARCH_KEY = "keystring:shared_secret".

// v744 · user chốt: trang Spy dùng TIẾNG ANH toàn bộ — mọi chuỗi hiện ra UI (kể cả thông báo lỗi
// ném từ file này) phải là tiếng Anh. Comment nội bộ vẫn tiếng Việt như phần còn lại của repo.
import { db } from "@/lib/db";
import { sql } from "drizzle-orm";
import { ETSY_API, readEtsyCfg } from "@/lib/etsy";

const TZ = "Asia/Ho_Chi_Minh"; // "hôm nay/hôm qua" tính theo giờ VN của team

async function researchApiKey(): Promise<string> {
  const env = (process.env.ETSY_RESEARCH_KEY ?? "").trim();
  if (env) return env;
  const rs = await db.execute(sql`SELECT api_credentials AS c FROM stores WHERE api_credentials ? 'etsy_keystring' LIMIT 8`);
  for (const r of rs.rows as { c: Record<string, string> | null }[]) {
    try {
      const cfg = readEtsyCfg(r.c);
      if (cfg.keystring && cfg.sharedSecret) return `${cfg.keystring}:${cfg.sharedSecret}`;
    } catch { /* store này lỗi giải mã → thử store khác */ }
  }
  throw new Error("No Etsy API key available. Connect at least one Etsy store through the official API, or set env ETSY_RESEARCH_KEY = keystring:shared_secret (register a free app at etsy.com/developers).");
}

async function etsyGet<T>(path: string, key: string): Promise<T> {
  let lastErr = "";
  for (let attempt = 0; attempt < 3; attempt++) {
    const r = await fetch(`${ETSY_API}${path}`, { headers: { "x-api-key": key }, signal: AbortSignal.timeout(15000) });
    if (r.status === 429) { await new Promise((res) => setTimeout(res, 1200 * (attempt + 1))); lastErr = "rate limited (429)"; continue; }
    const j = (await r.json().catch(() => ({}))) as Record<string, unknown>;
    if (!r.ok) throw new Error(`Etsy ${r.status}: ${String(j.error ?? j.error_description ?? "request failed").slice(0, 160)}`);
    return j as T;
  }
  throw new Error(`Etsy: ${lastErr}`);
}

type EtsyShop = { shop_id: number; shop_name: string; url?: string; icon_url_fullxfull?: string | null; transaction_sold_count?: number; num_favorers?: number; listing_active_count?: number; review_average?: number | null; review_count?: number | null; create_date?: number; created_timestamp?: number };
type EtsyListing = { listing_id: number; shop_id?: number; title?: string; url?: string; state?: string; quantity?: number; num_favorers?: number; views?: number; tags?: string[]; price?: { amount: number; divisor: number; currency_code: string }; original_creation_timestamp?: number; created_timestamp?: number; last_modified_timestamp?: number; images?: { url_570xN?: string; url_170x135?: string; rank?: number }[] };

/** Nhận link shop / link listing / tên shop → trả thông tin shop trên Etsy. */
export async function resolveShop(input: string): Promise<EtsyShop> {
  const key = await researchApiKey();
  const raw = input.trim();
  // Link listing: etsy.com/listing/123456789/... → lấy shop từ listing
  const mL = /etsy\.com\/(?:[a-z-]+\/)?listing\/(\d+)/i.exec(raw);
  if (mL) {
    const l = await etsyGet<EtsyListing>(`/listings/${mL[1]}`, key);
    if (!l.shop_id) throw new Error("Could not read the shop from this listing link");
    return etsyGet<EtsyShop>(`/shops/${l.shop_id}`, key);
  }
  // Link shop: etsy.com/shop/Name  hoặc  name.etsy.com ; còn lại coi là tên shop
  let name = raw;
  const m1 = /etsy\.com\/(?:[a-z-]+\/)?shop\/([A-Za-z0-9_-]+)/i.exec(raw);
  const m2 = /^(?:https?:\/\/)?([A-Za-z0-9_-]+)\.etsy\.com/i.exec(raw);
  if (m1) name = m1[1]; else if (m2 && m2[1].toLowerCase() !== "www") name = m2[1];
  name = name.replace(/^@/, "").trim();
  if (!/^[A-Za-z0-9_-]{2,40}$/.test(name)) throw new Error("Invalid shop name or link — paste a link like etsy.com/shop/ShopName or type the exact shop name");
  const found = await etsyGet<{ count: number; results: EtsyShop[] }>(`/shops?shop_name=${encodeURIComponent(name)}&limit=25`, key);
  const exact = (found.results ?? []).filter((s) => s.shop_name.toLowerCase() === name.toLowerCase())[0];
  if (!exact) throw new Error(`Shop "${name}" was not found on Etsy (check the spelling)`);
  return exact;
}

/** Thêm shop vào danh sách theo dõi (nếu chưa có) → trả id nội bộ. */
export async function upsertShop(s: EtsyShop, userId: string | null): Promise<string> {
  const opened = s.created_timestamp ?? s.create_date;
  const rs = await db.execute(sql`
    INSERT INTO research_shops (platform, ext_shop_id, name, url, icon_url, sold_count, favorers, active_count, review_avg, review_count, opened_at, added_by)
    VALUES ('etsy', ${String(s.shop_id)}, ${s.shop_name}, ${s.url ?? `https://www.etsy.com/shop/${s.shop_name}`}, ${s.icon_url_fullxfull ?? null},
            ${s.transaction_sold_count ?? null}, ${s.num_favorers ?? null}, ${s.listing_active_count ?? null}, ${s.review_average ?? null}, ${s.review_count ?? null},
            ${opened ? new Date(opened * 1000).toISOString() : null}::timestamptz, ${userId}::uuid)
    ON CONFLICT (platform, ext_shop_id) DO UPDATE SET name = EXCLUDED.name, tracked = true
    RETURNING id`);
  return (rs.rows[0] as { id: string }).id;
}

/** Chụp số liệu 1 shop cho NGÀY HÔM NAY (giờ VN). Chạy lại trong ngày = ghi đè số của ngày đó. */
export async function snapshotShop(shopRowId: string, opts: { budgetMs?: number } = {}): Promise<Record<string, unknown>> {
  const stop = Date.now() + (opts.budgetMs ?? 50000);
  const key = await researchApiKey();
  const sr = await db.execute(sql`SELECT id, ext_shop_id FROM research_shops WHERE id = ${shopRowId}::uuid LIMIT 1`);
  const shop = sr.rows[0] as { id: string; ext_shop_id: string } | undefined;
  if (!shop) return { ok: false, error: "shop not found" };
  try {
    const info = await etsyGet<EtsyShop>(`/shops/${shop.ext_shop_id}`, key);

    // 1) Toàn bộ listing đang bán (100/trang; Etsy giới hạn offset 12000)
    const all: EtsyListing[] = [];
    let partial = false;
    for (let offset = 0; offset <= 12000; offset += 100) {
      if (Date.now() > stop - 20000) { partial = true; break; }
      const page = await etsyGet<{ count: number; results: EtsyListing[] }>(`/shops/${shop.ext_shop_id}/listings/active?limit=100&offset=${offset}&sort_on=created&sort_order=desc`, key);
      const rows = page.results ?? [];
      for (const l of rows) all.push(l);
      if (rows.length < 100 || all.length >= (page.count ?? 0)) break;
    }

    // Khử trùng: phân trang có thể trả 1 listing 2 lần khi shop đổi thứ tự giữa chừng — để nguyên thì
    // câu upsert nhiều dòng báo lỗi "ON CONFLICT ... cannot affect row a second time".
    const seen: Record<string, boolean> = {};
    for (let i = all.length - 1; i >= 0; i--) {
      const k = String(all[i].listing_id);
      if (seen[k]) all.splice(i, 1); else seen[k] = true;
    }

    // 2) Ảnh: chỉ gọi cho listing CHƯA có ảnh trong DB (ngày sau gần như không tốn call)
    const have = await db.execute(sql`SELECT listing_id FROM research_listings WHERE shop_id = ${shop.id}::uuid AND img_url IS NOT NULL`);
    const haveSet: Record<string, boolean> = {};
    for (const r of have.rows as { listing_id: string }[]) haveSet[r.listing_id] = true;
    const need = all.filter((l) => !haveSet[String(l.listing_id)]).map((l) => String(l.listing_id));
    const imgOf: Record<string, string> = {};
    for (let i = 0; i < need.length; i += 100) {
      if (Date.now() > stop - 12000) { partial = true; break; }
      const ids = need.slice(i, i + 100).join(",");
      try {
        const b = await etsyGet<{ results: EtsyListing[] }>(`/listings/batch?listing_ids=${ids}&includes=Images`, key);
        for (const l of b.results ?? []) {
          const im = (l.images ?? []).slice().sort((a, c) => (a.rank ?? 9) - (c.rank ?? 9))[0];
          const u = im?.url_570xN ?? im?.url_170x135;
          if (u) imgOf[String(l.listing_id)] = u;
        }
      } catch { /* ảnh lỗi không chặn số liệu */ }
    }

    // 3) Upsert listing + snapshot của hôm nay (chunk 150 dòng/câu lệnh)
    const dayRs = await db.execute(sql`SELECT (now() AT TIME ZONE ${TZ})::date::text AS d`);
    const day = (dayRs.rows[0] as { d: string }).d;
    for (let i = 0; i < all.length; i += 150) {
      const chunk = all.slice(i, i + 150);
      const vals = chunk.map((l) => {
        const id = String(l.listing_id);
        const price = l.price && l.price.divisor ? l.price.amount / l.price.divisor : null;
        const listed = l.original_creation_timestamp ?? l.created_timestamp;
        return sql`(${shop.id}::uuid, ${id}, ${String(l.title ?? "").slice(0, 300)}, ${l.url ?? `https://www.etsy.com/listing/${id}`}, ${imgOf[id] ?? null},
          ${price}, ${l.price?.currency_code ?? null}, ${JSON.stringify((l.tags ?? []).slice(0, 13))}::jsonb,
          ${listed ? new Date(listed * 1000).toISOString() : null}::timestamptz,
          ${l.last_modified_timestamp ? new Date(l.last_modified_timestamp * 1000).toISOString() : null}::timestamptz,
          ${l.num_favorers ?? 0}, ${l.views ?? 0}, ${l.quantity ?? null}, true, ${day}::date, ${day}::date)`;
      });
      await db.execute(sql`
        INSERT INTO research_listings (shop_id, listing_id, title, url, img_url, price, currency, tags, listed_at, last_modified_at, favs, views, qty, active, first_seen, last_seen)
        VALUES ${sql.join(vals, sql`, `)}
        ON CONFLICT (shop_id, listing_id) DO UPDATE SET
          title = EXCLUDED.title, url = EXCLUDED.url, img_url = coalesce(EXCLUDED.img_url, research_listings.img_url),
          price = EXCLUDED.price, currency = EXCLUDED.currency, tags = EXCLUDED.tags,
          listed_at = coalesce(EXCLUDED.listed_at, research_listings.listed_at), last_modified_at = EXCLUDED.last_modified_at,
          favs = EXCLUDED.favs, views = EXCLUDED.views, qty = EXCLUDED.qty, active = true, last_seen = EXCLUDED.last_seen`);
      const snaps = chunk.map((l) => sql`(${shop.id}::uuid, ${String(l.listing_id)}, ${day}::date, ${l.num_favorers ?? 0}, ${l.views ?? 0}, ${l.quantity ?? null})`);
      await db.execute(sql`
        INSERT INTO research_listing_snaps (shop_id, listing_id, day, favs, views, qty) VALUES ${sql.join(snaps, sql`, `)}
        ON CONFLICT (shop_id, listing_id, day) DO UPDATE SET favs = EXCLUDED.favs, views = EXCLUDED.views, qty = EXCLUDED.qty`);
    }
    // Listing không còn xuất hiện (hết hạn/bị gỡ) → đánh dấu ngừng; chỉ khi kéo ĐỦ trang.
    if (!partial && all.length) await db.execute(sql`UPDATE research_listings SET active = false WHERE shop_id = ${shop.id}::uuid AND last_seen < ${day}::date AND active`);

    // 4) Số liệu shop + dọn snapshot cũ > 45 ngày
    await db.execute(sql`
      INSERT INTO research_shop_snaps (shop_id, day, sold_count, favorers, active_count)
      VALUES (${shop.id}::uuid, ${day}::date, ${info.transaction_sold_count ?? null}, ${info.num_favorers ?? null}, ${info.listing_active_count ?? null})
      ON CONFLICT (shop_id, day) DO UPDATE SET sold_count = EXCLUDED.sold_count, favorers = EXCLUDED.favorers, active_count = EXCLUDED.active_count`);
    await db.execute(sql`
      UPDATE research_shops SET name = ${info.shop_name}, icon_url = ${info.icon_url_fullxfull ?? null}, sold_count = ${info.transaction_sold_count ?? null},
        favorers = ${info.num_favorers ?? null}, active_count = ${info.listing_active_count ?? null}, review_avg = ${info.review_average ?? null},
        review_count = ${info.review_count ?? null}, last_snap_at = now(), last_error = ${partial ? "partial fetch (large shop) — press Update now again" : null}
      WHERE id = ${shop.id}::uuid`);
    await db.execute(sql`DELETE FROM research_listing_snaps WHERE shop_id = ${shop.id}::uuid AND day < (now() AT TIME ZONE ${TZ})::date - 45`);
    return { ok: true, listings: all.length, newImages: Object.keys(imgOf).length, partial, day };
  } catch (e) {
    const msg = String((e as Error)?.message ?? e).slice(0, 200);
    await db.execute(sql`UPDATE research_shops SET last_error = ${msg} WHERE id = ${shop.id}::uuid`).catch(() => {});
    return { ok: false, error: msg };
  }
}

/** Cron: chụp shop đang theo dõi có số liệu CŨ NHẤT (> 20 giờ). Mỗi lần gọi 1 shop. */
export async function snapshotNextStale(): Promise<Record<string, unknown>> {
  const rs = await db.execute(sql`
    SELECT id, name FROM research_shops
    WHERE tracked AND (last_snap_at IS NULL OR last_snap_at < now() - interval '20 hours')
    ORDER BY last_snap_at ASC NULLS FIRST LIMIT 1`);
  const s = rs.rows[0] as { id: string; name: string } | undefined;
  if (!s) return { ok: true, idle: true };
  const r = await snapshotShop(s.id, { budgetMs: 50000 });
  return { shop: s.name, ...r };
}
