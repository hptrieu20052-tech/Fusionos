import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { sql } from "drizzle-orm";
import { getSession } from "@/lib/auth";
import { rangeCond } from "@/lib/ranges";
import { fileUrl } from "@/lib/storage";

export const dynamic = "force-dynamic";

/**
 * v698 · TEAM LEADERBOARD — bảng xếp hạng TOÀN CÔNG TY (không scope team) cho 3 bộ phận,
 * để ai cũng biết mình đang đứng đâu (anh Triều chốt 01/12/2026):
 *   - Seller:   xếp theo SỐ ĐƠN (tie-break doanh thu). Cơ sở = orders.seller_at_order,
 *               bỏ cancel/trash — ĐÚNG cùng cơ sở Seller Report (v688) nên số khớp nhau.
 *   - Designer: xếp theo SỐ DESIGN trong kỳ (tie-break item sale từ design) — cùng cơ sở
 *               designer-report (v481 chốt sort này).
 *   - Creator:  khối lượng = design được gán creator + SỐ VIDEO (v210c), xếp theo tổng đó.
 * Tiền: CHỈ admin thấy (revenue zero hoá với role khác) — nhất quán các report hiện có.
 * Mọi role đăng nhập xem được (chỉ lộ thứ hạng + số lượng, không lộ tiền).
 */
export async function GET(req: NextRequest) {
  const session = await getSession();
  if (!session) return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });
  const sp = req.nextUrl.searchParams;
  const range = sp.get("range") ?? "30d";
  const from = sp.get("from"), to = sp.get("to");
  const cond = (col: string) => rangeCond(col, range, from, to);

  try {
    const [sellersQ, dzD, dzS, crD, crS, crV] = await Promise.all([
      // Seller: đơn + items + doanh thu theo người (nguyên đơn — như Seller Report)
      db.execute(sql`
        SELECT o.seller_at_order AS id, coalesce(u.full_name,'') AS name,
               count(*)::int AS orders, coalesce(sum(oi.qty),0)::int AS items,
               coalesce(sum(o.total),0)::numeric AS revenue
        FROM orders o
        LEFT JOIN users u ON u.id = o.seller_at_order
        LEFT JOIN (SELECT order_id, sum(qty) qty FROM order_items GROUP BY 1) oi ON oi.order_id = o.id
        WHERE ${sql.raw(cond("o.ordered_at"))} AND o.status NOT IN ('cancel','trash') AND o.seller_at_order IS NOT NULL
        GROUP BY o.seller_at_order, u.full_name
      `),
      // Designer: design tạo trong kỳ
      db.execute(sql`
        SELECT d.designer_id AS id, coalesce(u.full_name,'') AS name, count(*)::int AS n
        FROM designs d LEFT JOIN users u ON u.id = d.designer_id
        WHERE ${sql.raw(cond("d.created_at"))} AND d.designer_id IS NOT NULL
        GROUP BY d.designer_id, u.full_name
      `),
      // Designer: sale phát sinh từ design (dòng order_item — như designer-report)
      db.execute(sql`
        SELECT d.designer_id AS id, count(*)::int AS sales, coalesce(sum(oi.qty * oi.unit_price),0)::numeric AS revenue
        FROM order_items oi JOIN designs d ON d.id = oi.design_id JOIN orders o ON o.id = oi.order_id
        WHERE ${sql.raw(cond("o.ordered_at"))} AND o.status NOT IN ('cancel','trash') AND d.designer_id IS NOT NULL
        GROUP BY d.designer_id
      `),
      // Creator: design gán creator trong kỳ
      db.execute(sql`
        SELECT d.creator_id AS id, coalesce(u.full_name,'') AS name, count(*)::int AS n
        FROM designs d LEFT JOIN users u ON u.id = d.creator_id
        WHERE ${sql.raw(cond("d.created_at"))} AND d.creator_id IS NOT NULL
        GROUP BY d.creator_id, u.full_name
      `),
      // Creator: sale từ design gán creator
      db.execute(sql`
        SELECT d.creator_id AS id, count(*)::int AS sales, coalesce(sum(oi.qty * oi.unit_price),0)::numeric AS revenue
        FROM order_items oi JOIN designs d ON d.id = oi.design_id JOIN orders o ON o.id = oi.order_id
        WHERE ${sql.raw(cond("o.ordered_at"))} AND o.status NOT IN ('cancel','trash') AND d.creator_id IS NOT NULL
        GROUP BY d.creator_id
      `),
      // Creator: số video trong kỳ (v210c — creator_id, fallback uploaded_by)
      db.execute(sql`
        SELECT coalesce(v.creator_id, v.uploaded_by) AS id, count(*)::int AS n
        FROM product_videos v
        WHERE ${sql.raw(cond("v.created_at"))} AND coalesce(v.creator_id, v.uploaded_by) IS NOT NULL
        GROUP BY 1
      `),
    ]);

    type Row = { id: string; name: string; avatar: string | null; orders: number; items: number; designs: number; videos: number; sales: number; revenue: number };
    const mk = () => new Map<string, Row>();
    const get = (m: Map<string, Row>, id: string, name?: string) => {
      let x = m.get(id);
      if (!x) { x = { id, name: name ?? "", avatar: null, orders: 0, items: 0, designs: 0, videos: 0, sales: 0, revenue: 0 }; m.set(id, x); }
      if (name) x.name = name;
      return x;
    };

    const sellers = mk();
    for (const r of sellersQ.rows as { id: string; name: string; orders: number; items: number; revenue: string }[]) {
      const x = get(sellers, r.id, r.name); x.orders = r.orders; x.items = r.items; x.revenue = Number(r.revenue);
    }
    const designers = mk();
    for (const r of dzD.rows as { id: string; name: string; n: number }[]) get(designers, r.id, r.name).designs = r.n;
    for (const r of dzS.rows as { id: string; sales: number; revenue: string }[]) { const x = get(designers, r.id); x.sales = r.sales; x.revenue = Number(r.revenue); }
    const creators = mk();
    for (const r of crD.rows as { id: string; name: string; n: number }[]) get(creators, r.id, r.name).designs = r.n;
    for (const r of crS.rows as { id: string; sales: number; revenue: string }[]) { const x = get(creators, r.id); x.sales = r.sales; x.revenue = Number(r.revenue); }
    for (const r of crV.rows as { id: string; n: number }[]) get(creators, r.id).videos = r.n;

    // v699 · 1 query users cho TẤT CẢ id: vừa bù tên người chỉ có sale/video trong kỳ, vừa lấy AVATAR.
    // ES5 target: KHÔNG spread Map iterator ([...m.values()] = TS2802 trên Vercel) — dùng Array.from + concat.
    const allRows = Array.from(designers.values()).concat(Array.from(creators.values()), Array.from(sellers.values()));
    const ids = Array.from(new Set(allRows.map((x) => x.id)));
    if (ids.length) {
      const names = await db.execute(sql`SELECT id, full_name, avatar_key, status, role FROM users WHERE id IN (${sql.join(ids.map((x) => sql`${x}::uuid`), sql`, `)})`);
      for (const n of names.rows as { id: string; full_name: string; avatar_key: string | null; status: string; role: string }[]) {
        // v701b · user chốt: KHÔNG show tài khoản đã nghỉ/khoá (leave/disabled) trên leaderboard.
        // Xoá SAU khi gom số nên hạng của người còn lại tự dồn lên liền mạch (client đánh hạng theo index).
        if (n.status === "leave" || n.status === "disabled") {
          sellers.delete(n.id); designers.delete(n.id); creators.delete(n.id);
          continue;
        }
        // v703 · bảng Creators CHỈ role 'content' — seller tự upload video listing (v677) dính fallback
        // uploaded_by nên lọt vào bảng Creator (vụ Việt Na 01/12). Lọc theo ROLE, không theo nguồn video.
        if (n.role !== "content") creators.delete(n.id);
        for (const m of [sellers, designers, creators]) {
          const x = m.get(n.id);
          if (x) { if (!x.name) x.name = n.full_name; x.avatar = fileUrl(n.avatar_key); }
        }
      }
    }

    // v699 · user chốt: nhân viên CHỈ thấy thứ hạng (mình top mấy + ai đứng đầu) — ẩn TOÀN BỘ số liệu,
    // không chỉ tiền. Sort xong mới xoá số nên hạng vẫn đúng; admin thấy đủ số + $.
    const showStats = session.role === "admin";
    const showMoney = showStats;
    const strip = (rows: Row[]) => rows.map((x) => showStats
      ? { ...x, revenue: Number(x.revenue.toFixed(2)) }
      : { ...x, orders: 0, items: 0, designs: 0, videos: 0, sales: 0, revenue: 0 });
    const out = {
      ok: true, range, showMoney, showStats, me: session.sub,
      sellers: strip(Array.from(sellers.values()).sort((a, b) => (b.orders - a.orders) || (b.revenue - a.revenue))),
      designers: strip(Array.from(designers.values()).sort((a, b) => (b.designs - a.designs) || (b.sales - a.sales))),
      creators: strip(Array.from(creators.values()).sort((a, b) => ((b.designs + b.videos) - (a.designs + a.videos)) || (b.sales - a.sales))),
    };
    return NextResponse.json(out);
  } catch (e) {
    console.error("leaderboard error:", e);
    return NextResponse.json({ ok: false, error: String((e as Error)?.message ?? e).slice(0, 300) });
  }
}
