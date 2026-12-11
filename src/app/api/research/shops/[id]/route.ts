import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { sql } from "drizzle-orm";
import { getSession } from "@/lib/auth";
import { snapshotShop } from "@/lib/shop-research";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const ALLOWED = ["admin", "seller"];

// GET — toàn bộ listing của shop kèm số HÔM NAY (d0) vs LẦN CHỤP TRƯỚC (d1) và mốc ~7 ngày (d7).
// "sold" ở cấp listing là ƯỚC TÍNH = tồn kho giảm giữa 2 lần chụp (Etsy không công bố sale/listing).
export async function GET(_req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getSession();
  if (!session) return NextResponse.json({ ok: false }, { status: 401 });
  if (ALLOWED.indexOf(session.role) < 0) return NextResponse.json({ ok: false, error: "forbidden" }, { status: 403 });
  const id = params.id;
  const sr = await db.execute(sql`SELECT id, name, url, icon_url, sold_count, favorers, active_count, review_avg, review_count, opened_at, last_snap_at, last_error FROM research_shops WHERE id = ${id}::uuid LIMIT 1`);
  if (!sr.rows.length) return NextResponse.json({ ok: false, error: "not found" }, { status: 404 });

  const [series, rows] = await Promise.all([
    db.execute(sql`SELECT day::text AS day, sold_count, favorers, active_count FROM research_shop_snaps WHERE shop_id = ${id}::uuid ORDER BY day DESC LIMIT 15`),
    db.execute(sql`
      WITH d AS (
        SELECT d0,
               (SELECT max(day) FROM research_listing_snaps WHERE shop_id = ${id}::uuid AND day < d0) AS d1,
               (SELECT min(day) FROM research_listing_snaps WHERE shop_id = ${id}::uuid AND day >= d0 - 7 AND day < d0) AS d7
        FROM (SELECT max(day) AS d0 FROM research_listing_snaps WHERE shop_id = ${id}::uuid) x
      )
      SELECT l.listing_id, l.title, l.url, l.img_url, l.price, l.currency, l.tags, l.listed_at, l.favs, l.views, l.qty,
             s1.favs AS f1, s1.views AS v1, s1.qty AS q1, s7.favs AS f7, s7.views AS v7, s7.qty AS q7,
             d.d0::text AS d0, d.d1::text AS d1, d.d7::text AS d7
      FROM research_listings l CROSS JOIN d
      LEFT JOIN research_listing_snaps s1 ON s1.shop_id = l.shop_id AND s1.listing_id = l.listing_id AND s1.day = d.d1
      LEFT JOIN research_listing_snaps s7 ON s7.shop_id = l.shop_id AND s7.listing_id = l.listing_id AND s7.day = d.d7
      WHERE l.shop_id = ${id}::uuid AND l.active`),
  ]);

  type R = { listing_id: string; title: string; url: string; img_url: string | null; price: string | null; currency: string | null; tags: string[] | null; listed_at: string | null; favs: number; views: number; qty: number | null; f1: number | null; v1: number | null; q1: number | null; f7: number | null; v7: number | null; q7: number | null; d0: string | null; d1: string | null; d7: string | null };
  const list = rows.rows as R[];
  const drop = (prev: number | null, cur: number | null) => (prev != null && cur != null && prev > cur ? prev - cur : 0);
  const listings = list.map((r) => ({
    id: r.listing_id, title: r.title, url: r.url, img: r.img_url, price: r.price != null ? Number(r.price) : null, currency: r.currency,
    tags: r.tags ?? [], listedAt: r.listed_at, favs: r.favs, views: r.views, qty: r.qty,
    dFav: r.f1 != null ? r.favs - r.f1 : null, dViews: r.v1 != null ? r.views - r.v1 : null, sold1: r.q1 != null ? drop(r.q1, r.qty) : null,
    wFav: r.f7 != null ? r.favs - r.f7 : null, wViews: r.v7 != null ? r.views - r.v7 : null, sold7: r.q7 != null ? drop(r.q7, r.qty) : null,
  }));
  const first = list[0];
  return NextResponse.json({
    ok: true, shop: sr.rows[0], series: series.rows, listings,
    days: { d0: first?.d0 ?? null, d1: first?.d1 ?? null, d7: first?.d7 ?? null },
    isAdmin: session.role === "admin",
  });
}

// POST — chụp lại số liệu ngay (ghi đè số của hôm nay).
export async function POST(_req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getSession();
  if (!session) return NextResponse.json({ ok: false }, { status: 401 });
  if (ALLOWED.indexOf(session.role) < 0) return NextResponse.json({ ok: false, error: "forbidden" }, { status: 403 });
  const r = await snapshotShop(params.id, { budgetMs: 50000 });
  return NextResponse.json(r);
}

// DELETE — bỏ theo dõi + xoá dữ liệu shop (ADMIN).
export async function DELETE(_req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getSession();
  if (!session || session.role !== "admin") return NextResponse.json({ ok: false, error: "admin only" }, { status: 403 });
  await db.execute(sql`DELETE FROM research_shops WHERE id = ${params.id}::uuid`);
  return NextResponse.json({ ok: true });
}
