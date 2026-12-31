import { NextRequest, NextResponse } from "next/server";
import { db, schema } from "@/lib/db";
import { desc, eq, inArray, and, or, ilike, sql as dsql } from "drizzle-orm";
import { getSession } from "@/lib/auth";
import { levelOf, hasRestriction } from "@/lib/rbac";
import { scopeOwnerIds, resolveScope } from "@/lib/scope";
import { fileUrl } from "@/lib/storage";
import { isEmbFile } from "@/lib/design-kinds";
import { otKind, otSql } from "@/lib/ot-hours";
import { designScopeCond } from "@/lib/design-scope";

export const dynamic = "force-dynamic";

// GET /api/designs — grid Design Studio (chỉ trả thumb/preview, KHÔNG trả file gốc)
export async function GET(req: NextRequest) {
  const session = await getSession();
  if (!session) return NextResponse.json({ ok: false }, { status: 401 });
  if ((await levelOf(session, "designs")) < 1) return NextResponse.json({ ok: false, error: "forbidden" }, { status: 403 });

  const sp = req.nextUrl.searchParams;
  const show = Math.min(Math.max(Number(sp.get("show") ?? 24), 8), 60);
  const page = Math.max(Number(sp.get("page") ?? 1), 1);

  const parts = [] as ReturnType<typeof eq>[];
  const scope = await resolveScope(session, "designs");
  const scopeIds = await scopeOwnerIds(session, "designs");
  // v772 · điều kiện PHẠM VI chuyển sang lib/design-scope.ts (nguyên văn) để file Excel thống kê dùng ĐÚNG cùng luật:
  // ai thấy design nào trên lưới thì tải về đúng những design đó.
  const scopeCond = designScopeCond(session.role, scope, scopeIds);
  if (scopeCond) parts.push(scopeCond as never);
  const q = sp.get("q")?.trim();
  if (q) {
    const clean = q.replace(/^#/, "").trim();
    if (/^\d+$/.test(clean)) {
      // Gõ SỐ → tìm theo ID (#skuCode) chính xác, HOẶC số đứng riêng trong tên
      // (tránh dính chuỗi số dài trong title auto-gen như ...0829122).
      const idNum = Number(clean);
      // sku_code là int4 → số quá 2,147,483,647 (VD dán nhầm ID đơn hàng) phải bỏ vế so sánh, tránh lỗi Postgres 22003 "out of range".
      parts.push(or(
        Number.isSafeInteger(idNum) && idNum <= 2_147_483_647 ? eq(schema.designs.skuCode, idNum) : dsql`false`,
        dsql`${schema.designs.title} ~ ${"(^|[^0-9])" + clean + "([^0-9]|$)"}`,
      )!);
    } else {
      // Gõ CHỮ → tìm theo tên
      parts.push(ilike(schema.designs.title, "%" + q + "%"));
    }
  }
  if (sp.get("platform")) parts.push(eq(schema.designs.platform, sp.get("platform") as never));
  if (sp.get("sellerId")) parts.push(eq(schema.designs.sellerId, sp.get("sellerId")!));
  if (sp.get("designerId")) parts.push(eq(schema.designs.designerId, sp.get("designerId")!));
  if (sp.get("from")) parts.push(dsql`${schema.designs.createdAt} >= ${sp.get("from")}::date` as never);
  if (sp.get("to")) parts.push(dsql`${schema.designs.createdAt} < (${sp.get("to")}::date + 1)` as never);
  // v772 · MẪU OT (up ngoài giờ làm ở văn phòng, giờ VN — luật ở lib/ot-hours.ts). `ot=1` chỉ mẫu OT, `ot=0` chỉ mẫu
  // trong giờ hành chính. otCounts đếm theo ĐÚNG bộ lọc đang chọn (seller / designer / ngày / ô tìm), KHÔNG gồm chính ô
  // lọc OT — để ba tab All / Office hours / OT luôn có số, chọn một designer là thấy ngay người đó có bao nhiêu mẫu OT.
  const otExpr = otSql(`"designs"."created_at"`).any;
  const baseConds = parts.length ? and(...parts) : undefined;
  const otParam = sp.get("ot");
  if (otParam === "1") parts.push(dsql.raw(otExpr) as never);
  else if (otParam === "0") parts.push(dsql.raw(`NOT ${otExpr}`) as never);
  const conds = parts.length ? and(...parts) : undefined;
  const otRow = await db.select({ c: dsql<number>`count(*)::int`, ot: dsql<number>`(count(*) FILTER (WHERE ${dsql.raw(otExpr)}))::int` }).from(schema.designs).where(baseConds);
  const otCounts = { all: otRow[0]?.c ?? 0, ot: otRow[0]?.ot ?? 0, office: (otRow[0]?.c ?? 0) - (otRow[0]?.ot ?? 0) };

  // Đếm tổng: khi KHÔNG lọc gì → dùng ước lượng nhanh từ thống kê bảng (tránh count(*) toàn bảng lớn).
  // Khi CÓ lọc → count chính xác (đã có index nên nhanh).
  let total: number;
  if (!parts.length) {
    const est = await db.execute(dsql`SELECT reltuples::bigint AS c FROM pg_class WHERE relname = 'designs'`);
    total = Number((est.rows[0] as { c: string })?.c ?? 0);
    // Nếu bảng còn nhỏ (chưa ANALYZE) thì ước lượng có thể = 0/âm → count thật
    if (total < 1000) {
      const r = await db.select({ c: dsql<number>`count(*)::int` }).from(schema.designs);
      total = r[0]?.c ?? 0;
    }
  } else {
    const r = await db.select({ c: dsql<number>`count(*)::int` }).from(schema.designs).where(conds);
    total = r[0]?.c ?? 0;
  }

  const rows = await db.select().from(schema.designs).where(conds).orderBy(desc(schema.designs.createdAt)).limit(show).offset((page - 1) * show);
  const ids = rows.map((d) => d.id);
  const files = ids.length
    ? await db.select().from(schema.designFiles).where(inArray(schema.designFiles.designId, ids))
    : [];

  // Tên người liên quan + điểm TB cho card
  const { sql } = await import("drizzle-orm");
  const meta = ids.length ? (await db.execute(sql`
    SELECT d.id,
      su.full_name AS seller, du.full_name AS designer, cu.full_name AS creator,
      (SELECT avg(total_score)::numeric(4,2) FROM design_reviews r WHERE r.design_id = d.id) AS score
    FROM designs d
    LEFT JOIN users su ON su.id = d.seller_id
    LEFT JOIN users du ON du.id = d.designer_id
    LEFT JOIN users cu ON cu.id = d.creator_id
    WHERE d.id IN (${sql.join(ids.map((x) => sql`${x}::uuid`), sql`, `)})
  `)).rows as { id: string; seller: string | null; designer: string | null; creator: string | null; score: string | null }[] : [];
  const mmap = new Map(meta.map((m) => [m.id, m]));

  const out = rows.map((d) => {
    const f = files.filter((x) => x.designId === d.id);
    // Cover mặc định = mặt trước; nếu không có thì mockup, rồi file đầu
    const front = f.find((x) => x.kind === "design_front");
    // File máy thêu (.dst) không hiển thị được → không bao giờ lấy làm ảnh bìa card.
    const cover = front ?? f.find((x) => x.kind === "mockup") ?? f.find((x) => !isEmbFile(x.filename) && !isEmbFile(x.storageKey));
    const main = front ?? cover;
    const m = mmap.get(d.id);
    // Các mặt/ảnh khác (khác cover) để hiện thumbnail dưới chân card
    const KIND_LABEL: Record<string, string> = { design_front: "Front", design_back: "Back", mockup: "Mockup", video: "Video" };
    const sides = f
      .filter((x) => x.id !== cover?.id && x.kind !== "video")
      .map((x) => ({ id: x.id, kind: x.kind, label: KIND_LABEL[x.kind] ?? x.kind, thumb: fileUrl(x.thumbKey) ?? fileUrl(x.previewKey), original: fileUrl(x.storageKey) }));
    return {
      ...d,
      // v772 · "" = up trong giờ hành chính · weekday / sat / sun = loại OT (để gắn nhãn OT trên thẻ)
      otKind: otKind(d.createdAt as unknown as Date),
      filesCount: f.length,
      sellerName: m?.seller ?? null, designerName: m?.designer ?? null, creatorName: m?.creator ?? null,
      avgScore: m?.score ? Number(m.score) : null,
      dims: main?.width && main?.height ? `${main.width}x${main.height}` : null,
      sizeMB: main ? (Number(main.sizeBytes) / 1048576).toFixed(2) : null,
      downloadUrl: main ? fileUrl(main.storageKey) : null,
      coverLabel: cover && cover.kind !== "design_front" ? (KIND_LABEL[cover.kind] ?? cover.kind) : null,
      coverKind: cover && cover.kind !== "design_front" ? cover.kind : null,
      cover: cover
        ? { thumb: fileUrl(cover.thumbKey), preview: fileUrl(cover.previewKey), original: fileUrl(cover.storageKey), status: cover.processingStatus }
        : null,
      sides,
    };
  });
  const allSellers = await cachedRoleUsers("seller");
  const allDesigners = await cachedRoleUsers("designer");
  let sellers = allSellers;             // dropdown LỌC lưới (theo design đang thấy)
  let designers = allDesigners;
  let assignSellers = allSellers;       // dropdown GÁN (bulk upload / detail): mọi người trong team, kể cả seller mới chưa có design
  let assignDesigners = allDesigners;
  // Mọi thành viên CÙNG TEAM (theo users.team) của người xem — dùng cho danh sách GÁN & FILTER, KHÔNG phụ thuộc scope.
  // (scope OWN như designer chỉ có chính mình trong scopeIds → nếu chỉ dựa scope thì seller mới cùng team bị thiếu.)
  const teamMemberIds = await cachedTeamMemberIds(session.sub, session.role);
  // Phạm vi own/team: dropdown hiện những seller/designer THỰC SỰ xuất hiện trong các design user được thấy
  // (designer scope own vẫn thấy design của nhiều seller mình vẽ → phải lọc được theo các seller đó;
  //  lọc theo "user trong phạm vi" như cũ làm dropdown rỗng → filter biến mất).
  if (scopeIds && scopeIds.length) {
    const idList = dsql.join(scopeIds.map((x) => dsql`${x}::uuid`), dsql`, `);
    // Giới hạn theo KHOẢNG NGÀY đang xem — tránh seller/designer của design cũ ngoài khoảng "lọt" vào dropdown.
    const dFrom = sp.get("from") ? dsql` AND d.created_at >= ${sp.get("from")}::date` : dsql``;
    const dTo = sp.get("to") ? dsql` AND d.created_at < (${sp.get("to")}::date + 1)` : dsql``;
    // CÙNG điều kiện phạm vi như lưới — dropdown phản chiếu đúng những design user thấy.
    const roleCond = scope === "team"
      ? dsql`((d.designer_id IN (${idList}) OR d.seller_id IN (${idList}) OR d.creator_id IN (${idList})) AND (d.seller_id IS NULL OR d.seller_id IN (${idList})) AND (d.designer_id IS NULL OR d.designer_id IN (${idList})))`
      : session.role === "designer"
        ? dsql`(d.designer_id IN (${idList}) OR d.creator_id IN (${idList}))`
        : session.role === "seller"
          ? dsql`(d.seller_id IN (${idList}) OR d.creator_id IN (${idList}))`
          : dsql`(d.designer_id IN (${idList}) OR d.seller_id IN (${idList}) OR d.creator_id IN (${idList}))`;
    const vis = (await db.execute(dsql`
      SELECT DISTINCT d.seller_id, d.designer_id
      FROM designs d
      WHERE ${roleCond}${dFrom}${dTo}
    `)).rows as { seller_id: string | null; designer_id: string | null }[];
    const visSellers = new Set(vis.map((v) => v.seller_id).filter(Boolean) as string[]);
    const visDesigners = new Set(vis.map((v) => v.designer_id).filter(Boolean) as string[]);
    sellers = allSellers.filter((u) => visSellers.has(u.id));
    designers = allDesigners.filter((u) => visDesigners.has(u.id));
    // GÁN/FILTER: mọi thành viên CÙNG TEAM (kể cả người MỚI chưa có design) + người trong scope + người đã xuất hiện
    // trong design đang thấy (giữ được seller mà designer scope own từng vẽ, dù khác team).
    const allow = new Set<string>([...teamMemberIds, ...scopeIds]);
    assignSellers = allSellers.filter((u) => allow.has(u.id) || visSellers.has(u.id));
    assignDesigners = allDesigners.filter((u) => allow.has(u.id) || visDesigners.has(u.id));
  }
  return NextResponse.json({ ok: true, designs: out, total, page, show, sellers, designers, assignSellers, assignDesigners, scoped: !!scopeIds, otCounts });
}

// Mọi user id CÙNG TEAM (users.team) với người xem — kể cả seller/designer mới chưa có design.
// Admin không giới hạn team → trả []. Cache 60s theo user để không truy vấn mỗi lần load.
const teamMemCache: Record<string, { at: number; ids: string[] }> = {};
async function cachedTeamMemberIds(userId: string, role: string): Promise<string[]> {
  if (role === "admin") return [];
  const c = teamMemCache[userId];
  if (c && Date.now() - c.at < 60_000) return c.ids;
  const { sql: s } = await import("drizzle-orm");
  const rows = (await db.execute(s`
    SELECT id FROM users
    WHERE status = 'active' AND role IN ('seller','designer')
      AND team IS NOT NULL AND team = (SELECT team FROM users WHERE id = ${userId})
  `)).rows as { id: string }[];
  const ids = rows.map((r) => r.id);
  teamMemCache[userId] = { at: Date.now(), ids };
  return ids;
}

// Cache danh sách seller/designer (đổi rất ít) trong 60s → giảm 2 truy vấn DB mỗi lần load lưới.
type RoleUser = { id: string; name: string };
const roleCache: Record<string, { at: number; rows: RoleUser[] }> = {};
async function cachedRoleUsers(role: "seller" | "designer"): Promise<RoleUser[]> {
  const c = roleCache[role];
  if (c && Date.now() - c.at < 60_000) return c.rows;
  const { sql: s } = await import("drizzle-orm");
  const rows = (await db.execute(s`SELECT id, full_name AS name FROM users WHERE role=${role} ORDER BY full_name`)).rows as RoleUser[];
  roleCache[role] = { at: Date.now(), rows };
  return rows;
}

// POST /api/designs — tạo design mới
export async function POST(req: NextRequest) {
  const session = await getSession();
  if (!session) return NextResponse.json({ ok: false }, { status: 401 });
  if ((await levelOf(session, "designs")) < 2) return NextResponse.json({ ok: false, error: "forbidden" }, { status: 403 });

  const b = await req.json().catch(() => null);
  if (!b?.title) return NextResponse.json({ ok: false, error: "title required" }, { status: 400 });

  const [d] = await db.insert(schema.designs).values({
    title: String(b.title).trim(),
    description: b.description,
    points: [1, 2, 3].includes(b.points) ? b.points : 1,
    platform: schema.designs.platform.enumValues.includes(b.platform) ? b.platform : null,
    designerId: session.role === "designer" ? session.sub : b.designerId ?? null,
    sellerId: session.role === "seller" ? session.sub : b.sellerId ?? null,
    personalize: !!b.personalize,
  }).returning();
  return NextResponse.json({ ok: true, design: d });
}
