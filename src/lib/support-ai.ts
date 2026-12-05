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
const MODEL = () => (process.env.OPENROUTER_SUPPORT_MODEL ?? "openai/gpt-4o-mini").trim();
const APP = () => (process.env.APP_URL ?? "https://os.fusiondn.com").replace(/\/$/, "");
const esc = (s: unknown) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

// Mã đơn trong mail khách: "#1234", "order 4262055180", "1234-5678"… — lấy chuỗi số 4-13 ký tự.
function extractRefs(text: string): string[] {
  const out: string[] = [];
  const re = /#?\b(\d{4,13})\b/g;
  for (let m = re.exec(text); m && out.length < 6; m = re.exec(text)) {
    const v = m[1];
    if (out.indexOf(v) < 0 && !/^(19|20)\d{2}$/.test(v)) out.push(v); // bỏ số trông như năm
  }
  return out;
}

type OrderCtx = { lines: string[]; hasTracking: boolean; ref: string | null };

// Tra đơn theo mã → dựng context THẬT cho AI (store, trạng thái, ngày đặt, tracking nếu có).
async function orderContext(refs: string[]): Promise<OrderCtx> {
  if (!refs.length) return { lines: [], hasTracking: false, ref: null };
  const inList = sql.join(refs.map((x) => sql`${x}`), sql`, `);
  const rs = await db.execute(sql`
    SELECT o.external_id, o.status, o.platform, to_char(o.ordered_at, 'YYYY-MM-DD') AS od,
           o.shipping_method, s.name AS store,
           f.status AS fstatus, f.tracking_number, f.tracking_carrier, f.tracking_url
    FROM orders o
    LEFT JOIN stores s ON s.id = o.store_id
    LEFT JOIN fulfillment_orders f ON f.order_id = o.id
    WHERE o.external_id IN (${inList})
    ORDER BY o.ordered_at DESC LIMIT 8`);
  const rows = rs.rows as { external_id: string; status: string; platform: string; od: string; shipping_method: string | null; store: string | null; fstatus: string | null; tracking_number: string | null; tracking_carrier: string | null; tracking_url: string | null }[];
  const lines: string[] = [];
  let hasTracking = false, ref: string | null = null;
  for (const r of rows) {
    if (!ref) ref = r.external_id;
    let l = `Order #${r.external_id} (${r.platform}, store ${r.store ?? "?"}): placed ${r.od}, status ${r.status}`;
    if (r.fstatus) l += `, production ${r.fstatus}`;
    if (r.shipping_method) l += `, shipping method ${r.shipping_method}`;
    if (r.tracking_number) { l += `, tracking ${r.tracking_carrier ?? ""} ${r.tracking_number}${r.tracking_url ? ` (${r.tracking_url})` : ""}`; hasTracking = true; }
    else l += ", no tracking yet";
    lines.push(l);
  }
  return { lines, hasTracking, ref };
}

type AiOut = { intent: string; confidence: number; draft: string };

const SYSTEM = `You are a customer support agent for a small print-on-demand gift store (personalized storybooks, puzzles, apparel, pillows). Write a reply EMAIL BODY in English to the customer's latest message.
STRICT RULES:
- Warm, concise, human. 60-140 words. No subject line, no placeholders like [Name] — if you don't know the name, just start with "Hi,".
- Use ONLY the ORDER DATA provided. Never invent tracking numbers, dates or order details.
- If tracking exists: give the tracking number + carrier + link, explain it may take 24-48h to update.
- If no tracking yet: explain the order is in production (personalized items take a few days) WITHOUT promising an exact ship date.
- NEVER promise refunds, replacements, discounts or exact delivery dates. For refund/complaint cases, empathize and say the team is checking and will follow up shortly.
- Sign off as "Customer Support" + the store name if known.
Return STRICT JSON: {"intent":"order_status|refund|complaint|address_change|product_question|other","confidence":0..1,"draft":"email body"}.
intent=order_status ONLY when the customer is asking where their order is / shipping status. confidence reflects how sure you are about BOTH the intent and that the draft fully answers using real data.`;

async function aiDraft(threadSubject: string, store: string, msgs: { dir: string; text: string }[], ctx: OrderCtx): Promise<AiOut | null> {
  const convo = msgs.map((m) => `${m.dir === "in" ? "CUSTOMER" : "SUPPORT"}: ${m.text.slice(0, 900)}`).join("\n---\n");
  const user = `STORE: ${store}\nSUBJECT: ${threadSubject}\nORDER DATA:\n${ctx.lines.length ? ctx.lines.join("\n") : "(no order found for the numbers in this email)"}\n\nCONVERSATION (oldest first):\n${convo}`;
  try {
    const out = await orChatJSON<AiOut>(SYSTEM, user, { model: MODEL(), maxTokens: 700, temperature: 0.4, timeoutMs: 15000 });
    if (!out || typeof out.draft !== "string" || !out.draft.trim()) return null;
    return { intent: String(out.intent ?? "other"), confidence: Number(out.confidence ?? 0), draft: out.draft.trim() };
  } catch { return null; }
}

// Duyệt 1 nháp: action = send|skip. via = "tele" | "fusion". Trả text kết quả (hiện trên Telegram).
export async function decideDraft(draftId: string, action: "send" | "skip", via: string): Promise<string> {
  const [d] = await db.select().from(schema.supportAiDrafts).where(eq(schema.supportAiDrafts.id, draftId)).limit(1);
  if (!d) return "Không tìm thấy nháp";
  if (d.status !== "pending") return `Nháp đã xử lý rồi (${d.status})`;
  if (action === "skip") {
    await db.update(schema.supportAiDrafts).set({ status: "dismissed", decidedVia: via, decidedAt: new Date() }).where(eq(schema.supportAiDrafts.id, draftId));
    if (d.tgChatId && d.tgMsgId) await editTelegramMessage(d.tgChatId, d.tgMsgId, `🚫 <b>Đã bỏ nháp</b> — trả lời tay trong FUSION nhé.\n${esc(d.draft.slice(0, 300))}…`);
    return "Đã bỏ nháp";
  }
  const r = await sendSupportReply({ threadId: d.threadId, body: d.draft, userId: null });
  if (!r.ok) return `Gửi lỗi: ${String(r.error ?? "?").slice(0, 120)}`;
  await db.update(schema.supportAiDrafts).set({ status: "sent", decidedVia: via, decidedAt: new Date() }).where(eq(schema.supportAiDrafts.id, draftId));
  if (d.tgChatId && d.tgMsgId) await editTelegramMessage(d.tgChatId, d.tgMsgId, `✅ <b>Đã gửi cho khách</b>\n${esc(d.draft.slice(0, 400))}`);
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
      AND t.customer_email !~* '(no-?reply|do-?not-?reply|notification|notify|mailer|daemon|@(e\.)?shopify|@stripe|@paypal|@etsy\.|@tiktok|@printway|@merchize|@printify|@namecheap|@privateemail|@google|@facebook|@meta\.)'
      AND t.subject !~* '(is your code|verification code|verify your|one.?time (pass)?code|payout|password reset|reset your password|invoice from)'
      AND NOT EXISTS (SELECT 1 FROM support_ai_drafts d WHERE d.thread_id = t.id AND d.created_at > t.last_message_at)
    ORDER BY t.last_message_at ASC LIMIT ${max}`);
  const ids = (cand.rows as { id: string }[]).map((r) => r.id);
  let drafted = 0, autoSent = 0;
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
      const out = await aiDraft(t.subject, store, convo, ctx);
      if (!out) { errors.push(`${tid.slice(0, 8)}: AI draft failed`); continue; }

      const auto = out.intent === "order_status" && out.confidence >= 0.8 && ctx.lines.length > 0;
      const [row] = await db.insert(schema.supportAiDrafts).values({
        threadId: tid, intent: out.intent, confidence: String(Math.round(out.confidence * 100) / 100),
        draft: out.draft, orderRef: ctx.ref, status: auto ? "auto_sent" : "pending",
        decidedVia: auto ? "auto" : null, decidedAt: auto ? new Date() : null,
      }).returning();
      drafted++;

      const head = `<b>${esc(store)}</b> · ${esc(t.customerName || t.customerEmail)}\n<b>${esc(t.subject || "(no subject)")}</b>\n`;
      const ask = `💬 Khách: ${esc(convo[convo.length - 1].text.replace(/\s+/g, " ").slice(0, 220))}\n`;
      if (auto) {
        const r = await sendSupportReply({ threadId: tid, body: out.draft, userId: null });
        if (r.ok) {
          autoSent++;
          if (chat) await sendTelegram(chat, `🤖 <b>AI đã tự trả lời</b> (hỏi trạng thái đơn${ctx.ref ? ` #${esc(ctx.ref)}` : ""})\n${head}${ask}↩️ ${esc(out.draft.slice(0, 350))}`);
        } else {
          await db.update(schema.supportAiDrafts).set({ status: "pending", decidedVia: null, decidedAt: null }).where(eq(schema.supportAiDrafts.id, row.id));
          errors.push(`${tid.slice(0, 8)}: auto-send failed → pending`);
        }
      } else {
        if (chat) {
          const tg = await sendTelegramButtons(chat,
            `✉️ <b>Mail khách cần duyệt</b> · intent: <b>${esc(out.intent)}</b>\n${head}${ask}\n📝 <b>Nháp AI:</b>\n${esc(out.draft.slice(0, 900))}`,
            [[{ text: "✅ Gửi cho khách", data: `sai:send:${row.id}` }, { text: "🚫 Bỏ nháp", data: `sai:skip:${row.id}` }],
             [{ text: "✏️ Mở trong FUSION", url: `${APP()}/support-email` }]]);
          if (tg.ok) await db.update(schema.supportAiDrafts).set({ tgChatId: chat, tgMsgId: tg.msgId ?? null }).where(eq(schema.supportAiDrafts.id, row.id));
        }
      }
    } catch (e) { errors.push(`${tid.slice(0, 8)}: ${String((e as Error)?.message ?? e).slice(0, 100)}`); }
  }
  return { ok: true, candidates: ids.length, drafted, autoSent, errors };
}
