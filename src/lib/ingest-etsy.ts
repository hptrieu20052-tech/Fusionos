import { db, schema } from "@/lib/db";
import { beforeLaunch } from "@/lib/ingest-cutoff";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { ignoredSet } from "@/lib/ignored-orders";
import { decodeEntities } from "@/lib/variant-display";
import { storeFeePct, estFee } from "@/lib/fee";

export type InItem = {
  title?: string; sku?: string; qty?: number; price?: number;
  variant?: string; personalization?: string; listingId?: string; productUrl?: string; imageUrl?: string;
  files?: { name: string; url: string }[]; // ảnh khách upload trên Etsy
};
export type InOrder = {
  externalId?: string; buyerFirst?: string; buyerLast?: string;
  addr1?: string; addr2?: string; city?: string; state?: string; zip?: string; country?: string;
  formattedAddress?: string; // địa chỉ đầy đủ sàn tự ghép (Copy address) — bảo hiểm không thiếu dòng
  total?: number; fee?: number; orderedAt?: string; note?: string; platformStatus?: string; shippingType?: string;
  orderLabel?: string; // v651 · nhãn đơn đọc được (vd TALEWIX-1451 từ #1451 Shopify) — hiện trên card + search
  shippingMethod?: string; // mức ship khách chọn (Express/Standard…)
  utmSource?: string; utmMedium?: string; utmCampaign?: string; // quy đơn về video × kênh (Shopify landing_site)
  items?: InItem[];
};
export type IngestStore = { id: string; sellerId: string | null; fx: unknown; name: string; currency?: string | null };

// Decode HTML entity NGAY KHI LƯU (Etsy trả "3&quot;") → đơn mới sạch trong DB,
// và file đẩy sang nhà in cũng không dính chuỗi rác.
const s = (v: unknown) => (typeof v === "string" && v.trim() ? decodeEntities(v).trim() : null);
const num = (v: unknown) => { const n = Number(v); return isNaN(n) ? 0 : n; };
// Chống rác lọt vào ô State: extension đời cũ có lúc đọc nhầm trạng thái đơn (o.state="active"…)
// vào field bang. Nếu giá trị là từ trạng thái đơn thì bỏ (để trống còn hơn sai).
const ORDER_STATUS_WORDS = /^(active|open|paid|unpaid|completed|complete|processing|pending|new|created|shipped|in[_\s-]?transit|delivered|cancel(?:led|ed)?|refunded?|void|declined|chargeback|fulfilled|partially[_\s-]?fulfilled)$/i;
const cleanState = (v: unknown) => { const x = s(v); return x && ORDER_STATUS_WORDS.test(x) ? null : x; };


// Ghi đơn Etsy đã chuẩn hoá vào DB. Dedup theo (platform=etsy, external_id).
// orderedAt = NGÀY KÉO ĐƠN (thời điểm ingest) để mọi thống kê tính theo ngày kéo.
export async function insertEtsyOrders(store: IngestStore, orders: InOrder[], source: "extension" | "api" = "api", platform: "etsy" | "tiktok" | "shopify" | "shopbase" | "woocommerce" = "etsy") {
  const fx = Number(store.fx) > 0 ? Number(store.fx) : 1;
  // v724 · LƯỚI ĐỠ DẤU PHẨY EU (vụ JuliaArtsShop 04/12: €18,60 → bot báo $1,860): máy nào còn chạy
  // extension CŨ sẽ parse "18,60" thành 1860. Dấu vết đặc trưng: store ngoại tệ (≠USD) + total SỐ
  // NGUYÊN ≥ 500 (đơn POD thật hiếm khi chẵn tròn ≥500) → chia 100 TOÀN BỘ tiền của đơn (total/fee/
  // giá item) cho nhất quán. Extension đã vá parser (v698-ext) nhưng server PHẢI tự vệ — không thể
  // trông chờ mọi máy nhớ reload. Nếu một ngày có đơn thật ≥$500 chẵn tròn qua extension: số hiện
  // ÷100, admin thấy lệch sửa tay 1 đơn — rẻ hơn nhiều so với thổi ×100 phá Finance cả store.
  const curr = String(store.currency ?? "").toUpperCase();
  if (source === "extension" && curr && curr !== "USD") {
    for (const o of orders) {
      const t = num(o.total);
      if (t >= 500 && Number.isInteger(t)) {
        o.total = t / 100;
        if (num(o.fee) > 0) o.fee = num(o.fee) / 100;
        for (const it of o.items ?? []) if (num(it.price) > 0) it.price = num(it.price) / 100;
      }
    }
  }
  // Phí sàn: API đơn của Etsy/TikTok KHÔNG kèm phí (chỉ có khi quyết toán) → ước tính theo % của shop.
  const feePct = await storeFeePct(store.id);
  let created = 0, skipped = 0;
  const createdIds: string[] = [];
  const errors: string[] = [];
  let updated = 0;

  // Đơn đã ship/hoàn tất/huỷ trên sàn → KHÔNG tạo mới (đơn cũ hệ thống trước); đơn đã có vẫn merge bình thường
  const SHIPPED_LIKE = /shipped|in_transit|delivered|completed|cancel/i;
  // HUỶ / HOÀN TIỀN TOÀN BỘ / void → không kéo về (bug cũ: chỉ bắt "cancel", để lọt "fully refunded").
  const CANCEL_LIKE = /cancel|refund|void|declined|chargeback/i;

  // Blocklist đơn hệ thống CŨ — hỏi DB 1 lần cho cả lô, không hỏi từng đơn
  const blocked = await ignoredSet(orders.map((o) => String(o.externalId ?? "")));

  // ---- v542 · STORE WOO NHIỀU SELLER: đơn thuộc về CHỦ LISTING, không phải chủ store ----
  // items[].listingId = Woo product_id → tra bảng woo_product_owners (storeId, productId) → createdBy.
  // Item đầu tiên có dòng owner quyết định seller của đơn; listing admin (không có dòng) → seller của store như cũ.
  let wooOwner = new Map<number, string>();
  if (platform === "woocommerce") {
    try {
      const pids = Array.from(new Set(orders
        .flatMap((o) => (Array.isArray(o.items) ? o.items : []).map((it) => Number(String(it.listingId ?? "").trim())))
        .filter((n) => Number.isFinite(n) && n > 0)));
      if (pids.length) {
        const own = await db.select({ productId: schema.wooProductOwners.productId, createdBy: schema.wooProductOwners.createdBy })
          .from(schema.wooProductOwners)
          .where(and(eq(schema.wooProductOwners.storeId, store.id), inArray(schema.wooProductOwners.productId, pids)));
        wooOwner = new Map(own.filter((r) => r.createdBy).map((r) => [Number(r.productId), String(r.createdBy)]));
      }
    } catch { /* bảng chưa migrate → theo seller của store như cũ */ }
  }
  const sellerFor = (o: InOrder): string | null => {
    if (platform === "woocommerce" && wooOwner.size) {
      for (const it of (Array.isArray(o.items) ? o.items : [])) {
        const own = wooOwner.get(Number(String(it.listingId ?? "").trim()));
        if (own) return own;
      }
    }
    return store.sellerId;
  };

  // ---- ADDRESS 2 LẤY TỪ COPY ADDRESS (formatted_address) — NGUỒN CHUẨN 100% CỦA ETSY ----
  // Extension đôi khi để second_line rác ("Apt 101") lọt vào addr2. Copy address là địa chỉ Etsy SẼ SHIP,
  // nên addr2 phải SUY RA TỪ đó. Copy address dạng nhiều dòng: Name / Street1 / [Street2] / City ST ZIP / Country.
  // Không có Copy address → giữ nguyên addr2 extension trả (KHÔNG dùng dấu hiệu leak, không đoán).
  const normA = (v: string) => v.toLowerCase().replace(/[^a-z0-9]/g, "");
  const parseFormatted = (fa: string): { addr1: string; addr2: string } | null => {
    let lines = fa.split(/[\r\n]+/).map((t) => t.trim()).filter(Boolean);
    if (lines.length < 3) lines = fa.split(/\s*,\s*/).map((t) => t.trim()).filter(Boolean);
    if (lines.length < 3) return null;
    let end = lines.length;
    if (/^(united states|usa|u\.?s\.?a?\.?|canada|australia|united kingdom|u\.?k\.?)$/i.test(lines[end - 1])) end--; // bỏ country
    let cityIdx = -1;
    for (let i = end - 1; i >= 1; i--) { if (/\d{4,}/.test(lines[i])) { cityIdx = i; break; } } // dòng City ST ZIP (có ZIP)
    if (cityIdx < 2) return null; // cần Name(0) + Street1(1) + City
    const street = lines.slice(1, cityIdx); // các dòng phố giữa Name và City
    if (!street.length) return null;
    return { addr1: street[0], addr2: street.slice(1).join(" ") };
  };
  const resolveAddr2 = (o: InOrder): string | null => {
    const raw = s(o.addr2);
    const fa = s(o.formattedAddress);
    if (!fa) return raw; // không có Copy address → giữ nguyên, không đoán
    const p = parseFormatted(fa);
    if (p) return s(p.addr2); // SUY RA addr2 từ Copy address (rỗng nếu Copy address không có dòng phụ → không có apt)
    if (raw) return normA(fa).includes(normA(raw)) ? raw : null; // parse không được → chỉ giữ raw nếu có trong Copy address
    return null;
  };

  for (const o of orders.slice(0, 500)) {
    const ext = s(o.externalId);
    if (!ext) { skipped++; continue; }
    if (blocked.has(ext)) { skipped++; continue; } // đơn đã xử lý ở hệ thống cũ → bỏ qua, tránh in đúp
    try {
      const [dup] = await db.select().from(schema.orders)
        .where(and(eq(schema.orders.platform, platform as never), eq(schema.orders.externalId, ext))).limit(1);
      if (dup) {
        // Đơn đã HUỶ / HOÀN TIỀN TOÀN BỘ trên sàn (dù trước đó kéo về lúc còn active) →
        // đánh dấu CANCEL để loại khỏi việc + hết cảnh báo "assign design", không merge/đẩy nữa.
        if (o.platformStatus && CANCEL_LIKE.test(String(o.platformStatus)) && !["cancel", "trash"].includes(dup.status)) {
          await db.update(schema.orders).set({ status: "cancel" as never, platformStatus: s(o.platformStatus), updatedAt: new Date() }).where(eq(schema.orders.id, dup.id));
          updated++; continue;
        }
        // MERGE: đơn đã có → chỉ điền field còn TRỐNG (đơn kéo lần đầu từ list thiếu địa chỉ,
        // mở chi tiết trên Etsy rồi Push lại là địa chỉ/total/note tự vào — không đè dữ liệu đã sửa tay).
        const patch: Record<string, unknown> = {};
        const fillIf = (col: string, cur: unknown, val: string | null) => { if (val && (!cur || String(cur).trim() === "")) patch[col] = val; };
        fillIf("orderLabel", dup.orderLabel, s(o.orderLabel)); // v651 · backfill nhãn khi webhook sau mang theo
        fillIf("buyerFirst", dup.buyerFirst, s(o.buyerFirst));
        fillIf("buyerLast", dup.buyerLast, s(o.buyerLast));
        fillIf("addr1", dup.addr1, s(o.addr1));
        fillIf("addr2", dup.addr2, resolveAddr2(o));
        fillIf("city", dup.city, s(o.city));
        fillIf("state", dup.state, s(o.state));
        fillIf("zip", dup.zip, s(o.zip));
        fillIf("buyerNote", dup.buyerNote, s(o.note)); // note KHÁCH vào cột riêng buyer_note
        // shipping_type: đơn cũ lưu NULL/chuỗi lạ (bug đọc field rỗng của TikTok) → sweep đẩy tracking
        // không bao giờ chạm tới. Chỉ VÁ khi bản mới rõ ràng SELLER/TIKTOK và bản cũ chưa chuẩn.
        {
          const nt = s(o.shippingType);
          const cur = String(dup.shippingType ?? "").trim();
          if (nt && (nt === "SELLER" || nt === "TIKTOK") && cur !== "SELLER" && cur !== "TIKTOK") patch.shippingType = nt;
        }
        if (s(o.country) && (!dup.country || dup.country === "United States")) {
          if (s(o.country) !== dup.country) patch.country = s(o.country);
        }
        // DỌN Address 2 cũ theo bản kéo MỚI (ext ≥1.9.12 đã chặn địa chỉ shop rò): khi cùng người
        // (addr1 khớp) HOẶC có Copy address mà addr2 khác → đồng bộ (thay apt thật / xoá rác "Apt 101").
        if (dup.addr2 && String(dup.addr2).trim()) {
          const cur = String(dup.addr2).trim();
          const good = resolveAddr2(o);
          const sameAddr1 = !!s(o.addr1) && normA(s(o.addr1)!) === normA(String(dup.addr1 || ""));
          if ((s(o.formattedAddress) || sameAddr1) && (good ?? "") !== cur) patch.addr2 = good;
        }
        const inTotal = num(o.total);
        if (inTotal > 0 && (!dup.total || Number(dup.total) === 0)) patch.total = (inTotal / fx).toFixed(2);
        // v542 · đơn Woo kéo về TRƯỚC fix chưa gán seller → tự lành theo chủ listing ở lần sync sau.
        // Chỉ điền khi đơn đang TRỐNG seller — không đè gán tay.
        if (platform === "woocommerce" && !dup.sellerId) {
          const own = sellerFor(o);
          if (own) patch.sellerId = own;
        }
        // MERGE ITEM: điền blank title/variant/price/image/personalization cho item.
        // (đơn cũ import Excel/harvest thiếu → kéo lại từ API/extension là tự lành, KHÔNG đè dữ liệu đã có).
        let itemUpdated = false;
        const inItems = Array.isArray(o.items) ? o.items : [];
        if (inItems.length) {
          const exItems = await db.select().from(schema.orderItems).where(eq(schema.orderItems.orderId, dup.id));
          const blank = (v: unknown) => !v || String(v).trim() === "" || String(v).startsWith("Etsy order ");
          // MATCH ITEM 1-1, mỗi item DB chỉ được khớp MỘT LẦN.
          // BUG CŨ (nguy hiểm): đơn có 2+ item CÙNG listing → find() theo listingId trỏ cả 2 vào item đầu,
          // luật "dài hơn thì đè" biến 2 item khác size/tên cá nhân hoá thành GIỐNG HỆT NHAU → in sai cho khách.
          // Thứ tự ưu tiên: (1) listingId KHÔNG mơ hồ · (2) nhiều item cùng listing → theo VỊ TRÍ trong nhóm đó
          // · (3) index chỉ khi không mâu thuẫn listing · (4) item chưa gán listing. Tuyệt đối không "mượn" item listing khác.
          const used = new Set<string>();
          const guessedLid = new Set<string>(); // listing đã từng ghép ĐOÁN MÒ → slot còn lại của nó KHÔNG được tin
          const lower = (v: unknown) => String(v ?? "").trim().toLowerCase();
          type ExItem = (typeof exItems)[number];
          // Đếm số item CÙNG listing ở DB và ở bản push. CHỈ suy luận "còn 1 slot → chắc chắn" khi
          // hai bên KHỚP SỐ LƯỢNG (nếu DB thiếu/thừa item của listing đó thì slot còn lại có thể là
          // của item KHÁC → cấm điền, tránh in nhầm — phát hiện qua mô phỏng 500k đơn).
          const dbLidCount = new Map<string, number>();
          for (const x of exItems) { const k = x.etsyListingId ?? "∅"; dbLidCount.set(k, (dbLidCount.get(k) ?? 0) + 1); }
          const inLidCount = new Map<string, number>();
          for (const it of inItems) { const k = s(it.listingId) ?? "∅"; inLidCount.set(k, (inLidCount.get(k) ?? 0) + 1); }
          const cleanGroup = (lid: string) => !guessedLid.has(lid) && (inLidCount.get(lid) ?? 0) === (dbLidCount.get(lid) ?? 0);
          // matchFor trả kèm cờ `confirmed`: TRUE = ghép chắc chắn bằng NỘI DUNG (listing riêng, hoặc
          // personalization/variant riêng biệt). FALSE = chỉ đoán theo VỊ TRÍ vì mơ hồ.
          // v87: khi confirmed=false thì TUYỆT ĐỐI không ghi personalization/variant — để tránh ca
          // "đơn nhiều item CÙNG listing, tên trống + Etsy đảo thứ tự" gán tên vào nhầm dòng.
          const matchFor = (inIt: InItem, i: number): { ex: ExItem | null; confirmed: boolean } => {
            const lid = s(inIt.listingId);
            if (lid) {
              const cands = exItems.filter((x) => !used.has(x.id) && x.etsyListingId === lid);
              // "chỉ còn 1 ứng viên" chỉ CHẮC CHẮN khi số item cùng listing KHỚP (không thiếu/thừa)
              // và listing chưa từng bị đoán mò.
              if (cands.length === 1) return { ex: cands[0], confirmed: cleanGroup(lid) };
              if (cands.length > 1) {
                // NHIỀU item cùng listing: Etsy KHÔNG cam kết thứ tự giữa 2 lần sync → khớp theo
                // NỘI DUNG trước (personalization rồi variant trùng). Trùng duy nhất = CHẮC CHẮN.
                const pz = lower(inIt.personalization);
                if (pz) {
                  const byPz = cands.filter((x) => lower(x.personalization) === pz);
                  if (byPz.length === 1) return { ex: byPz[0], confirmed: true };
                  if (byPz.length > 1) {
                    // trùng cả tên → dùng variant tách tiếp trong nhóm trùng tên
                    const vr = lower(inIt.variant);
                    const byVr = vr ? byPz.filter((x) => lower(x.variant) === vr) : [];
                    if (byVr.length === 1) return { ex: byVr[0], confirmed: true };
                    return { ex: byPz[i % byPz.length] && byPz.includes(exItems[i]) ? exItems[i] : byPz[0], confirmed: true }; // trùng hệt nhau → ghép sao cũng ra kết quả y hệt (vô hại)
                  }
                }
                // KHÔNG dùng variant/size để XÁC NHẬN điền tên: variant KHÔNG phải mã định danh —
                // khi slot đúng bị rớt variant, size lại trỏ trúng slot của item KHÁC cùng size → in nhầm
                // (mô phỏng 500k phát hiện). Chỉ tin đường loại trừ 1-1 (cands.length===1 + cleanGroup).
                // KHÔNG phân biệt được bằng tên → đoán theo vị trí NHƯNG đánh dấu chưa chắc.
                const byIdx = exItems.length === inItems.length ? exItems[i] : null;
                const guess = byIdx && cands.includes(byIdx) ? byIdx : cands[0];
                guessedLid.add(lid); // listing này đã phải đoán → slot còn lại của nó cũng không được tin
                return { ex: guess, confirmed: false };
              }
            }
            // Khớp theo VỊ TRÍ chỉ được nối 2 item CÙNG TÌNH TRẠNG LISTING (cùng mã, hoặc cùng không có).
            // Nếu để item không-listing "ăn" slot của item có-listing (hay ngược lại) sẽ làm LỆCH phép
            // đếm nhóm → suy luận loại trừ sai → in nhầm (mô phỏng 2 triệu đơn phát hiện, cực hiếm).
            const eqLid = (a: string | null, b: string | null) => (a ?? null) === (b ?? null);
            if (exItems.length === inItems.length && exItems[i] && !used.has(exItems[i].id) && eqLid(lid, exItems[i].etsyListingId)) {
              // chỉ CHẮC CHẮN khi đơn đúng 1 item (không thể mơ hồ); nhiều item khớp vị trí = phỏng đoán → không ghi tên.
              return { ex: exItems[i], confirmed: inItems.length === 1 };
            }
            const fb = exItems.find((x) => !used.has(x.id) && eqLid(lid, x.etsyListingId)) ?? null;
            return { ex: fb, confirmed: exItems.length === 1 && inItems.length === 1 };
          };
          for (let i = 0; i < inItems.length; i++) {
            const inIt = inItems[i];
            const { ex, confirmed } = matchFor(inIt, i);
            if (!ex) {
              // Đơn trong DB THIẾU item so với sàn (harvest cũ gộp/thiếu) → BỔ SUNG, không bỏ rơi item của khách.
              if (s(inIt.title) && exItems.length + 0 < inItems.length) {
                await db.insert(schema.orderItems).values({
                  orderId: dup.id,
                  productTitle: s(inIt.title)!,
                  internalSku: s(inIt.sku),
                  qty: num(inIt.qty) || 1,
                  unitPrice: (num(inIt.price) / fx).toFixed(2),
                  variant: s(inIt.variant),
                  personalization: s(inIt.personalization),
                  etsyListingId: s(inIt.listingId),
                  productUrl: s(inIt.productUrl),
                  imageUrl: s(inIt.imageUrl),
                  buyerFiles: Array.isArray(inIt.files) && inIt.files.length ? inIt.files : null,
                });
                itemUpdated = true;
              }
              continue;
            }
            used.add(ex.id);
            const ip: Record<string, unknown> = {};
            if (s(inIt.title) && blank(ex.productTitle)) ip.productTitle = s(inIt.title);
            // v87 — VARIANT/PERSONALIZATION: chỉ điền khi ô đang TRỐNG *và* ghép được XÁC NHẬN (confirmed).
            // Thực tế push lại luôn ra ĐỦ hoặc KHÔNG (không có bản cụt cần "nối dài") → đã có giá trị thì
            // KHÓA CỨNG, không bao giờ đè. Và không confirmed (đơn nhiều item cùng listing, không phân biệt
            // được bằng nội dung) thì KHÔNG đoán theo vị trí để điền → tránh gán tên vào nhầm dòng.
            const inVar = s(inIt.variant);
            if (confirmed && blank(ex.variant) && inVar) ip.variant = inVar;
            if (s(inIt.imageUrl) && blank(ex.imageUrl)) ip.imageUrl = s(inIt.imageUrl);
            const inPz = s(inIt.personalization);
            if (confirmed && blank(ex.personalization) && inPz) ip.personalization = inPz;
            if (s(inIt.listingId) && !ex.etsyListingId) ip.etsyListingId = s(inIt.listingId);
            // Ảnh khách upload: điền khi chưa có, hoặc khi bản mới có NHIỀU ảnh hơn.
            const inFiles = Array.isArray(inIt.files) ? inIt.files : [];
            const exFiles = Array.isArray(ex.buyerFiles) ? (ex.buyerFiles as unknown[]) : [];
            if (inFiles.length && inFiles.length >= exFiles.length) ip.buyerFiles = inFiles;
            const inPrice = num(inIt.price);
            if (inPrice > 0 && (!ex.unitPrice || Number(ex.unitPrice) === 0)) ip.unitPrice = (inPrice / fx).toFixed(2);
            if (Object.keys(ip).length) { await db.update(schema.orderItems).set(ip).where(eq(schema.orderItems.id, ex.id)); itemUpdated = true; }
          }
        }
        if (Object.keys(patch).length) {
          await db.update(schema.orders).set(patch).where(eq(schema.orders.id, dup.id));
          updated++;
        } else if (itemUpdated) { updated++; } else skipped++;
        continue;
      }

      // Đơn MỚI đã SHIP / HUỶ / HOÀN TIỀN TOÀN BỘ / void trên sàn → KHÔNG kéo về.
      // (bug: trước chỉ chặn /cancel/, để lọt "Fully refunded" → đơn refund vẫn vào FUSION).
      if (o.platformStatus && (SHIPPED_LIKE.test(String(o.platformStatus)) || CANCEL_LIKE.test(String(o.platformStatus)))) { skipped++; continue; }
      // MỐC LAUNCH: đơn đặt trước INGEST_SINCE → thuộc hệ thống cũ, bỏ qua (chống push đúp)
      if (beforeLaunch(o.orderedAt)) { skipped++; continue; }

      const items = Array.isArray(o.items) ? o.items : [];
      const subtotal = items.reduce((a, it) => a + num(it.price) * (num(it.qty) || 1), 0);
      const total = num(o.total) || subtotal;

      const [order] = await db.insert(schema.orders).values({
        externalId: ext, platform: platform as never,
        storeId: store.id, sellerId: sellerFor(o), source: source as never, status: "new",
        platformStatus: s(o.platformStatus),
        shippingType: s(o.shippingType),
        shippingMethod: s(o.shippingMethod),
        utmSource: s(o.utmSource), utmMedium: s(o.utmMedium), utmCampaign: s(o.utmCampaign),
        buyerFirst: s(o.buyerFirst), buyerLast: s(o.buyerLast),
        addr1: s(o.addr1), addr2: resolveAddr2(o), city: s(o.city), state: cleanState(o.state), zip: s(o.zip),
        country: s(o.country) ?? "United States",
        formattedAddress: s(o.formattedAddress),
        // Có phí THẬT từ nguồn (hiếm) → dùng luôn; không có → ƯỚC TÍNH theo % shop và bật cờ est.
        total: (total / fx).toFixed(2),
        platformFee: num(o.fee) > 0 ? (num(o.fee) / fx).toFixed(2) : estFee(total / fx, feePct),
        feeEstimated: !(num(o.fee) > 0) && feePct > 0,
        buyerNote: s(o.note), // note KHÁCH → cột riêng (note nội bộ do staff tự ghi)
        orderLabel: s(o.orderLabel), // v651 · vd TALEWIX-1451 (Shopify #1451) — null nếu nguồn không gửi
        orderedAt: new Date(),
      }).onConflictDoNothing().returning();
      if (!order) { skipped++; continue; } // request song song đã insert trước → coi như trùng

      const rows = items.length ? items : [{ title: `Etsy order ${ext}`, qty: 1, price: total } as InItem];
      for (const it of rows) {
        await db.insert(schema.orderItems).values({
          orderId: order.id,
          productTitle: s(it.title) ?? `Etsy order ${ext}`,
          internalSku: s(it.sku),
          qty: num(it.qty) || 1,
          unitPrice: (num(it.price) / fx).toFixed(2),
          variant: s(it.variant),
          personalization: s(it.personalization),
          etsyListingId: s(it.listingId),
          productUrl: s(it.productUrl),
          imageUrl: s(it.imageUrl),
          buyerFiles: Array.isArray(it.files) && it.files.length ? it.files : null,
        });
      }
      created++;
      if (order?.id) createdIds.push(order.id);
    } catch (e) {
      errors.push(`${ext}: ${String((e as Error)?.message ?? e).slice(0, 120)}`);
    }
  }

  // v561 · BACKFILL seller cho đơn Woo CŨ trống seller (đơn kéo về trước khi listing được gán chủ —
  // nằm ngoài cửa sổ sync nên merge không sờ lại). Chạy mỗi vòng, rẻ: chỉ quét đơn sellerId NULL.
  if (platform === "woocommerce") {
    try {
      const orphans = await db.select({ id: schema.orders.id }).from(schema.orders)
        .where(and(eq(schema.orders.storeId, store.id), eq(schema.orders.platform, "woocommerce" as never), isNull(schema.orders.sellerId))).limit(200);
      if (orphans.length) {
        const oids = orphans.map((o) => o.id);
        const its = await db.select({ orderId: schema.orderItems.orderId, lid: schema.orderItems.etsyListingId })
          .from(schema.orderItems).where(inArray(schema.orderItems.orderId, oids));
        const pids = Array.from(new Set(its.map((x) => Number(String(x.lid ?? "").trim())).filter((n) => Number.isFinite(n) && n > 0)));
        if (pids.length) {
          const own2 = await db.select({ productId: schema.wooProductOwners.productId, createdBy: schema.wooProductOwners.createdBy })
            .from(schema.wooProductOwners).where(and(eq(schema.wooProductOwners.storeId, store.id), inArray(schema.wooProductOwners.productId, pids)));
          const map2 = new Map(own2.filter((r) => r.createdBy).map((r) => [Number(r.productId), String(r.createdBy)]));
          for (const o of orphans) {
            const own = its.filter((x) => x.orderId === o.id).map((x) => map2.get(Number(String(x.lid ?? "").trim()))).find(Boolean);
            if (own) await db.update(schema.orders).set({ sellerId: own }).where(eq(schema.orders.id, o.id));
          }
        }
      }
    } catch { /* backfill là phụ — bảng chưa migrate thì bỏ qua */ }
  }
  await db.update(schema.stores).set({ lastSyncAt: new Date() }).where(eq(schema.stores.id, store.id));
  // Thông báo SALE về Telegram theo team (lỗi Telegram không ảnh hưởng ingest)
  if (createdIds.length) {
    try { const { notifyNewSales } = await import("@/lib/telegram"); await notifyNewSales(createdIds); } catch { /* bỏ qua */ }
  }
  return { created, updated, skipped, errors: errors.slice(0, 20) };
}
