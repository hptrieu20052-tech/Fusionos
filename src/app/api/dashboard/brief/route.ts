import { NextRequest, NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { levelOf } from "@/lib/rbac";
import { upcomingGiftEvents } from "@/lib/gift-events";
import { readDailyBrief, generateDailyBrief } from "@/lib/daily-brief";

export const dynamic = "force-dynamic";
export const maxDuration = 60; // POST regenerate gọi AI (≤50s timeout bên trong)

/**
 * v696 · Daily Seller Brief.
 * GET  — MỌI role đăng nhập đều xem được (bản tin chung cho seller): events tính live từ lịch
 *        trong code + brief AI đọc từ R2 (cron sinh 1 lần/ngày). brief=null → UI báo "đang sinh".
 * POST — admin bấm "Refresh brief" sinh lại ngay (lần đầu deploy chưa tới cron, hoặc muốn tin mới).
 */
export async function GET() {
  const session = await getSession();
  if (!session) return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });
  const events = upcomingGiftEvents();
  const brief = await readDailyBrief().catch(() => null);
  return NextResponse.json({ ok: true, events, brief });
}

export async function POST(req: NextRequest) {
  const session = await getSession();
  if (!session) return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });
  if ((await levelOf(session, "settings")) < 2) return NextResponse.json({ ok: false, error: "forbidden" }, { status: 403 });
  void req;
  try {
    const brief = await generateDailyBrief();
    return NextResponse.json({ ok: true, brief, events: upcomingGiftEvents() });
  } catch (e) {
    return NextResponse.json({ ok: false, error: String((e as Error)?.message ?? e).slice(0, 300) }, { status: 500 });
  }
}
