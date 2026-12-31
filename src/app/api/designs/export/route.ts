import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { sql } from "drizzle-orm";
import { getSession } from "@/lib/auth";
import { levelOf } from "@/lib/rbac";
import { scopeOwnerIds, resolveScope } from "@/lib/scope";
import { designScopeCond } from "@/lib/design-scope";
import { otSql, OT_RULE_TEXT, OT_TZ } from "@/lib/ot-hours";
import { fileUrl } from "@/lib/storage";
import * as XLSX from "xlsx";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const UUID = /^[0-9a-f-]{36}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_ROWS = 20000;
const DOW = ["", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/**
 * GET /api/designs/export?sellerId=&designerId=&from=&to=&q=&ot=
 *
 * v772 · FILE EXCEL thống kê design theo giờ up. MỌI ROLE vào được Design Studio đều tải được, mỗi người chỉ nhận
 * ĐÚNG những design mình thấy trên lưới (admin: tất cả) — cùng điều kiện phạm vi với GET /api/designs
 * (lib/design-scope.ts). Nhận đúng các ô lọc của Design Studio (seller, designer, khoảng ngày, ô tìm, Upload time) nên
 * số trong file khớp với số trên màn hình. Ba sheet:
 *   · "By designer": mỗi designer một dòng — Designs = Office hours + OT, OT tách 3 loại, có dòng TOTAL.
 *   · "Designs": từng design, giờ up theo giờ Việt Nam, nhãn Office hours / OT, và (v773) link ẢNH THUMBNAIL của
 *     design — ảnh nhỏ như trên thẻ ở lưới (mặt trước → mockup → file khác), KHÔNG phải file gốc.
 *   · "Rule": luật OT + bộ lọc đã dùng + giờ xuất file.
 * Luật OT ở lib/ot-hours.ts. Tối đa 20.000 design mới nhất (ghi rõ trong sheet Rule nếu bị cắt).
 */
export async function GET(req: NextRequest) {
  const session = await getSession();
  if (!session) return NextResponse.json({ ok: false }, { status: 401 });
  if ((await levelOf(session, "designs")) < 1) return NextResponse.json({ ok: false, error: "forbidden" }, { status: 403 });
  const sp = req.nextUrl.searchParams;
  // Bảng `designs` KHÔNG đặt alias trong query này — điều kiện phạm vi dùng chung tham chiếu cột "designs"."…".
  const ot = otSql("designs.created_at");
  const conds: ReturnType<typeof sql>[] = [];
  const scope = await resolveScope(session, "designs");
  const scopeIds = await scopeOwnerIds(session, "designs");
  const scopeCond = designScopeCond(session.role, scope, scopeIds);
  if (scopeCond) conds.push(scopeCond);
  const sellerId = String(sp.get("sellerId") ?? ""), designerId = String(sp.get("designerId") ?? "");
  const from = String(sp.get("from") ?? ""), to = String(sp.get("to") ?? "");
  if (UUID.test(sellerId)) conds.push(sql`designs.seller_id = ${sellerId}::uuid`);
  if (UUID.test(designerId)) conds.push(sql`designs.designer_id = ${designerId}::uuid`);
  // Cắt khoảng ngày y như GET /api/designs (ngày theo múi giờ của database) để hai nơi ra cùng tập design.
  if (DATE_RE.test(from)) conds.push(sql`designs.created_at >= ${from}::date`);
  if (DATE_RE.test(to)) conds.push(sql`designs.created_at < (${to}::date + 1)`);
  const q = String(sp.get("q") ?? "").trim();
  if (q) {
    const clean = q.replace(/^#/, "").trim();
    if (/^\d+$/.test(clean)) {
      const idNum = Number(clean);
      const byId = Number.isSafeInteger(idNum) && idNum <= 2147483647 ? sql`designs.sku_code = ${idNum}` : sql`false`;
      conds.push(sql`(${byId} OR designs.title ~ ${"(^|[^0-9])" + clean + "([^0-9]|$)"})`);
    } else conds.push(sql`designs.title ILIKE ${"%" + q + "%"}`);
  }
  const otParam = sp.get("ot");
  if (otParam === "1") conds.push(sql.raw(ot.any));
  else if (otParam === "0") conds.push(sql.raw(`NOT ${ot.any}`));
  const where = conds.length ? conds.reduce((a, c) => sql`${a} AND ${c}`) : sql`TRUE`;
  const local = `(designs.created_at AT TIME ZONE '${OT_TZ}')`;

  type R = { thumb: string | null; sku_code: number | string | null; title: string | null; designer: string | null; seller: string | null; vn_date: string; vn_time: string; dow: number | string; wd: boolean; sat: boolean; sun: boolean };
  let rows: R[];
  try {
    // v773 · thumbnail: MỘT ảnh cho mỗi design, lấy trong một lượt quét (DISTINCT ON) trên file của đúng các design
    // trong bảng `picked` — không chạy truy vấn con cho từng design, nên 20.000 design vẫn nhanh.
    // Thứ tự chọn như thẻ ở lưới: mặt trước → mockup → file khác; bỏ video; chỉ lấy file ĐÃ có ảnh nhỏ (thumb, không
    // có thì preview) hoặc mockup thêm bằng link ngoài. KHÔNG bao giờ lấy file gốc.
    rows = (await db.execute(sql`
      WITH picked AS (
        SELECT designs.id, designs.created_at, designs.sku_code, designs.title, du.full_name AS designer, su.full_name AS seller,
               to_char(${sql.raw(local)}, 'YYYY-MM-DD') AS vn_date, to_char(${sql.raw(local)}, 'HH24:MI') AS vn_time,
               extract(isodow from ${sql.raw(local)})::int AS dow,
               ${sql.raw(ot.weekday)} AS wd, ${sql.raw(ot.sat)} AS sat, ${sql.raw(ot.sun)} AS sun
        FROM designs
        LEFT JOIN users du ON du.id = designs.designer_id
        LEFT JOIN users su ON su.id = designs.seller_id
        WHERE ${where}
        ORDER BY designs.created_at DESC LIMIT ${MAX_ROWS + 1}
      ), cover AS (
        SELECT DISTINCT ON (f.design_id) f.design_id,
               coalesce(f.thumb_key, f.preview_key, CASE WHEN f.storage_key ~* '^https?://' THEN f.storage_key END) AS k
        FROM design_files f
        WHERE f.design_id IN (SELECT id FROM picked) AND f.kind <> 'video'
          AND coalesce(f.thumb_key, f.preview_key, CASE WHEN f.storage_key ~* '^https?://' THEN f.storage_key END) IS NOT NULL
        ORDER BY f.design_id, (f.kind = 'design_front') DESC, (f.kind = 'mockup') DESC, f.created_at
      )
      SELECT picked.sku_code, picked.title, picked.designer, picked.seller, picked.vn_date, picked.vn_time, picked.dow,
             picked.wd, picked.sat, picked.sun, cover.k AS thumb
      FROM picked LEFT JOIN cover ON cover.design_id = picked.id
      ORDER BY picked.created_at DESC`)).rows as R[];
  } catch (e) {
    return NextResponse.json({ ok: false, error: String((e as Error)?.message ?? e).slice(0, 300) }, { status: 500 });
  }
  const cut = rows.length > MAX_ROWS;
  if (cut) rows = rows.slice(0, MAX_ROWS);

  // ---- sheet 2: từng design
  // Link thumbnail: địa chỉ CDN công khai như ảnh trên thẻ; nếu máy chủ trả đường dẫn tương đối thì ghép tên miền đang gọi.
  const origin = req.nextUrl.origin;
  const thumbUrl = (k: string | null): string => {
    const u = fileUrl(k);
    return !u ? "" : /^https?:\/\//i.test(u) ? u : origin + u;
  };
  const list = rows.map((r) => {
    const kind = r.sun ? "Sunday" : r.sat ? "Saturday" : r.wd ? "Early / evening (Mon–Fri)" : "";
    return {
      ID: r.sku_code == null ? "" : Number(r.sku_code),
      Title: String(r.title ?? ""),
      Designer: r.designer ?? "(Unassigned)",
      Seller: r.seller ?? "",
      "Uploaded date (VN)": r.vn_date,
      "Uploaded time (VN)": r.vn_time,
      Weekday: DOW[Number(r.dow)] ?? "",
      "Working time": kind ? "OT" : "Office hours",
      "OT type": kind,
      Thumbnail: thumbUrl(r.thumb),
    };
  });

  // ---- sheet 1: theo designer
  const by: Record<string, { name: string; n: number; wd: number; sat: number; sun: number }> = {};
  for (let i = 0; i < rows.length; i++) {
    const name = rows[i].designer ?? "(Unassigned)";
    const x = by[name] ?? (by[name] = { name, n: 0, wd: 0, sat: 0, sun: 0 });
    x.n++; if (rows[i].sun) x.sun++; else if (rows[i].sat) x.sat++; else if (rows[i].wd) x.wd++;
  }
  const people = Object.keys(by).map((k) => by[k]).sort((a, b) => (b.n - a.n) || a.name.localeCompare(b.name));
  const line = (name: string, x: { n: number; wd: number; sat: number; sun: number }) => {
    const otN = x.wd + x.sat + x.sun;
    return { Designer: name, Designs: x.n, "Office hours": x.n - otN, OT: otN, "OT early / evening (Mon–Fri)": x.wd, "OT Saturday": x.sat, "OT Sunday": x.sun, "OT %": x.n ? Math.round((otN / x.n) * 1000) / 10 : 0 };
  };
  const total = people.reduce((a, x) => ({ n: a.n + x.n, wd: a.wd + x.wd, sat: a.sat + x.sat, sun: a.sun + x.sun }), { n: 0, wd: 0, sat: 0, sun: 0 });
  const summary = people.map((x) => line(x.name, x));
  summary.push(line("TOTAL", total));

  // ---- sheet 3: luật + bộ lọc
  const nowVn = new Intl.DateTimeFormat("en-GB", { timeZone: OT_TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date());
  const info: (string | number)[][] = [
    ["FUSION · designs by upload time"],
    ["Rule", OT_RULE_TEXT],
    ["Period", (DATE_RE.test(from) ? from : "(start)") + " → " + (DATE_RE.test(to) ? to : "(today)")],
    ["Upload time filter", otParam === "1" ? "OT only" : otParam === "0" ? "Office hours only" : "All"],
    ["Designer filter", UUID.test(designerId) ? (people[0]?.name ?? designerId) : "All"],
    ["Seller filter", UUID.test(sellerId) ? (rows[0]?.seller ?? sellerId) : "All"],
    ["Scope", scopeCond ? "Designs visible to " + (session.name || "this account") : "All designs (admin)"],
    ["Search", q || "—"],
    ["Designs in this file", rows.length],
    ["Exported (VN time)", nowVn],
  ];
  if (cut) info.push(["Note", `Only the ${MAX_ROWS.toLocaleString("en-US")} newest designs are included — narrow the period to get the rest.`]);

  const ws1 = XLSX.utils.json_to_sheet(summary);
  ws1["!cols"] = [{ wch: 26 }, { wch: 9 }, { wch: 13 }, { wch: 7 }, { wch: 27 }, { wch: 12 }, { wch: 11 }, { wch: 7 }];
  const ws2 = XLSX.utils.json_to_sheet(list);
  ws2["!cols"] = [{ wch: 8 }, { wch: 52 }, { wch: 22 }, { wch: 22 }, { wch: 18 }, { wch: 18 }, { wch: 9 }, { wch: 13 }, { wch: 26 }, { wch: 70 }];
  // Cột Thumbnail (cột J) bấm được: gắn hyperlink cho từng ô có link.
  for (let i = 0; i < list.length; i++) {
    const cell = ws2[XLSX.utils.encode_cell({ r: i + 1, c: 9 })] as { v?: unknown; l?: { Target: string; Tooltip?: string } } | undefined;
    if (cell && list[i].Thumbnail) cell.l = { Target: list[i].Thumbnail, Tooltip: "Open the thumbnail" };
  }
  const ws3 = XLSX.utils.aoa_to_sheet(info);
  ws3["!cols"] = [{ wch: 22 }, { wch: 120 }];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws1, "By designer");
  XLSX.utils.book_append_sheet(wb, ws2, "Designs");
  XLSX.utils.book_append_sheet(wb, ws3, "Rule");
  // compression: mặc định thư viện ghi KHÔNG nén — 20.000 dòng có link nặng ~15 MB; nén còn ~3 MB.
  const buf = XLSX.write(wb, { type: "buffer", bookType: "xlsx", compression: true });
  const tag = (DATE_RE.test(from) ? from : "start") + "_" + (DATE_RE.test(to) ? to : new Date().toISOString().slice(0, 10));
  return new NextResponse(buf, {
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="fusion-designs-ot-${tag}.xlsx"`,
      "Cache-Control": "no-store",
    },
  });
}
