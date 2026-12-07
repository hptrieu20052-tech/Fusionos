import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { sql } from "drizzle-orm";
import { getSession } from "@/lib/auth";
import { levelOf } from "@/lib/rbac";

export const dynamic = "force-dynamic";

// v738 · TRA ĐƠN THỦ CÔNG cho support ngay trong Customer Emails — gõ số khách đưa (#1983,
// 4262055299…) ra thẻ đơn gọn, không cần quyền vào trang Orders. Khớp y như bot AI (v737):
// external_id HOẶC số ngắn nằm trong order_label ("TAG-1983-mãdài"). Tiền chỉ hiện cho admin.
export async function GET(req: NextRequest) {
  const session = await getSession();
  if (!session) return NextResponse.json({ ok: false }, { status: 401 });
  const isAdmin = session.role === "admin";
  if (!isAdmin && session.role !== "support") return NextResponse.json({ ok: false, error: "forbidden" }, { status: 403 });
  if (!isAdmin && (await levelOf(session, "support")) < 1) return NextResponse.json({ ok: false, error: "forbidden" }, { status: 403 });

  const raw = (req.nextUrl.searchParams.get("q") ?? "").trim();
  const refs: string[] = [];
  const re = /\d{3,13}/g;
  for (let m = re.exec(raw); m && refs.length < 5; m = re.exec(raw)) if (refs.indexOf(m[0]) < 0) refs.push(m[0]);
  if (!refs.length) return NextResponse.json({ ok: true, orders: [] });

  const inList = sql.join(refs.map((x) => sql`${x}`), sql`, `);
  const pat = `(^|[^0-9])(${refs.join("|")})([^0-9]|$)`;
  const rs = await db.execute(sql`
    SELECT o.id, o.external_id, o.order_label, o.status, o.platform, to_char(o.ordered_at,'YYYY-MM-DD') AS od,
           (now()::date - o.ordered_at::date)::int AS age_days,
           o.buyer_first, o.buyer_last, o.formatted_address, o.total, o.currency,
           s.name AS store, f.status AS fstatus, f.tracking_number, f.tracking_carrier, f.tracking_url
    FROM orders o
    LEFT JOIN stores s ON s.id = o.store_id
    LEFT JOIN fulfillment_orders f ON f.order_id = o.id
    WHERE o.external_id IN (${inList}) OR coalesce(o.order_label,'') ~ ${pat}
    ORDER BY o.ordered_at DESC LIMIT 6`);
  type Row = { id: string; external_id: string; order_label: string | null; status: string; platform: string; od: string; age_days: number; buyer_first: string | null; buyer_last: string | null; formatted_address: string | null; total: string; currency: string; store: string | null; fstatus: string | null; tracking_number: string | null; tracking_carrier: string | null; tracking_url: string | null };
  const out: Record<string, unknown>[] = [];
  for (const r of rs.rows as Row[]) {
    const mShort = /-(\d{1,8})-/.exec(r.order_label ?? "");
    let items: { qty: number; title: string; pers: string | null }[] = [];
    try {
      const its = await db.execute(sql`SELECT qty, product_title, personalization FROM order_items WHERE order_id = ${r.id}::uuid LIMIT 6`);
      items = (its.rows as { qty: number; product_title: string; personalization: string | null }[]).map((x) => ({ qty: x.qty, title: x.product_title, pers: x.personalization }));
    } catch { /* bỏ qua — thẻ đơn vẫn hiện */ }
    out.push({
      shown: mShort ? mShort[1] : r.external_id, externalId: r.external_id, store: r.store, platform: r.platform,
      buyer: [r.buyer_first, r.buyer_last].filter(Boolean).join(" "), orderedAt: r.od, ageDays: r.age_days,
      status: r.status, production: r.fstatus,
      tracking: r.tracking_number ? { num: r.tracking_number, carrier: r.tracking_carrier, url: r.tracking_url } : null,
      shipTo: r.formatted_address, total: isAdmin ? `${r.total} ${r.currency}` : null, items,
    });
  }
  return NextResponse.json({ ok: true, orders: out });
}
