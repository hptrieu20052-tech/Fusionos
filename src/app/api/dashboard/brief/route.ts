import { NextRequest, NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { levelOf } from "@/lib/rbac";
import { upcomingGiftEvents } from "@/lib/gift-events";
import { readDailyBrief, generateDailyBrief, fetchGoogleTrends, type DailyBrief } from "@/lib/daily-brief";

// v716 · Ghép ẢNH cho trend card từ Google Trends RSS khi trùng tên/keyword (ảnh là phụ — lỗi thì thôi).
async function attachTrendImages(brief: DailyBrief | null): Promise<DailyBrief | null> {
  if (!brief || !brief.trends.length) return brief;
  try {
    const rss = await fetchGoogleTrends();
    const N = (s: string) => s.toLowerCase().trim();
    for (const t of brief.trends) {
      if (t.img) continue;
      const hit = rss.find((r) => N(t.title).indexOf(N(r.q)) >= 0 || N(r.q).indexOf(N(t.title)) >= 0 || (t.keywords ?? []).some((k) => N(k) === N(r.q)));
      if (hit && hit.img) t.img = hit.img;
    }
  } catch { /* ảnh là phụ */ }
  return brief;
}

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
  const brief = await attachTrendImages(await readDailyBrief().catch(() => null));
  return NextResponse.json({ ok: true, events, brief });
}

export async function POST(req: NextRequest) {
  const session = await getSession();
  if (!session) return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });
  if ((await levelOf(session, "settings")) < 2) return NextResponse.json({ ok: false, error: "forbidden" }, { status: 403 });
  void req;
  try {
    const brief = await attachTrendImages(await generateDailyBrief());
    return NextResponse.json({ ok: true, brief, events: upcomingGiftEvents() });
  } catch (e) {
    return NextResponse.json({ ok: false, error: String((e as Error)?.message ?? e).slice(0, 300) }, { status: 500 });
  }
}
