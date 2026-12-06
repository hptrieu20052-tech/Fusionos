import { NextRequest, NextResponse } from "next/server";
import { answerTelegramCallback } from "@/lib/telegram";
import { decideDraft } from "@/lib/support-ai";
import { db } from "@/lib/db";
import * as schema from "@/db/schema";
import { eq } from "drizzle-orm";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

/**
 * v730 · Webhook Telegram — nhận callback khi bấm nút ✅ Gửi / 🚫 Bỏ trên tin "Mail khách cần duyệt".
 * Bảo vệ 2 lớp: (1) header X-Telegram-Bot-Api-Secret-Token phải khớp env TELEGRAM_WEBHOOK_SECRET
 * (Telegram gửi kèm vì mình khai secret_token lúc setWebhook — người ngoài không giả được);
 * (2) callback chỉ được chấp nhận từ ĐÚNG chat đã nhận tin duyệt (tg_chat_id lưu trong nháp).
 * Mọi update khác (tin nhắn thường…) trả 200 bỏ qua để Telegram không retry.
 *
 * Cài 1 lần (admin, thay <TOKEN> và <SECRET> của mình — mở trong trình duyệt):
 *   https://api.telegram.org/bot<TOKEN>/setWebhook?url=https://os.fusiondn.com/api/telegram/webhook&secret_token=<SECRET>
 */
export async function POST(req: NextRequest) {
  const secret = (process.env.TELEGRAM_WEBHOOK_SECRET ?? "").trim();
  if (!secret || req.headers.get("x-telegram-bot-api-secret-token") !== secret) {
    return NextResponse.json({ ok: false }, { status: 401 });
  }
  const upd = (await req.json().catch(() => null)) as {
    callback_query?: { id: string; data?: string; message?: { chat?: { id?: number | string } } };
  } | null;
  const cq = upd?.callback_query;
  if (!cq?.data || !cq.data.startsWith("sai:")) return NextResponse.json({ ok: true });

  // v734 · data: "sai:send:<id>:<phương án 0-2>" hoặc "sai:skip:<id>" (nháp cũ không có số = phương án 0).
  const parts = cq.data.split(":");
  const action = parts[1], draftId = parts[2];
  const pick = Math.max(0, Math.min(2, Number(parts[3] ?? 0) || 0));
  if ((action !== "send" && action !== "skip") || !draftId) {
    await answerTelegramCallback(cq.id, "Nút không hợp lệ");
    return NextResponse.json({ ok: true });
  }
  // Lớp 2: chat bấm nút phải là chat đã nhận tin duyệt.
  const [d] = await db.select({ chat: schema.supportAiDrafts.tgChatId }).from(schema.supportAiDrafts)
    .where(eq(schema.supportAiDrafts.id, draftId)).limit(1);
  const fromChat = String(cq.message?.chat?.id ?? "");
  if (!d || !d.chat || d.chat !== fromChat) {
    await answerTelegramCallback(cq.id, "Không có quyền duyệt nháp này");
    return NextResponse.json({ ok: true });
  }
  const result = await decideDraft(draftId, action as "send" | "skip", "tele", pick);
  await answerTelegramCallback(cq.id, result);
  return NextResponse.json({ ok: true });
}
