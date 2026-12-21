import { NextRequest, NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { snapshotNextStale } from "@/lib/shop-research";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// v741 · Cron Shop Research — mỗi lần gọi chụp 1 shop có số liệu cũ nhất (> 20 giờ).
// /api/cron/tick bắn sang đây kiểu fire-and-forget (lambda riêng, không ăn ngân sách tick).
// Đặt dưới /api/cron/* vì prefix này đã public ở middleware (tự xác thực bằng CRON_SECRET).
// Auth giống tick: Bearer CRON_SECRET hoặc ?key=, hoặc admin mở tay trong trình duyệt.
export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET ?? "";
  const auth = req.headers.get("authorization") ?? "";
  const key = req.nextUrl.searchParams.get("key") ?? "";
  if (!secret || (auth !== `Bearer ${secret}` && key !== secret)) {
    const session = await getSession();
    if (!session || session.role !== "admin") return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });
  }
  // v747 · Spy tạm ẩn → không chụp số liệu (không gọi ra ngoài) cho tới khi bật lại bằng env SPY_ENABLED=1.
  if (process.env.SPY_ENABLED !== "1") return NextResponse.json({ ok: true, skipped: "spy disabled" });
  try { return NextResponse.json(await snapshotNextStale()); }
  catch (e) { return NextResponse.json({ ok: false, error: String((e as Error)?.message ?? e).slice(0, 200) }); }
}
