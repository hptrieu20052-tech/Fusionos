import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { sql } from "drizzle-orm";
import { getSession } from "@/lib/auth";
import { resolveShop, upsertShop, snapshotShop } from "@/lib/shop-research";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// v741 · Shop Research — danh sách shop đang theo dõi + thêm shop mới (link hoặc tên).
// Quyền: CHỈ admin + seller (user chốt v743) — designer/creator/support không thấy trang Spy.
const ALLOWED = ["admin", "seller"];

export async function GET() {
  const session = await getSession();
  if (!session) return NextResponse.json({ ok: false }, { status: 401 });
  if (ALLOWED.indexOf(session.role) < 0) return NextResponse.json({ ok: false, error: "forbidden" }, { status: 403 });
  // v742 · bảng so sánh đối thủ: sale hôm nay vs lần chụp trước, sale ~7 ngày (mốc chụp cũ nhất trong
  // 7 ngày), số listing mới 7/30 ngày và giá trung bình (để ước doanh thu/ngày).
  const rs = await db.execute(sql`
    SELECT s.id, s.name, s.url, s.icon_url, s.sold_count, s.favorers, s.active_count, s.review_avg, s.review_count,
           s.opened_at, s.last_snap_at, s.last_error,
           t.day::text AS day, p.day::text AS prev_day, w.day::text AS week_day,
           t.sold_count AS sold_today, p.sold_count AS sold_prev, w.sold_count AS sold_week,
           (SELECT count(*)::int FROM research_listings l WHERE l.shop_id = s.id AND l.active) AS listings,
           (SELECT count(*)::int FROM research_listings l WHERE l.shop_id = s.id AND l.active AND l.listed_at > now() - interval '7 days') AS new7,
           (SELECT count(*)::int FROM research_listings l WHERE l.shop_id = s.id AND l.active AND l.listed_at > now() - interval '30 days') AS new30,
           (SELECT avg(l.price)::numeric(12,2) FROM research_listings l WHERE l.shop_id = s.id AND l.active AND l.price > 0) AS avg_price
    FROM research_shops s
    LEFT JOIN LATERAL (SELECT sold_count, day FROM research_shop_snaps WHERE shop_id = s.id ORDER BY day DESC LIMIT 1) t ON true
    LEFT JOIN LATERAL (SELECT sold_count, day FROM research_shop_snaps WHERE shop_id = s.id AND day < t.day ORDER BY day DESC LIMIT 1) p ON true
    LEFT JOIN LATERAL (SELECT sold_count, day FROM research_shop_snaps WHERE shop_id = s.id AND day < t.day AND day >= t.day - 7 ORDER BY day ASC LIMIT 1) w ON true
    WHERE s.tracked ORDER BY s.created_at DESC`);
  return NextResponse.json({ ok: true, shops: rs.rows, isAdmin: session.role === "admin" });
}

// POST { input } — link shop / link listing / tên shop → thêm vào theo dõi + chụp số liệu lần đầu.
export async function POST(req: NextRequest) {
  const session = await getSession();
  if (!session) return NextResponse.json({ ok: false }, { status: 401 });
  if (ALLOWED.indexOf(session.role) < 0) return NextResponse.json({ ok: false, error: "forbidden" }, { status: 403 });
  const b = await req.json().catch(() => ({}));
  const input = String(b?.input ?? "").trim();
  if (!input) return NextResponse.json({ ok: false, error: "Enter a shop link or name" }, { status: 400 });
  try {
    const shop = await resolveShop(input);
    const id = await upsertShop(shop, session.sub ?? null);
    const snap = await snapshotShop(id, { budgetMs: 45000 });
    return NextResponse.json({ ok: true, id, snap });
  } catch (e) {
    return NextResponse.json({ ok: false, error: String((e as Error)?.message ?? e).slice(0, 300) });
  }
}
