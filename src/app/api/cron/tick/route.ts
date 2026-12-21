import { NextRequest, NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { db, schema } from "@/lib/db";
import { ne, sql } from "drizzle-orm";
import { getValidCfg, readEtsyCfg, fetchReceipts, normalizeReceipt } from "@/lib/etsy";
import { insertEtsyOrders } from "@/lib/ingest-etsy";
import { readTtCfg, ttGetValidCfg, ttSearchOrders, ttNormalizeOrder } from "@/lib/tiktok-shop";
import { fetchAndStoreTiktokLabels } from "@/lib/tiktok-label";
import { pushTiktokTrackingForOrder } from "@/lib/tiktok-tracking";
import { pushShopifyTrackingForOrder, backfillShopifyOrderLabels } from "@/lib/shopify";
import { shopbaseConfigured, fetchShopBaseOrders, normalizeShopBaseOrder, touchShopBaseSync, type ShopBaseCred } from "@/lib/shopbase";
import { wooConfigured, fetchWooOrders, normalizeWooOrder, touchWooSync, backfillWooItemImages, pushWooTrackingForOrder, type WooCred } from "@/lib/woocommerce";
import { syncPrintway } from "@/lib/printway-sync";
import { syncPrintify } from "@/lib/printify-sync";
import { syncOnosWem } from "@/lib/onos-wem-sync";
import { syncSupportMail } from "@/lib/support-mail";
import { runMetaRuleEngine } from "@/lib/meta-rules";
import { processPagePostQueue } from "@/lib/page-post"; // v614 · đăng bài IG hẹn giờ
import { ensureDailyBrief } from "@/lib/daily-brief"; // v696 · bản tin trending/sự kiện cho seller

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * GET|POST /api/cron/tick — nhịp tim tự động của FUSION, gọi định kỳ (khuyên 10–15 phút):
 *  1. Kéo đơn Etsy mới qua Open API cho MỌI store đã Connect (không cần ai bấm gì).
 *  2. Poll trạng thái/tracking Printway (backup cho webhook, tự throttle 10 phút).
 *
 * Xác thực (1 trong 3):
 *  - Header "Authorization: Bearer <CRON_SECRET>" — Vercel Cron tự gửi khi env CRON_SECRET tồn tại
 *  - Query   ?key=<CRON_SECRET>                    — cho cron-job.org / Cloudflare Worker
 *  - Header  "x-vercel-cron"                       — request nội bộ từ Vercel Cron
 * ⚠️ Cloudflare Access cần BYPASS path /api/cron/* (giống /api/webhooks/*) thì cron ngoài mới gọi được.
 */
async function tick(req: NextRequest) {
  const secret = process.env.CRON_SECRET ?? "";
  const auth = req.headers.get("authorization") ?? "";
  const key = req.nextUrl.searchParams.get("key") ?? "";
  const isVercelCron = !!req.headers.get("x-vercel-cron");
  let ok = isVercelCron || !!(secret && (auth === `Bearer ${secret}` || key === secret));
  if (!ok) {
    // v450b · cho admin mở thẳng URL từ trình duyệt để kiểm tra (giống cron tiktok-finance/meta-insights).
    const session = await getSession();
    ok = !!session && session.role === "admin";
  }
  if (!ok) return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });

  const started = Date.now();
  // v741 · Shop Research: bắn sang lambda RIÊNG (/api/cron/research) để chụp số liệu shop theo dõi —
  // fire-and-forget, không await kết quả nên KHÔNG ăn ngân sách của tick (bài học starvation v714).
  // Endpoint tự bỏ qua khi không có shop nào quá 20 giờ chưa chụp.
  // v747 · Spy tạm ẩn → không bắn nữa (khỏi tốn 1 lượt gọi mỗi tick). Bật lại: env SPY_ENABLED=1.
  if (secret && process.env.SPY_ENABLED === "1") {
    fetch(`${req.nextUrl.origin}/api/cron/research?key=${encodeURIComponent(secret)}`, { signal: AbortSignal.timeout(2500) }).catch(() => {});
  }
  const deadline = started + 50000; // chừa 10s an toàn trước maxDuration

  // v714 · CHIA NGÂN SÁCH TICK — vụ 03/12: vòng kéo đơn 60+ store nuốt trọn 50s MỌI tick nên
  // printway/printify/onosWem/supportMail/metaRules/dailyBrief "skipped (time budget)" vĩnh viễn
  // (tracking Printway không bao giờ về). Giờ: ingest ≤25s · sweep tracking ≤38s · phần còn lại
  // CHẮC CHẮN thuộc về các job xoay vòng.
  const ingestDeadline = started + 25000;
  const sweepDeadline = started + 38000;

  // ---- 0. Daily Seller Brief (v696 · v714 dời lên ĐẦU) ----
  // 1 lần/ngày: có file hôm nay rồi = 1 R2 GET (~100ms). Chưa có → gọi AI (~20-40s): tick đó ingest
  // chịu thiệt một lượt, tick sau bù — còn hơn nằm cuối hàng không bao giờ được chạy như trước.
  // v715 · ÉP TRẦN 35s cho call AI trong tick (mặc định 50s làm tick vượt 60s → 504). AI chậm hơn
  // 35s thì bỏ lượt này, tick sau thử lại — brief trễ vài chục phút còn hơn sập cả tick.
  let dailyBrief: unknown = { skipped: "time budget" };
  dailyBrief = await ensureDailyBrief({ timeoutMs: 35000 });

  // ---- 1. Etsy: kéo đơn mới cho mọi store đã connect ----
  // v598 · store xoá mềm không sync nữa (dòng vẫn còn để giữ liên kết listing/đơn).
  const stores = await db.select({
    id: schema.stores.id, sellerId: schema.stores.sellerId, fx: schema.stores.fxRate,
    name: schema.stores.name, c: schema.stores.apiCredentials, currency: schema.stores.currency,
  }).from(schema.stores).where(ne(schema.stores.status, "deleted" as never));

  // v714 · XOAY VÒNG store theo khung 10 phút — ingest bị cắt ở 25s thì tick sau nhóm store cuối
  // danh sách được lên đầu, không store nào bị bỏ đói vĩnh viễn.
  if (stores.length > 1) {
    const off = Math.floor(started / 600000) % stores.length;
    const head = stores.splice(0, off);
    for (const h of head) stores.push(h);
  }

  const etsy: { store: string; ok: boolean; received?: number; created?: number; skipped?: number; error?: string }[] = [];
  for (const st of stores) {
    if (Date.now() > ingestDeadline) { etsy.push({ store: st.name, ok: false, error: "skipped (time budget)" }); continue; }
    const cred = st.c as Record<string, string> | null;
    if (!readEtsyCfg(cred).refreshToken) continue; // store chưa connect Etsy → bỏ qua êm
    try {
      const cfg = await getValidCfg(st.id, cred);
      if (!cfg.shopId) { etsy.push({ store: st.name, ok: false, error: "no shop_id — reconnect" }); continue; }
      // Cron chạy dày → chỉ cần 60 receipt gần nhất mỗi vòng; dedupe DB lo phần còn lại
      const receipts = await fetchReceipts(cfg, 60);
      const orders = receipts.map(normalizeReceipt).filter((o) => o.externalId);
      const r = await insertEtsyOrders({ id: st.id, sellerId: st.sellerId, fx: st.fx, name: st.name, currency: st.currency }, orders, "api");
      etsy.push({ store: st.name, ok: true, received: orders.length, ...r });
    } catch (e) {
      etsy.push({ store: st.name, ok: false, error: String((e as Error)?.message ?? e).slice(0, 160) });
    }
  }

  // ---- 1b. TikTok: kéo đơn mới cho mọi store đã connect ----
  const tiktok: { store: string; ok: boolean; received?: number; created?: number; updated?: number; skipped?: number; error?: string }[] = [];
  for (const st of stores) {
    if (Date.now() > ingestDeadline) { tiktok.push({ store: st.name, ok: false, error: "skipped (time budget)" }); continue; }
    const cred = st.c as Record<string, string> | null;
    if (!readTtCfg(cred).refreshToken) continue;
    try {
      const cfg = await ttGetValidCfg(st.id, cred);
      const raw = await ttSearchOrders(cfg, { pageSize: 50 });
      const orders = raw.map(ttNormalizeOrder).filter((o) => o.externalId);
      const r = await insertEtsyOrders({ id: st.id, sellerId: st.sellerId, fx: st.fx, name: st.name, currency: st.currency }, orders, "api", "tiktok");
      tiktok.push({ store: st.name, ok: true, received: orders.length, ...r });
    } catch (e) {
      tiktok.push({ store: st.name, ok: false, error: String((e as Error)?.message ?? e).slice(0, 160) });
    }
  }

  // ---- 1b2. ShopBase: kéo đơn mới cho MỌI store đã cấu hình (v495) ----
  // Trước đây đơn ShopBase CHỈ về khi bấm tay "Sync orders" ở Stores — quên bấm là đơn không
  // bao giờ vào FUSION. Giờ cron tự kéo như Etsy/TikTok: cửa sổ từ lastSyncAt - 1 ngày
  // (overlap bắt đơn sửa), chưa sync lần nào thì lấy 60 ngày. Dedup theo (shopbase, external_id).
  const shopbase: { store: string; ok: boolean; received?: number; created?: number; updated?: number; skipped?: number; error?: string }[] = [];
  for (const st of stores) {
    const cred = (((st.c ?? {}) as Record<string, unknown>).shopbase ?? null) as ShopBaseCred | null;
    if (!shopbaseConfigured(cred)) continue; // store không phải ShopBase / chưa cấu hình → bỏ qua êm
    if (Date.now() > ingestDeadline) { shopbase.push({ store: st.name, ok: false, error: "skipped (time budget)" }); continue; }
    try {
      const base = cred!.lastSyncAt ? new Date(cred!.lastSyncAt).getTime() - 86400_000 : Date.now() - 60 * 86400_000;
      const raw = await fetchShopBaseOrders(cred!, { createdMin: new Date(base).toISOString(), maxPages: 4 });
      const orders = raw.map(normalizeShopBaseOrder).filter((o) => o.externalId);
      const r = orders.length
        ? await insertEtsyOrders({ id: st.id, sellerId: st.sellerId, fx: st.fx, name: st.name, currency: st.currency }, orders, "api", "shopbase")
        : { created: 0, updated: 0, skipped: 0, errors: [] as string[] };
      await touchShopBaseSync(st.id);
      shopbase.push({ store: st.name, ok: true, received: orders.length, created: r.created, updated: r.updated, skipped: r.skipped });
    } catch (e) {
      shopbase.push({ store: st.name, ok: false, error: String((e as Error)?.message ?? e).slice(0, 160) });
    }
  }

  // ---- 1b3. WooCommerce: kéo đơn mới cho MỌI store đã cấu hình (v496) ----
  // Cùng khuôn ShopBase: cửa sổ từ lastSyncAt - 1 ngày (overlap bắt đơn sửa), chưa sync thì 60 ngày.
  // Dedup theo (woocommerce, external_id). Store chưa cấu hình → bỏ qua êm.
  const woocommerce: { store: string; ok: boolean; received?: number; created?: number; updated?: number; skipped?: number; imgFilled?: number; error?: string }[] = [];
  for (const st of stores) {
    const cred = (((st.c ?? {}) as Record<string, unknown>).woocommerce ?? null) as WooCred | null;
    if (!wooConfigured(cred)) continue;
    if (Date.now() > ingestDeadline) { woocommerce.push({ store: st.name, ok: false, error: "skipped (time budget)" }); continue; }
    try {
      const base = cred!.lastSyncAt ? new Date(cred!.lastSyncAt).getTime() - 86400_000 : Date.now() - 60 * 86400_000;
      const raw = await fetchWooOrders(cred!, { after: new Date(base).toISOString(), maxPages: 4 });
      const orders = raw.map(normalizeWooOrder).filter((o) => o.externalId);
      // v564 · LUÔN gọi insertEtsyOrders (kể cả 0 đơn mới) — bên trong có backfill seller cho đơn Woo cũ
      // trống seller; trước đây bị gác sau "orders.length" nên store vắng đơn thì backfill không bao giờ chạy.
      const r = await insertEtsyOrders({ id: st.id, sellerId: st.sellerId, fx: st.fx, name: st.name, currency: st.currency }, orders, "api", "woocommerce");
      // v565 · backfill ảnh item cho đơn cũ thiếu image_url (kéo về trước v561, ngoài cửa sổ sync)
      const bi = await backfillWooItemImages(st.id, cred!).catch(() => ({ scanned: 0, filled: 0 }));
      await touchWooSync(st.id);
      woocommerce.push({ store: st.name, ok: true, received: orders.length, created: r.created, updated: r.updated, skipped: r.skipped, imgFilled: bi.filled });
    } catch (e) {
      woocommerce.push({ store: st.name, ok: false, error: String((e as Error)?.message ?? e).slice(0, 160) });
    }
  }

  // ---- 1c. TikTok Shipping: tự lấy label cho đơn ĐÃ Arrange (có package) mà chưa có label ----
  // Idempotent: đơn có tiktok_labels rồi thì bỏ qua. Đơn chưa Arrange → chưa có package → thử lại vòng sau.
  let ttLabelSweep: { tried: number; got: number; error?: string } = { tried: 0, got: 0 };
  if (Date.now() < sweepDeadline) {
    try {
      const rows = (await db.execute(sql`
        SELECT id FROM orders
        WHERE platform='tiktok' AND shipping_type='TIKTOK' AND tiktok_labels IS NULL
          AND status NOT IN ('shipped','delivered','completed','cancel','trash')
          AND ordered_at > now() - interval '10 days'
        ORDER BY ordered_at DESC LIMIT 10
      `)).rows as { id: string }[];
      for (const r of rows) {
        if (Date.now() > sweepDeadline) break;
        ttLabelSweep.tried++;
        try { const res = await fetchAndStoreTiktokLabels(r.id); if (res.ok) ttLabelSweep.got++; } catch { /* skip */ }
      }
    } catch (e) { ttLabelSweep = { tried: 0, got: 0, error: String((e as Error)?.message ?? e).slice(0, 160) }; }
  }

  // ---- 1d. TikTok Seller Shipping: tự đẩy tracking (supplier trả về) lên TikTok. Idempotent qua tiktok_tracking_pushed_at. ----
  // BUG CŨ 1: lọc `shipping_type='SELLER'` nên đơn lưu NULL (do bug đọc shipping_type rỗng) KHÔNG
  //           BAO GIỜ được quét → shop nào TikTok trả field rỗng là chết im. Giờ quét cả NULL/lạ,
  //           chỉ loại thẳng 'TIKTOK'; hàm push tự hỏi lại TikTok rồi ghi đúng loại vào DB.
  // BUG CŨ 2: `catch {}` nuốt sạch lỗi, summary chỉ có tried/pushed → không đời nào biết vì sao trượt.
  // BUG CŨ 3 (head-of-line): không có backoff → đơn hỏng vĩnh viễn được thử lại MỖI vòng, ăn hết
  //           ngân sách 50s, đơn mới có tracking không bao giờ tới lượt. Giờ lọc theo
  //           tiktok_push_next_at và ưu tiên đơn ít lần thử nhất + mới nhất (cần MIGRATION v163).
  let ttTrackSweep: { tried: number; pushed: number; failed?: number; reasons?: string[]; error?: string } = { tried: 0, pushed: 0 };
  if (Date.now() < sweepDeadline) {
    try {
      const rows = (await db.execute(sql`
        SELECT o.id FROM orders o
        JOIN fulfillment_orders fo ON fo.order_id = o.id
        WHERE o.platform='tiktok' AND (o.shipping_type IS DISTINCT FROM 'TIKTOK')
          AND fo.tracking_number IS NOT NULL AND fo.tiktok_tracking_pushed_at IS NULL
          AND (fo.tiktok_push_next_at IS NULL OR fo.tiktok_push_next_at < now())
          AND o.status NOT IN ('cancel','trash')
          AND o.ordered_at > now() - interval '60 days'
        GROUP BY o.id, o.ordered_at
        ORDER BY min(fo.tiktok_push_attempts) ASC, o.ordered_at DESC
        LIMIT 200
      `)).rows as { id: string }[];
      const reasons: string[] = [];
      let failed = 0;
      for (const r of rows) {
        if (Date.now() > sweepDeadline) break;
        ttTrackSweep.tried++;
        try {
          const res = await pushTiktokTrackingForOrder(r.id);
          ttTrackSweep.pushed += res.pushed;
          if (!res.pushed) {
            failed++;
            const why = res.errors?.[0] ?? res.reason ?? "unknown";
            if (why !== "no new tracking to push" && reasons.length < 8) reasons.push(`${r.id.slice(0, 8)}: ${why.slice(0, 140)}`);
          }
        } catch (e) { failed++; if (reasons.length < 8) reasons.push(`${r.id.slice(0, 8)}: ${String((e as Error)?.message ?? e).slice(0, 140)}`); }
      }
      ttTrackSweep.failed = failed;
      if (reasons.length) ttTrackSweep.reasons = reasons;
    } catch (e) { ttTrackSweep = { tried: 0, pushed: 0, error: String((e as Error)?.message ?? e).slice(0, 160) }; }
  }

  // ---- 1b. Shopify: đẩy tracking NGƯỢC lên Shopify cho đơn đã có tracking mà chưa đẩy ----
  // Cùng khuôn với sweep TikTok: lọc theo shopify_push_next_at (backoff) + ưu tiên ít lần thử nhất,
  // để 1 đơn hỏng (vd thiếu scope write_merchant_managed_fulfillment_orders) không ăn hết ngân sách.
  let shTrackSweep: { tried: number; pushed: number; failed?: number; reasons?: string[]; error?: string } = { tried: 0, pushed: 0 };
  if (Date.now() < sweepDeadline) {
    try {
      const rows = (await db.execute(sql`
        SELECT o.id FROM orders o
        JOIN fulfillment_orders fo ON fo.order_id = o.id
        WHERE o.platform='shopify'
          AND fo.tracking_number IS NOT NULL AND fo.shopify_tracking_pushed_at IS NULL
          AND (fo.shopify_push_next_at IS NULL OR fo.shopify_push_next_at < now())
          AND o.status NOT IN ('cancel','trash')
          AND o.ordered_at > now() - interval '60 days'
        GROUP BY o.id, o.ordered_at
        ORDER BY min(fo.shopify_push_attempts) ASC, o.ordered_at DESC
        LIMIT 200
      `)).rows as { id: string }[];
      const reasons: string[] = [];
      let failed = 0;
      for (const r of rows) {
        if (Date.now() > sweepDeadline) break;
        shTrackSweep.tried++;
        try {
          const res = await pushShopifyTrackingForOrder(r.id);
          shTrackSweep.pushed += res.pushed;
          if (!res.pushed) {
            failed++;
            const why = res.errors?.[0] ?? res.reason ?? "unknown";
            if (why !== "no new tracking to push" && reasons.length < 8) reasons.push(`${r.id.slice(0, 8)}: ${why.slice(0, 140)}`);
          }
        } catch (e) { failed++; if (reasons.length < 8) reasons.push(`${r.id.slice(0, 8)}: ${String((e as Error)?.message ?? e).slice(0, 140)}`); }
      }
      shTrackSweep.failed = failed;
      if (reasons.length) shTrackSweep.reasons = reasons;
    } catch (e) { shTrackSweep = { tried: 0, pushed: 0, error: String((e as Error)?.message ?? e).slice(0, 160) }; }
  }

  // ---- 1b4. WooCommerce (v641): đẩy tracking NGƯỢC lên Woo + set completed ----
  // Trước đây Woo CHỈ kéo đơn về, không đẩy tracking lên → đơn Sorawix nằm "Processing" mãi,
  // khách không nhận được mail tracking. Cùng khuôn sweep TikTok/Shopify: backoff + ưu tiên ít lần thử.
  // Chưa chạy MIGRATION_v641 → query lỗi êm (error ghi vào summary), các job khác không ảnh hưởng.
  let wooTrackSweep: { tried: number; pushed: number; failed?: number; reasons?: string[]; error?: string } = { tried: 0, pushed: 0 };
  if (Date.now() < sweepDeadline) {
    try {
      const rows = (await db.execute(sql`
        SELECT o.id FROM orders o
        JOIN fulfillment_orders fo ON fo.order_id = o.id
        WHERE o.platform='woocommerce'
          AND fo.tracking_number IS NOT NULL AND fo.woo_tracking_pushed_at IS NULL
          AND (fo.woo_push_next_at IS NULL OR fo.woo_push_next_at < now())
          AND o.status NOT IN ('cancel','trash')
          AND o.ordered_at > now() - interval '60 days'
        GROUP BY o.id, o.ordered_at
        ORDER BY min(fo.woo_push_attempts) ASC, o.ordered_at DESC
        LIMIT 200
      `)).rows as { id: string }[];
      const reasons: string[] = [];
      let failed = 0;
      for (const r of rows) {
        if (Date.now() > sweepDeadline) break;
        wooTrackSweep.tried++;
        try {
          const res = await pushWooTrackingForOrder(r.id);
          wooTrackSweep.pushed += res.pushed;
          if (!res.pushed) {
            failed++;
            const why = res.errors?.[0] ?? res.reason ?? "unknown";
            if (why !== "no new tracking to push" && reasons.length < 8) reasons.push(`${r.id.slice(0, 8)}: ${why.slice(0, 140)}`);
          }
        } catch (e) { failed++; if (reasons.length < 8) reasons.push(`${r.id.slice(0, 8)}: ${String((e as Error)?.message ?? e).slice(0, 140)}`); }
      }
      wooTrackSweep.failed = failed;
      if (reasons.length) wooTrackSweep.reasons = reasons;
    } catch (e) { wooTrackSweep = { tried: 0, pushed: 0, error: String((e as Error)?.message ?? e).slice(0, 160) }; }
  }

  // ---- 1b5. Backfill order_label Shopify (v659) ----
  // Đơn Shopify CŨ (trước v652) chưa có nhãn TALEWIX-1037-… nên search mã ngắn không ra.
  // Mỗi tick kéo order_number từ Shopify cho tối đa 250 đơn thiếu nhãn (1 call API/store) →
  // vài tick là phủ hết lịch sử, sau đó mỗi tick chỉ tốn 1 SELECT rỗng.
  let shLabelBackfill: { scanned: number; labeled: number; errors?: string[] } | { error: string } = { scanned: 0, labeled: 0 };
  if (Date.now() < sweepDeadline) {
    try {
      const r = await backfillShopifyOrderLabels(250);
      shLabelBackfill = { scanned: r.scanned, labeled: r.labeled, ...(r.errors.length ? { errors: r.errors.slice(0, 5) } : {}) };
    } catch (e) { shLabelBackfill = { error: String((e as Error)?.message ?? e).slice(0, 160) }; }
  }


  // ---- 2/2b/3. Ba poll backup: Printway · Printify · ONOS+WEM ----
  // BUG CŨ: chạy CỐ ĐỊNH theo thứ tự printway → printify → onosWem. Hết 50s ở giữa chừng thì
  // onosWem BỊ BỎ mà summary vẫn để `null` — nhìn log không phân biệt được "không có gì để làm"
  // với "hết giờ, không chạy". ONOS/Compassup/Lenful nằm trong onosWem nên nó luôn là thằng đói.
  // Sửa: (a) đánh dấu rõ `skipped (time budget)`, (b) XOAY vòng thứ tự theo phút để không nhà nào
  // vĩnh viễn đứng cuối hàng.
  const results: Record<string, unknown> = { printway: null, printify: null, onosWem: null, supportMail: null, metaRules: null, pagePosts: null };
  // v627 · pagePosts (bài hẹn giờ FB/IG — v614) chạy ĐẦU TIÊN, NGOÀI vòng xoay: job nhạy giờ và
  // phải chạy TRỌN VẸN. Trước đây nằm trong vòng xoay, có lượt rơi cuối hàng đúng lúc ngân sách đã
  // cạn → function bị ngắt GIỮA lúc đăng (FB+IG đã lên nhưng chưa kịp ghi done → row kẹt
  // 'processing'). Job này rẻ (≤10 bài/lượt, đa số lượt 0 bài) nên không làm các job sau đói.
  try { results.pagePosts = await processPagePostQueue(); }
  catch (e) { results.pagePosts = { ok: false, error: String((e as Error)?.message ?? e).slice(0, 160) }; }
  const jobs: Array<{ key: string; run: () => Promise<unknown> }> = [
    { key: "printway", run: () => syncPrintway({ force: false, budgetMs: Math.max(6000, deadline - Date.now() - 2000) }) },
    { key: "printify", run: () => syncPrintify({ force: false }) },
    { key: "onosWem", run: () => syncOnosWem({ force: false }) },
    // v392/v393: kéo mail các hộp thư support (IMAP) về /support-email — tự bỏ qua nếu chưa cấu hình.
    { key: "supportMail", run: () => syncSupportMail({ force: false }) },
    // v570 · rule engine Meta ads (gate 2h bên trong runMetaRuleEngine — gọi mỗi tick vẫn rẻ).
    { key: "metaRules", run: () => runMetaRuleEngine() },
  ];
  const rot = Math.floor(started / 600_000) % jobs.length; // đổi thứ tự mỗi 10 phút
  for (let i = 0; i < jobs.length; i++) {
    const job = jobs[(i + rot) % jobs.length];
    if (Date.now() >= deadline) { results[job.key] = { ok: false, error: "skipped (time budget)" }; continue; }
    try { results[job.key] = await job.run(); }
    catch (e) { results[job.key] = { ok: false, error: String((e as Error)?.message ?? e).slice(0, 160) }; }
  }
  const { printway, printify, onosWem, supportMail, metaRules, pagePosts } = results;

  const summary = { ok: true, ms: Date.now() - started, etsy, tiktok, shopbase, woocommerce, ttLabelSweep, ttTrackSweep, shTrackSweep, wooTrackSweep, shLabelBackfill, printway, printify, onosWem, supportMail, metaRules, pagePosts, dailyBrief };
  console.log("[cron/tick]", JSON.stringify({ ms: summary.ms, stores: etsy.length }));
  return NextResponse.json(summary);
}

export async function GET(req: NextRequest) { return tick(req); }
export async function POST(req: NextRequest) { return tick(req); }
