// v730 · AI SUPPORT cho Customer Emails — tầng tự động đặt TRÊN inbox v393/394.
//
// Luồng (user chốt 05-12: "Mức 1 + 2" + "báo về tele, xác nhận qua tele luôn"):
//  1. Mail khách mới về (cron sync xong gọi processSupportAi) → AI đọc thread + TRA ĐƠN THẬT
//     trong FUSION (mã đơn trích từ subject/body) → soạn nháp tiếng Anh.
//  2. intent = "order_status" + tra được đơn + confidence cao → TỰ GỬI luôn (khách được rep
//     trong ~1 phút kể cả nửa đêm giờ US), báo FYI về Telegram.
//  3. Mọi intent khác (refund/khiếu nại/đổi địa chỉ/personalization…) KHÔNG BAO GIỜ tự gửi:
//     đẩy về Telegram kèm nút ✅ Gửi / 🚫 Bỏ — webhook /api/telegram/webhook nhận callback.
//  4. AI bị CẤM hứa refund/giảm giá/ngày giao chính xác (rule trong system prompt); mỗi mail
//     khách chỉ soạn 1 nháp (dedupe theo created_at > last_message_at).
//
// Env: SUPPORT_TG_CHAT_ID (nhóm duyệt; fallback TELEGRAM_DEFAULT_CHAT_ID),
//      OPENROUTER_SUPPORT_MODEL (mặc định openai/gpt-4o-mini — rẻ, đủ tốt cho mail support),
//      TELEGRAM_WEBHOOK_SECRET (bảo vệ webhook), APP_URL (link mở FUSION, mặc định os.fusiondn.com).

import { db } from "@/lib/db";
import * as schema from "@/db/schema";
import { sql, eq, desc } from "drizzle-orm";
import { orChatJSON } from "@/lib/ai/openrouter";
import { sendSupportReply } from "@/lib/support-mail";
import { sendTelegram, sendTelegramButtons, editTelegramMessage } from "@/lib/telegram";

const SUP_CHAT = () => (process.env.SUPPORT_TG_CHAT_ID ?? process.env.TELEGRAM_DEFAULT_CHAT_ID ?? "").trim();
// v733 · user chốt: KHÔNG cho AI tự gửi — mọi mail đều qua người duyệt (nút ✅ trên Telegram).
// Sau này muốn bật lại auto-send cho câu hỏi tracking: đặt env SUPPORT_AI_AUTOSEND=1.
const AUTOSEND = () => (process.env.SUPPORT_AI_AUTOSEND ?? "").trim() === "1";
const MODEL = () => (process.env.OPENROUTER_SUPPORT_MODEL ?? "openai/gpt-4o-mini").trim();
const APP = () => (process.env.APP_URL ?? "https://os.fusiondn.com").replace(/\/$/, "");
const esc = (s: unknown) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

// Mã đơn trong mail khách: "#1234", "order 1983", "4262055180"… — lấy chuỗi số 4-13 ký tự.
// v737 · BỎ luật "loại số dạng năm": số đơn Shopify của store chính là 4 số (#1983, #2001) nên
// luật cũ nuốt mất mã thật (ca Sandra/1983, 07-12). Số là năm thật thì DB không có → tự rơi.
// Ưu tiên: số có dấu # trước, rồi số dài hơn (mã đơn thật thường nằm nhóm này).
function extractRefs(text: string): string[] {
  const found: { v: string; hash: boolean }[] = [];
  const re = /(#?)\b(\d{4,13})\b/g;
  for (let m = re.exec(text); m && found.length < 24; m = re.exec(text)) {
    const v = m[2], hash = m[1] === "#";
    const ex = found.filter((f) => f.v === v)[0];
    if (ex) { if (hash) ex.hash = true; continue; }
    found.push({ v, hash });
  }
  found.sort((a, b) => (Number(b.hash) - Number(a.hash)) || (b.v.length - a.v.length));
  return found.slice(0, 8).map((f) => f.v);
}

type OrderCtx = { lines: string[]; hasTracking: boolean; ref: string | null };

// Tra đơn theo mã → dựng context THẬT cho AI. v735: thêm tên khách, items + personalization,
// địa chỉ giao, tổng tiền, tuổi đơn — đủ để AI tự điền biến của playbook (order_no, first_name,
// items, ship_to, tracking_url…) thay vì để trống {{ }}.
async function orderContext(refs: string[]): Promise<OrderCtx> {
  if (!refs.length) return { lines: [], hasTracking: false, ref: null };
  const inList = sql.join(refs.map((x) => sql`${x}`), sql`, `);
  // v737 · Shopify: external_id là MÃ DÀI, số khách biết (#1983) nằm trong order_label
  // ("TAG-1983-mãdài") → tra thêm order_label theo regex biên số (refs toàn chữ số, an toàn).
  const pat = `(^|[^0-9])(${refs.join("|")})([^0-9]|$)`;
  const rs = await db.execute(sql`
    SELECT o.id, o.external_id, o.order_label, o.status, o.platform, to_char(o.ordered_at, 'YYYY-MM-DD') AS od,
           (now()::date - o.ordered_at::date)::int AS age_days,
           o.buyer_first, o.buyer_last, o.formatted_address, o.total, o.currency, o.shipping_method,
           s.name AS store,
           f.status AS fstatus, f.tracking_number, f.tracking_carrier, f.tracking_url
    FROM orders o
    LEFT JOIN stores s ON s.id = o.store_id
    LEFT JOIN fulfillment_orders f ON f.order_id = o.id
    WHERE o.external_id IN (${inList}) OR coalesce(o.order_label, '') ~ ${pat}
    ORDER BY o.ordered_at DESC LIMIT 8`);
  const rows = rs.rows as { id: string; external_id: string; order_label: string | null; status: string; platform: string; od: string; age_days: number; buyer_first: string | null; buyer_last: string | null; formatted_address: string | null; total: string; currency: string; shipping_method: string | null; store: string | null; fstatus: string | null; tracking_number: string | null; tracking_carrier: string | null; tracking_url: string | null }[];
  const lines: string[] = [];
  let hasTracking = false, ref: string | null = null, firstId: string | null = null;
  for (const r of rows) {
    // Số NGẮN khách biết (từ order_label "TAG-1983-mãdài") — AI phải xưng đơn bằng số này.
    const mShort = /-(\d{1,8})-/.exec(r.order_label ?? "");
    const shown = mShort ? mShort[1] : r.external_id;
    if (!ref) { ref = shown; firstId = r.id; }
    let l = `Order #${shown}${shown !== r.external_id ? ` (internal id ${r.external_id})` : ""} (${r.platform}, store ${r.store ?? "?"}): buyer ${[r.buyer_first, r.buyer_last].filter(Boolean).join(" ") || "?"}, placed ${r.od} (${r.age_days} days ago), total ${r.total} ${r.currency}, status ${r.status}`;
    if (r.fstatus) l += `, production ${r.fstatus}`;
    if (r.shipping_method) l += `, shipping method ${r.shipping_method}`;
    if (r.tracking_number) { l += `, tracking ${r.tracking_carrier ?? ""} ${r.tracking_number}${r.tracking_url ? ` (${r.tracking_url})` : ""}`; hasTracking = true; }
    else l += ", no tracking yet";
    if (r.formatted_address) l += `. Ship to: ${r.formatted_address.replace(/\s+/g, " ").slice(0, 160)}`;
    lines.push(l);
  }
  // Items + personalization của đơn khớp đầu tiên — để AI mô tả đúng sách/biến cá nhân hoá.
  if (firstId) {
    try {
      const its = await db.execute(sql`SELECT product_title, qty, personalization FROM order_items WHERE order_id = ${firstId}::uuid LIMIT 6`);
      for (const it of its.rows as { product_title: string; qty: number; personalization: string | null }[]) {
        lines.push(`  item: ${it.qty}x ${String(it.product_title).slice(0, 90)}${it.personalization ? ` · personalization: ${String(it.personalization).replace(/\s+/g, " ").slice(0, 140)}` : " · personalization: EMPTY"}`);
      }
    } catch { /* bỏ qua */ }
  }
  return { lines, hasTracking, ref };
}

type AiOption = { label: string; body: string; code?: string; note?: string; pre?: boolean };
type AiOut = { intent: string; confidence: number; escalate?: boolean; escalateWhy?: string; options: AiOption[] };

// v735 · PLAYBOOK TALEWIX — nén từ PDF 22 trang user tổng hợp (41 option A-G, 05-12-2026).
// Đây là CHÍNH SÁCH THẬT của store: AI phải chọn option theo bảng, giữ giọng văn mẫu.
const TALEWIX_PLAYBOOK = `
TALEWIX PLAYBOOK — personalized storybooks on Shopify. Pick the matching option code(s) below for each reply (a reply may merge two options, e.g. D8+D7). Voice: warm, plain, take responsibility ("You're right, and we're sorry"), never blame the customer. Sign EVERY email exactly: "Warm regards,\\nThe Talewix Team".
GOLDEN RULES: corrected copies/reprints are always FREE and the customer NEVER returns the old book. Refunds go to the original payment method in 5-10 business days. Never promise a specific ship/delivery date. Never offer money or discounts for reviews. Never reveal the purchaser's identity to a gift recipient (F5).
ESCALATE to shop owner (set "escalate":true + why, still propose options): customer mentions bank/dispute/chargeback/PayPal claim/lawyer/BBB; 3rd+ contact about the same order; a reprint arrived wrong again; promised reprint not shipped after 7 days; no order found or no option fits.
PRE-ACTION options (set "pre":true + note in Vietnamese): support must DO it before sending — refund/cancel on Shopify, fix address, note seller, open carrier claim.
OPTIONS:
A· order status asks. A1 unfulfilled <14 days: busiest season, every page personalized & printed individually so production is slower than expected, order is in the production queue, we'll email tracking as soon as it ships; if needed by a date, we'll prioritize. A2 unfulfilled >14 days or missed occasion (pre: báo seller đưa lên đầu hàng, tag PRIORITY): "You're right, and we're very sorry... we should have told you instead of leaving you without an update", moved to front of queue, "If you'd rather not wait any longer, just reply 'refund' and we'll refund you in full right away." A3 shipped: give tracking link; if tracking stalls for several days or anything looks wrong when it arrives, just reply. A4 customer thinks order failed (note: kiểm tra email trên đơn khác email khách viết): order DID go through, don't place it again; give order no/total/items/ship-to; confirmation went to the checkout email. A5 delivered gift address: records show delivered on date (tracking) to address; if sent as a gift ask the family there — packages often brought in by another household member; "If it truly never arrived, just let us know and we'll send a replacement, free of charge."
B· print errors (always: free corrected copy, hand-checked before printing, keep the old book). B1 error unclear: ask for a quick photo of the page(s) (tag REPRINT-PENDING when photo arrives). B2 error clear & ours (pre: note seller, tag REPRINT-PENDING): admit "That is our printing error", priority reprint free. B3 wrong inside pages/another child's story (pre: note seller + tìm đơn ghép chéo): cover right but inside belongs to a different order — entirely our production error, priority reprint, we'll check every page matches the cover. B4 reprint failed again (ESCALATE, wait customer choice): offer 1) new corrected copy, team verifies spelling page by page, or 2) full refund and keep the books — reply "reprint" or "refund". B5 not an error (dedication prints in standard position etc.): explain {{explanation}}, offer to adjust if they want it changed. B6 customer's own typo (chủ shop quyết giá in lại): book matches checkout data {{entered_value}}; offer {{reprint_offer}} (e.g. corrected copy at 50% off or free — owner decides). B7 missing book from multi-book order (pre: note seller): "{{missing_items}} did not make it into your shipment", sending right away free. B8 reprint shipped: corrected copy shipped + tracking; no need to return the first copy.
C· delivery problems (compare ship-to vs billing first; if missing apartment/unit, ask). C1 delivered but not found (<5 days, correct address): carriers leave packages in odd spots/neighbors/mailroom — check around; "If it still hasn't turned up within 2 days, just reply and we'll reprint and ship a replacement, free of charge." C2 lost in transit (delivered >5 days not found, or tracking frozen >7 days) (pre: note seller, mở claim với hãng): reprinting & shipping new copy priority free; if original turns up, keep it with our compliments; confirm full address incl. apartment number. C3 lost + wants refund (wait customer choice; mở claim): carrier confirmed lost — offer priority reship free OR refund, reply "reship" or "refund". C4 returned to sender (pre: chờ địa chỉ đúng rồi mới tạo nhãn): tracking shows returned to carrier facility; resend free after they confirm full address incl. unit; different address fine; or reply "refund" for full refund.
D· missing/conflicting personalization (usually upsell/Instagram/Facebook/Shop-app orders; nothing printed yet; deadline default 3 days). D1 no personalization info: ask per book: child's name, boy/girl character, optional dedication + from whom (note HOLD). D2 second book missing info (note HOLD cả đơn): first book all set {{known_details}}; same child or another? same dedication/signature or different? D3 conflicting info (note HOLD): quick check before we print — confirm {{option_a}} or {{option_b}}. D4 2nd reminder with default plan (đến hạn: in theo mặc định): if no reply within {{deadline_days}} days we'll {{default_action}} so the order ships without further delay. D5 final notice (đến hạn: hủy + hoàn tiền): on hold, nothing printed; reply with details to proceed; if no reply within {{deadline_days}} days we'll cancel and refund in full — nothing you need to do. D6 edit before print (pre: sửa + note seller): no need to cancel, nothing printed, we've updated {{change_summary}}, everything else unchanged. D7 customer sent all info (pre: note seller, gỡ HOLD): "that's everything we need", list {{final_details}}, going into production, hand-checked before ship. D8 address update (pre: sửa địa chỉ trên Shopify): address updated to {{ship_to}}, nothing more needed.
E· cancel/refund/dispute (support DOES the Shopify action BEFORE sending; NEVER press Refund while a dispute is open). E1 cancel before production (pre: hủy + hoàn tiền + báo seller): cancelled + full refund 5-10 business days; ask reason kindly. E2 cancel after production (chủ shop quyết): custom-made for {{child_name}}, already in production so we can't cancel at this stage; ask what prompted it — if something's wrong (name/design/timing) we'll gladly fix. E3 cancel because couldn't personalize (note HOLD): don't cancel — order on hold, nothing printed; just reply with name + boy/girl + optional dedication; or reply "cancel" for immediate full refund. E4 refunded in full (pre: refund trên Shopify trước): "You're right, and we're very sorry. {{reason_line}}" + refund issued 5-10 days, keep everything. E5 dispute opened/threatened (ESCALATE chủ shop, nộp evidence trước hạn): resolve directly — photo of problem → free priority reprint; or hasn't arrived/prefers money back → sort it out right away. E6 remove one item (pre: hoàn tiền item đó): cancelled {{removed_item}}, refunded {{refund_amount}}; {{kept_item}} ships as ordered. E7 charged more than expected (kiểm tra số thực thu): we charged {{order_total}} USD; statement shows bank conversion to {{currency}} + their foreign-transaction fee — that difference goes to the bank, not us; happy to send a USD receipt.
F· pre-sale & misc (no order attached — do NOT auto-link latest order of that email). F1 broken order form (báo chủ shop sửa trang): "You're right: {{problem}}. We're correcting it." + workaround {{workaround}} then reply with order number. F2 character codes question: B1/B2/G1/G2 are skin tone & hair combos for boy/girl characters; chart attached; send a photo and we'll recommend the closest match. F3 custom request beyond scope (chủ shop + seller duyệt trước): "Yes, we can: {{can_do}}. Not possible at this time: {{cannot_do}}"; we'll send a page preview before printing. F4 ship to a different address: yes — at checkout the shipping address can differ from billing. F5 gift recipient asks who sent it: for privacy we can't share the purchaser's details, but we've reached out to let them know you'd love to say thank you. F6 one book for two kids: books are designed around one main character; suggest two different books on the theme {{book_links}}; sibling can be named in each dedication.
G· Judge.me reviews (never money/discount for reviews; stop after 2 asks; only ask to update review AFTER reprint shows Delivered). G1 after reprint delivered: could you check everything is right; if the new book is what you hoped for, would you consider updating your review — means a great deal to our small team. G2 thanks + ask to update remaining review. G3 public review replies (đăng trên Judge.me, không gửi email).
Boxbe auto-mails ("Click here to deliver your message"): not a customer — support just confirms once on boxbe.com.
DATA CHECKS before proposing: junk in name field like "(Boy)" or whole sentences → flag real name needed; dedication text sitting in name field → note to split; name says Boy but G-code girl character chosen (or reverse) → D3; empty personalization or _essential_upsell → D1/D2; ship-to differs from billing or missing unit number → flag before ship; writer's email differs from order email → note "gửi cả hai" for support.`;

// v734 · trả 2-3 PHƯƠNG ÁN thay vì 1 nháp — support chọn hướng rồi bấm gửi, khỏi gõ tay.
// v735 · có playbook của store thì AI PHẢI chọn option theo playbook (mã A1..G3 + việc nội bộ).
const SYSTEM = `You are a customer support agent for a small print-on-demand gift store (personalized storybooks, puzzles, apparel, pillows). Propose reply OPTIONS (email bodies in English) to the customer's latest message.
GATE FIRST (v739): if the latest email is NOT from a real customer — automated platform/finance notifications (deposits, payouts, receipts, invoices, DMARC/security reports), marketing newsletters, SEO/collab/outreach pitches, system alerts — return exactly {"intent":"not_customer","confidence":0.9,"escalate":false,"escalateWhy":"","options":[]} and nothing else. A real customer writes about an order, a book, a gift, a problem or a pre-sale question.
STRICT RULES for every option:
- Warm, concise, human. 60-140 words. No subject line. NEVER leave template variables like {{name}} unfilled — fill from ORDER DATA; if a value is unknown, write the sentence without it (if you don't know the name, start with "Hi,"). The email body must contain NO Vietnamese — English only.
- Use ONLY the ORDER DATA provided. Never invent tracking numbers, dates or order details.
- If tracking exists: give the tracking number + carrier + link, explain it may take 24-48h to update.
- If no tracking yet: explain the order is in production (personalized items take a few days) WITHOUT promising an exact ship date.
- NEVER promise discounts or exact delivery dates. Follow the store PLAYBOOK below when present — it overrides these generic rules (e.g. free reprints policy).
OPTIONS: give 2 options (3 only when a real third course of action exists). Each option must be a MEANINGFULLY DIFFERENT course of action — not rewordings. Fields per option:
- "label": tóm tắt hướng xử lý BẰNG TIẾNG VIỆT, tối đa 8 từ (người duyệt đọc nhãn này).
- "code": playbook option code like "A1" (omit if no playbook/none fits).
- "note": việc NỘI BỘ bằng tiếng Việt (tag/note seller/thao tác Shopify) theo playbook; omit nếu không có.
- "pre": true nếu support PHẢI LÀM việc nội bộ đó TRƯỚC khi bấm gửi (hoàn tiền, hủy, sửa địa chỉ…).
Return STRICT JSON: {"intent":"order_status|refund|complaint|address_change|product_question|other","confidence":0..1,"escalate":false,"escalateWhy":"","options":[{"label":"...","code":"...","note":"...","pre":false,"body":"..."}]}.
Set "escalate":true + short Vietnamese "escalateWhy" when the playbook's escalation rules apply (dispute/bank/lawyer, 3rd contact, reprint failed again, no order found...).
intent=order_status ONLY when the customer is asking where their order is / shipping status.`;

async function aiDraft(threadSubject: string, store: string, msgs: { dir: string; text: string }[], ctx: OrderCtx, playbook?: string): Promise<AiOut | null> {
  const convo = msgs.map((m) => `${m.dir === "in" ? "CUSTOMER" : "SUPPORT"}: ${m.text.slice(0, 900)}`).join("\n---\n");
  const user = `STORE: ${store}\nSUBJECT: ${threadSubject}\nORDER DATA:\n${ctx.lines.length ? ctx.lines.join("\n") : "(no order found for the numbers in this email)"}\n\nCONVERSATION (oldest first):\n${convo}`;
  try {
    const out = await orChatJSON<AiOut>(SYSTEM + (playbook ?? ""), user, { model: MODEL(), maxTokens: 1500, temperature: 0.4, timeoutMs: 20000 });
    const opts = (Array.isArray(out?.options) ? out.options : [])
      .filter((o) => o && typeof o.body === "string" && o.body.trim())
      .slice(0, 3)
      .map((o) => ({
        label: String(o.label ?? "Phương án").trim().slice(0, 60), body: o.body.trim(),
        code: o.code ? String(o.code).trim().slice(0, 6) : undefined,
        note: o.note ? String(o.note).trim().slice(0, 200) : undefined,
        pre: !!o.pre,
      }));
    // v739 · AI gác cổng: mail không phải khách → trả intent not_customer với options rỗng
    // (caller sẽ ghi marker bỏ qua, KHÔNG bắn Telegram). Chỉ coi là lỗi khi khách thật mà
    // không ra được phương án nào.
    if (String(out.intent) === "not_customer") return { intent: "not_customer", confidence: Number(out.confidence ?? 0.9), options: [] };
    if (!opts.length) return null;
    return { intent: String(out.intent ?? "other"), confidence: Number(out.confidence ?? 0), escalate: !!out.escalate, escalateWhy: String(out.escalateWhy ?? "").slice(0, 150), options: opts };
  } catch { return null; }
}

// v735 · CHỐT CHẶN BẰNG CODE (quy tắc chặn gửi trong playbook — sự cố 21/11 thư lọt nguyên dòng
// tiếng Việt tới khách): thân thư còn {{biến}} chưa điền hoặc còn ký tự tiếng Việt → KHÔNG cho gửi.
const VI_RX = /[ăâđơưàảãạáằắẳẵặầấẩẫậèéẻẽẹềếểễệìíỉĩịòóỏõọồốổỗộờớởỡợùúủũụừứửữựỳýỷỹỵĐ]/;
export function bodyBlockReason(body: string): string | null {
  if (/\{\{|\}\}|\[\[/.test(body)) return "còn biến {{ }} chưa điền";
  if (VI_RX.test(body)) return "còn chữ tiếng Việt trong thư";
  return null;
}

// v735 · P.S. chống rơi spam cho các domain mail hay chặn (quy tắc playbook) — thêm bằng code
// lúc gửi, không nhờ AI nhớ.
const SPAM_PRONE = /@(yahoo|aol|att|sbcglobal|hotmail|comcast)\./i;
function withSpamPS(body: string, toEmail: string): string {
  if (!SPAM_PRONE.test(toEmail) || /spam folder/i.test(body)) return body;
  return body + "\n\nP.S. Our emails sometimes land in the spam folder. Please mark support@talewix.com as safe so you don't miss our updates.";
}

// Duyệt 1 nháp: action = send|skip; pick = PHƯƠNG ÁN được chọn (v734, mặc định 0).
// via = "tele" | "fusion". Trả text kết quả (hiện popup trên Telegram).
export async function decideDraft(draftId: string, action: "send" | "skip", via: string, pick = 0): Promise<string> {
  const [d] = await db.select().from(schema.supportAiDrafts).where(eq(schema.supportAiDrafts.id, draftId)).limit(1);
  if (!d) return "Không tìm thấy nháp";
  if (d.status !== "pending") return `Nháp đã xử lý rồi (${d.status})`;
  if (action === "skip") {
    await db.update(schema.supportAiDrafts).set({ status: "dismissed", decidedVia: via, decidedAt: new Date() }).where(eq(schema.supportAiDrafts.id, draftId));
    if (d.tgChatId && d.tgMsgId) await editTelegramMessage(d.tgChatId, d.tgMsgId, `🚫 <b>Đã bỏ nháp</b> — trả lời tay trong FUSION nhé.\n${esc(d.draft.slice(0, 300))}…`);
    return "Đã bỏ nháp";
  }
  // v741 · chống gửi TRÙNG: nếu thread đã có thư trả lời SAU khi nháp này được soạn (support đã rep
  // tay trong FUSION, hoặc lần bấm nút cũ bị Telegram giao lại muộn) → huỷ nháp, không gửi nữa.
  const [tchk] = await db.select({ dir: schema.supportEmailThreads.lastDirection, at: schema.supportEmailThreads.lastMessageAt })
    .from(schema.supportEmailThreads).where(eq(schema.supportEmailThreads.id, d.threadId)).limit(1);
  if (tchk && tchk.dir === "out" && new Date(tchk.at).getTime() > new Date(d.createdAt).getTime()) {
    await db.update(schema.supportAiDrafts).set({ status: "dismissed", decidedVia: via, decidedAt: new Date() }).where(eq(schema.supportAiDrafts.id, draftId));
    if (d.tgChatId && d.tgMsgId) await editTelegramMessage(d.tgChatId, d.tgMsgId, "↩️ <b>Thread này đã được trả lời rồi</b> — nháp đã huỷ để khách không nhận 2 thư.");
    return "Thread đã được trả lời rồi — không gửi thêm";
  }
  const vars = (d.variants ?? null) as AiOption[] | null;
  const chosen = vars && vars[pick] && vars[pick].body ? vars[pick] : { label: "", body: d.draft };
  // v735 · chốt chặn playbook: thư còn {{ }} hoặc tiếng Việt → bắt sửa trong FUSION, không gửi.
  const block = bodyBlockReason(chosen.body);
  if (block) return `⛔ Không gửi được: ${block}. Sửa trong FUSION rồi gửi tay.`;
  const [th] = await db.select({ email: schema.supportEmailThreads.customerEmail }).from(schema.supportEmailThreads).where(eq(schema.supportEmailThreads.id, d.threadId)).limit(1);
  const r = await sendSupportReply({ threadId: d.threadId, body: withSpamPS(chosen.body, th?.email ?? ""), userId: null });
  if (!r.ok) return `Gửi lỗi: ${String(r.error ?? "?").slice(0, 120)}`;
  await db.update(schema.supportAiDrafts).set({ status: "sent", draft: chosen.body, decidedVia: via, decidedAt: new Date() }).where(eq(schema.supportAiDrafts.id, draftId));
  if (d.tgChatId && d.tgMsgId) await editTelegramMessage(d.tgChatId, d.tgMsgId, `✅ <b>Đã gửi cho khách</b>${chosen.label ? ` · ${esc(chosen.label)}` : ""}\n${esc(chosen.body.slice(0, 400))}`);
  return "Đã gửi cho khách ✅";
}

// Entry chạy sau syncSupportMail trong cron: xử lý tối đa `max` thread có mail khách mới chưa có nháp.
export async function processSupportAi(opts: { budgetMs?: number; max?: number } = {}): Promise<Record<string, unknown>> {
  const stop = Date.now() + Math.min(opts.budgetMs ?? 25000, 25000);
  const max = Math.min(opts.max ?? 2, 4);
  if (!(process.env.OPENROUTER_API_KEY ?? "").trim()) return { ok: false, error: "no OPENROUTER_API_KEY" };

  // Thread khách thật, đang chờ rep, mail cuối ≤3 ngày, CHƯA có nháp cho mail cuối đó.
  // v732 · lọc thêm mail HỆ THỐNG lọt tab Customers (không có header promo nên v619 không gắn):
  // sender kiểu no-reply/notification/@shopify/@etsy… và subject kiểu mã OTP/payout — AI bỏ qua,
  // người xử lý tay (reply vào mấy địa chỉ này cũng không tới khách).
  const cand = await db.execute(sql`
    SELECT t.id FROM support_email_threads t
    WHERE t.last_direction = 'in' AND t.status = 'open' AND t.kind = 'customer'
      AND t.last_message_at > now() - interval '3 days'
      AND t.customer_email !~* '(no-?reply|do-?not-?reply|notification|notify|mailer|daemon|billing@|invoice@|@(e\.)?shopify|@stripe|@paypal|@etsy\.|@tiktok|@printway|@merchize|@printify|@namecheap|@privateemail|@google|@facebook|@meta\.|@judge\.me|@yotpo|@loox|@stamped|@trustpilot|@klaviyo|@omnisend|@mailchimp|@dmarc|@airwallex|@payoneer|@wise\.|@revolut|@pingpong)'
      AND t.subject !~* '(is your code|verification code|verify your|one.?time (pass)?code|payout|password reset|reset your password|invoice from|left a (\d+ star )?review|new review|review for|report domain|deposit of|payment received|receipt for|statement is|renewal|subscription)'
      AND NOT EXISTS (SELECT 1 FROM support_ai_drafts d WHERE d.thread_id = t.id AND d.created_at > t.last_message_at)
    ORDER BY t.last_message_at ASC LIMIT ${max}`);
  const ids = (cand.rows as { id: string }[]).map((r) => r.id);
  let drafted = 0, autoSent = 0, notCustomer = 0;
  const errors: string[] = [];

  for (const tid of ids) {
    if (Date.now() > stop) break;
    try {
      const [t] = await db.select().from(schema.supportEmailThreads).where(eq(schema.supportEmailThreads.id, tid)).limit(1);
      if (!t) continue;
      // Nhãn store: label hộp thư (brand). v731: chat duyệt = tg_chat_id RIÊNG của hộp thư
      // (giao store cho bạn support nào thì group bạn đó nhận) → trống thì về group chung env.
      let store = "our store", chat = SUP_CHAT();
      if (t.accountId) {
        const [acc] = await db.select({ label: schema.supportEmailAccounts.label, tg: schema.supportEmailAccounts.tgChatId })
          .from(schema.supportEmailAccounts).where(eq(schema.supportEmailAccounts.id, t.accountId)).limit(1);
        if (acc?.label) store = acc.label;
        if (acc?.tg && String(acc.tg).trim()) chat = String(acc.tg).trim();
      }
      const msgs = await db.select({ dir: schema.supportEmailMessages.direction, text: schema.supportEmailMessages.bodyText, subj: schema.supportEmailMessages.subject })
        .from(schema.supportEmailMessages)
        .where(sql`${schema.supportEmailMessages.threadId} = ${tid} AND ${schema.supportEmailMessages.folder} IN ('inbox','sent')`)
        .orderBy(desc(schema.supportEmailMessages.messageAt)).limit(6);
      const convo = msgs.reverse().map((m) => ({ dir: m.dir, text: String(m.text ?? "") }));
      if (!convo.length) continue;

      const refs = extractRefs(`${t.subject} ${convo.map((m) => m.text).join(" ")}`.slice(0, 4000));
      const ctx = await orderContext(refs);
      // v735 · playbook theo store: hộp thư Talewix dùng bộ 41 option user tổng hợp (PDF 05-12).
      const playbook = /talewix/i.test(store) ? TALEWIX_PLAYBOOK : "";
      const out = await aiDraft(t.subject, store, convo, ctx, playbook);
      if (!out) { errors.push(`${tid.slice(0, 8)}: AI draft failed`); continue; }
      // v739 · AI xác định KHÔNG phải mail khách (thông báo nền tảng/tài chính, quảng cáo,
      // chào mời SEO…) → ghi marker dismissed để khỏi quét lại, không làm phiền Telegram.
      if (out.intent === "not_customer" || !out.options.length) {
        await db.insert(schema.supportAiDrafts).values({
          threadId: tid, intent: "not_customer", confidence: String(Math.round((out.confidence || 0.9) * 100) / 100),
          draft: "(AI: mail hệ thống/không phải khách — tự bỏ qua, không gửi duyệt Telegram)",
          status: "dismissed", decidedVia: "auto", decidedAt: new Date(),
        });
        notCustomer++;
        continue;
      }

      const auto = AUTOSEND() && out.intent === "order_status" && out.confidence >= 0.8 && ctx.lines.length > 0;
      const [row] = await db.insert(schema.supportAiDrafts).values({
        threadId: tid, intent: out.intent, confidence: String(Math.round(out.confidence * 100) / 100),
        draft: out.options[0].body, variants: out.options, orderRef: ctx.ref, status: auto ? "auto_sent" : "pending",
        decidedVia: auto ? "auto" : null, decidedAt: auto ? new Date() : null,
      }).returning();
      drafted++;

      const head = `<b>${esc(store)}</b> · ${esc(t.customerName || t.customerEmail)}\n<b>${esc(t.subject || "(no subject)")}</b>\n`;
      const ask = `💬 Khách: ${esc(convo[convo.length - 1].text.replace(/\s+/g, " ").slice(0, 220))}\n`;
      if (auto) {
        const r = await sendSupportReply({ threadId: tid, body: out.options[0].body, userId: null });
        if (r.ok) {
          autoSent++;
          if (chat) await sendTelegram(chat, `🤖 <b>AI đã tự trả lời</b> (hỏi trạng thái đơn${ctx.ref ? ` #${esc(ctx.ref)}` : ""})\n${head}${ask}↩️ ${esc(out.options[0].body.slice(0, 350))}`);
        } else {
          await db.update(schema.supportAiDrafts).set({ status: "pending", decidedVia: null, decidedAt: null }).where(eq(schema.supportAiDrafts.id, row.id));
          errors.push(`${tid.slice(0, 8)}: auto-send failed → pending`);
        }
      } else {
        if (chat) {
          // v734 · liệt kê các PHƯƠNG ÁN (nhãn tiếng Việt + nội dung EN rút gọn) + nút ✅ Gửi 1/2/3.
          // v735 · kèm mã option playbook + VIỆC NỘI BỘ; option "làm trước" cảnh báo ⚠; option còn
          // {{ }}/tiếng Việt thì KHÔNG có nút gửi; ca escalate gắn cờ đỏ chuyển chủ shop.
          const per = Math.max(240, Math.floor(2500 / out.options.length));
          const optLines = out.options.map((o, i) => {
            const blocked = bodyBlockReason(o.body);
            return `\n${i + 1}️⃣ <b>${o.code ? esc(o.code) + " · " : ""}${esc(o.label)}</b>${o.pre ? " ⚠ LÀM TRƯỚC KHI GỬI" : ""}` +
              (o.note ? `\n🔧 ${esc(o.note)}` : "") +
              (blocked ? `\n⛔ ${esc(blocked)} — sửa trong FUSION` : "") +
              `\n${esc(o.body.length > per ? o.body.slice(0, per) + "…" : o.body)}`;
          }).join("\n");
          const flag = out.escalate ? `\n🔴 <b>CHUYỂN CHỦ SHOP</b>${out.escalateWhy ? `: ${esc(out.escalateWhy)}` : ""}\n` : "";
          const sendRow = out.options
            .map((o, i) => ({ o, i }))
            .filter((x) => !bodyBlockReason(x.o.body))
            .map((x) => ({ text: `✅ Gửi ${x.i + 1}${x.o.pre ? " ⚠" : ""}`, data: `sai:send:${row.id}:${x.i}` }));
          const rows2: { text: string; data?: string; url?: string }[][] = [];
          if (sendRow.length) rows2.push(sendRow);
          rows2.push([{ text: "🚫 Bỏ", data: `sai:skip:${row.id}` }, { text: "✏️ Mở trong FUSION", url: `${APP()}/support-email` }]);
          const tg = await sendTelegramButtons(chat,
            `✉️ <b>Mail khách cần duyệt</b> · intent: <b>${esc(out.intent)}</b>${flag}\n${head}${ask}${optLines}`,
            rows2);
          if (tg.ok) await db.update(schema.supportAiDrafts).set({ tgChatId: chat, tgMsgId: tg.msgId ?? null }).where(eq(schema.supportAiDrafts.id, row.id));
        }
      }
    } catch (e) { errors.push(`${tid.slice(0, 8)}: ${String((e as Error)?.message ?? e).slice(0, 100)}`); }
  }
  return { ok: true, candidates: ids.length, drafted, autoSent, notCustomer, errors };
}
