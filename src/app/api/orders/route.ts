import { NextRequest, NextResponse } from "next/server";
import { db, schema } from "@/lib/db";
import { sql } from "drizzle-orm";
import { getSession } from "@/lib/auth";
import { levelOf, hasRestriction } from "@/lib/rbac";
import { scopeOwnerIds, resolveScope } from "@/lib/scope";
import { fileUrl } from "@/lib/storage";
import { suggestForItems } from "@/lib/design-suggest";
import { storeFeePct, estFee } from "@/lib/fee";

export const dynamic = "force-dynamic";

// GET /api/orders?status=&sellerId=&storeId=&q=&qMode=text|order&from=&to=&page=1&show=20
export async function GET(req: NextRequest) {
  const session = await getSession();
  if (!session) return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });
  if ((await levelOf(session, "orders")) < 1) {
    return NextResponse.json({ ok: false, error: "forbidden: no access to orders" }, { status: 403 });
  }

  const sp = req.nextUrl.searchParams;
  const show = Math.min(Math.max(Number(sp.get("show") ?? 20), 5), 100);
  const page = Math.max(Number(sp.get("page") ?? 1), 1);
  const scopeIds = await scopeOwnerIds(session, "orders");
  const hideCustomer = await hasRestriction(session, "hide_customer_info");

  // Từng điều kiện lọc RỜI (để dựng facet cascade: mỗi dropdown loại chính chiều của nó ra).
  const cScope = scopeIds
    ? sql`o.seller_id IN (${sql.join(scopeIds.map((x) => sql`${x}::uuid`), sql`, `)})`
    : (sp.get("sellerId") ? sql`o.seller_id = ${sp.get("sellerId")}::uuid` : null);
  const cStore = sp.get("storeId") ? sql`o.store_id = ${sp.get("storeId")}::uuid` : null;
  const cPlatform = sp.get("platform") ? sql`o.platform = ${sp.get("platform")}::marketplace` : null;
  // v662 · Mọi điều kiện soi fulfillment_orders phải PHỦ cả đơn bị GỘP ĐẨY (v460): đơn anh em
  // không có bản ghi riêng — nó nằm trong merged_order_ids của bản ghi đơn chính.
  const cFulfiller = sp.get("fulfillerId") ? sql`EXISTS (SELECT 1 FROM fulfillment_orders fo WHERE (fo.order_id = o.id OR (fo.merged_order_ids IS NOT NULL AND fo.merged_order_ids @> jsonb_build_array(o.id::text))) AND fo.fulfiller_id = ${sp.get("fulfillerId")}::uuid)` : null;
  // Lọc theo tình trạng gán design: "assigned" = mọi sản phẩm đã có design; "unassigned" = còn ít nhất 1 sản phẩm thiếu
  const dz = sp.get("design");
  const cDesign = dz === "assigned" ? sql`NOT EXISTS (SELECT 1 FROM order_items oi WHERE oi.order_id = o.id AND oi.design_id IS NULL)`
    : dz === "unassigned" ? sql`EXISTS (SELECT 1 FROM order_items oi WHERE oi.order_id = o.id AND oi.design_id IS NULL)` : null;
  // Lọc DỮ LIỆU FULFILL để chốt sổ: đơn ĐÃ push nhưng còn thiếu tracking / thiếu cost.
  // Tự loại đơn Cancel/Trash — đơn hủy không bao giờ có tracking/cost, chỉ gây nhiễu khi chốt.
  const fd = sp.get("ffdata");
  // Quét TẤT CẢ đơn (trừ Cancel/Trash): đơn chưa có bản ghi fulfill nào cũng tính là thiếu —
  // phủ luôn nhóm fulfill CSV/tay mới chỉ đổi status (điểm mù cũ).
  const cFfData = fd === "no_tracking"
    ? sql`(o.status NOT IN ('cancel','trash') AND (
        NOT EXISTS (SELECT 1 FROM fulfillment_orders fo2 WHERE (fo2.order_id = o.id OR (fo2.merged_order_ids IS NOT NULL AND fo2.merged_order_ids @> jsonb_build_array(o.id::text))))
        OR EXISTS (SELECT 1 FROM fulfillment_orders fo2 WHERE (fo2.order_id = o.id OR (fo2.merged_order_ids IS NOT NULL AND fo2.merged_order_ids @> jsonb_build_array(o.id::text))) AND fo2.tracking_number IS NULL)
      ))`
    : fd === "no_cost"
      ? sql`(o.status NOT IN ('cancel','trash') AND (
          NOT EXISTS (SELECT 1 FROM fulfillment_orders fo2 WHERE (fo2.order_id = o.id OR (fo2.merged_order_ids IS NOT NULL AND fo2.merged_order_ids @> jsonb_build_array(o.id::text))))
          OR EXISTS (SELECT 1 FROM fulfillment_orders fo2 WHERE (fo2.order_id = o.id OR (fo2.merged_order_ids IS NOT NULL AND fo2.merged_order_ids @> jsonb_build_array(o.id::text))) AND coalesce(fo2.cost, 0) = 0)
        ))`
      : null;
  const q = sp.get("q")?.trim();
  const like = "%" + (q ?? "") + "%";
  const cQ = q ? sql`(
      o.external_id ILIKE ${like}
      OR coalesce(o.order_label,'') ILIKE ${like}
      OR (coalesce(o.buyer_first,'') || ' ' || coalesce(o.buyer_last,'')) ILIKE ${like}
      OR EXISTS (SELECT 1 FROM order_items x WHERE x.order_id = o.id AND x.product_title ILIKE ${like})
    )` : null;
  const cFrom = sp.get("from") ? sql`o.ordered_at::date >= ${sp.get("from")}::date` : null;
  const cTo = sp.get("to") ? sql`o.ordered_at::date <= ${sp.get("to")}::date` : null;

  const whereOf = (list: (ReturnType<typeof sql> | null)[]) => {
    const f = list.filter(Boolean) as ReturnType<typeof sql>[];
    return f.length ? f.reduce((a, c) => sql`${a} AND ${c}`) : sql`TRUE`;
  };
  const conds = [cScope, cStore, cPlatform, cFulfiller, cDesign, cFfData, cQ, cFrom, cTo].filter(Boolean) as ReturnType<typeof sql>[];
  // Điều kiện KHÔNG gồm status → dùng cho đếm pill (mỗi tab đếm trong cùng bộ lọc hiện tại)
  const baseWhere = conds.length ? conds.reduce((a, c) => sql`${a} AND ${c}`) : sql`TRUE`;

  const status = sp.get("status");
  const listConds = [...conds];
  if (status && (schema.orders.status.enumValues as readonly string[]).includes(status)) listConds.push(sql`o.status = ${status}::order_status`);
  const where = listConds.length ? listConds.reduce((a, c) => sql`${a} AND ${c}`) : sql`TRUE`;

  // v751 · danh sách store (ô chọn store) bỏ store đã xoá mềm. Bộ lọc theo ĐƠN (filterStores bên dưới) giữ nguyên:
  // store đã xoá mà còn đơn cũ thì vẫn lọc được đơn của nó.
  const storeFilter = scopeIds
    ? sql` WHERE status <> 'deleted' AND seller_id IN (${sql.join(scopeIds.map((x) => sql`${x}::uuid`), sql`, `)})`
    : sql` WHERE status <> 'deleted'`;
  const EMPTY = Promise.resolve({ rows: [] as Record<string, unknown>[] });

  // ĐỢT 1 — mọi truy vấn KHÔNG phụ thuộc danh sách đơn chạy SONG SONG (bỏ waterfall, gồm cả 3 facet cascade).
  // v771 · ô lọc Seller chỉ liệt kê seller CÓ ĐƠN trong bộ lọc hiện tại (khoảng ngày, store, kênh, supplier, design, ô
  // tìm) — cùng luật "mỗi ô loại chính chiều của nó ra" với Store / Channel / Supplier. Trước đây liệt kê mọi tài khoản
  // seller, kể cả tài khoản đã nghỉ và không có đơn nào → chọn vào chỉ ra trang trống. Seller đang được chọn luôn có
  // trong danh sách (để ô chọn không tự nhảy về "All" khi đổi khoảng ngày).
  const selSeller = !scopeIds && sp.get("sellerId") ? String(sp.get("sellerId")) : "";
  const [totalR, rows, countRows, sellersR, storesRR, fulfillersRR, filterStoresR, filterFulfillersR, filterMktR, designersR, filterSellersR] = await Promise.all([
    db.execute(sql`SELECT count(*)::int t FROM orders o WHERE ${where}`),
    db.execute(sql`
      SELECT o.*, u.full_name AS seller_name, u.team AS seller_team, s.name AS store_name
      FROM orders o LEFT JOIN users u ON u.id = o.seller_id LEFT JOIN stores s ON s.id = o.store_id
      WHERE ${where} ORDER BY o.ordered_at DESC LIMIT ${show} OFFSET ${(page - 1) * show}`),
    db.execute(sql`SELECT o.status, count(*)::int c FROM orders o WHERE ${baseWhere} GROUP BY o.status`),
    // v771 · danh sách seller cho hộp Create order / Import: chỉ tài khoản đang hoạt động (không gán đơn mới cho người đã nghỉ).
    scopeIds ? EMPTY : db.execute(sql`SELECT id, full_name AS name FROM users WHERE role='seller' AND status='active' ORDER BY full_name`),
    db.execute(sql`SELECT id, name, marketplace FROM stores${storeFilter} ORDER BY name`),
    db.execute(sql`SELECT id, name FROM fulfillers ORDER BY name`),
    db.execute(sql`SELECT DISTINCT s.id, s.name, s.marketplace FROM orders o JOIN stores s ON s.id = o.store_id WHERE ${whereOf([cScope, cPlatform, cFulfiller, cDesign, cQ, cFrom, cTo])} ORDER BY s.name`),
    db.execute(sql`SELECT DISTINCT f.id, f.name FROM orders o JOIN fulfillment_orders fo ON (fo.order_id = o.id OR (fo.merged_order_ids IS NOT NULL AND fo.merged_order_ids @> jsonb_build_array(o.id::text))) JOIN fulfillers f ON f.id = fo.fulfiller_id WHERE ${whereOf([cScope, cStore, cPlatform, cDesign, cQ, cFrom, cTo])} ORDER BY f.name`),
    db.execute(sql`SELECT DISTINCT o.platform::text AS platform FROM orders o WHERE ${whereOf([cScope, cStore, cFulfiller, cDesign, cQ, cFrom, cTo])} AND o.platform IS NOT NULL ORDER BY o.platform::text`),
    db.execute(sql`SELECT id, full_name AS name, team FROM users WHERE role='designer' AND status='active' AND telegram_chat_id IS NOT NULL AND team IS NOT NULL ORDER BY full_name`),
    scopeIds ? EMPTY : db.execute(sql`
      SELECT u.id, u.full_name AS name FROM users u
      WHERE u.id IN (SELECT DISTINCT o.seller_id FROM orders o WHERE ${whereOf([cStore, cPlatform, cFulfiller, cDesign, cQ, cFrom, cTo])} AND o.seller_id IS NOT NULL)
        ${selSeller ? sql`OR u.id = ${selSeller}::uuid` : sql``}
      ORDER BY u.full_name`),
  ]);
  const total = (totalR.rows[0] as { t: number }).t;
  const orders = rows.rows as Record<string, unknown>[];
  const ids = orders.map((o) => o.id as string);
  const counts: Record<string, number> = {};
  for (const r of countRows.rows as { status: string; c: number }[]) counts[r.status] = r.c;
  const sellers = sellersR.rows, storesR = storesRR.rows, fulfillersR = fulfillersRR.rows;
  const filterStores = filterStoresR.rows, filterFulfillers = filterFulfillersR.rows, filterMarketplaces = filterMktR.rows, designers = designersR.rows;
  const filterSellers = filterSellersR.rows;

  // ĐỢT 2 — items phụ thuộc danh sách đơn (ids)
  const items = ids.length ? (await db.execute(sql`
    SELECT i.*, d.sku_code AS design_sku, d.title AS design_title, df.thumb_key AS design_thumb
    FROM order_items i
    LEFT JOIN designs d ON d.id = i.design_id
    LEFT JOIN LATERAL (SELECT thumb_key FROM design_files WHERE design_id = d.id AND thumb_key IS NOT NULL LIMIT 1) df ON TRUE
    WHERE i.order_id IN (${sql.join(ids.map((x) => sql`${x}::uuid`), sql`, `)})
  `)).rows as Record<string, unknown>[] : [];

  // ĐỢT 3 — file design (các mặt) + gợi ý design chạy SONG SONG (đều phụ thuộc items)
  const dIds = Array.from(new Set(items.map((i) => i.design_id).filter(Boolean))) as string[];
  const need = items.filter((i) => !i.design_id);
  const [frRes, suggestMap] = await Promise.all([
    dIds.length ? db.execute(sql`SELECT design_id, kind, thumb_key, preview_key, storage_key FROM design_files WHERE design_id IN (${sql.join(dIds.map((x) => sql`${x}::uuid`), sql`, `)})`) : EMPTY,
    suggestForItems(need as never[]),
  ]);
  const KIND_ORDER: Record<string, number> = { design_front: 0, design_back: 1, mockup: 2, video: 3 };
  const KIND_LABEL: Record<string, string> = { design_front: "Front", design_back: "Back", mockup: "Mockup", video: "Video" };
  const sidesMap: Record<string, { kind: string; label: string; thumb: string | null; original: string | null }[]> = {};
  for (const r of frRes.rows as { design_id: string; kind: string; thumb_key: string | null; preview_key: string | null; storage_key: string | null }[]) {
    (sidesMap[r.design_id] ??= []).push({ kind: r.kind, label: KIND_LABEL[r.kind] ?? r.kind, thumb: fileUrl(r.thumb_key ?? r.preview_key), original: fileUrl(r.storage_key) });
  }
  for (const k of Object.keys(sidesMap)) sidesMap[k].sort((a, b) => (KIND_ORDER[a.kind] ?? 9) - (KIND_ORDER[b.kind] ?? 9));

  const out = orders.map((o) => ({
    ...o,
    ...(hideCustomer ? { buyer_first: "***", buyer_last: "***", addr1: "***", addr2: null, city: "***", zip: "***" } : {}),
    items: items.filter((i) => i.order_id === o.id).map((i) => ({
      ...i,
      designThumb: fileUrl(i.design_thumb as string | null),
      designSides: i.design_id ? (sidesMap[i.design_id as string] ?? []) : [],
      mockupUrl: fileUrl(i.mockup_key as string | null),
      imageUrl: (i.image_url as string | null) ?? null,
      productUrl: (i.product_url as string | null) ?? null,
      variant: (i.variant as string | null) ?? null,
      files: Array.isArray(i.buyer_files) ? (i.buyer_files as { name: string; url: string }[]) : [],
      ...(i.design_id ? { suggests: [], custom: false, baseDesign: null }
                      : (suggestMap.get(i.id as string) ?? { suggests: [], custom: false, baseDesign: null })),
    })),
  }));
  return NextResponse.json({ ok: true, total, page, show, counts, sellers, stores: storesR, fulfillers: fulfillersR, designers, filterStores, filterFulfillers, filterMarketplaces, filterSellers, orders: out });
}

// POST /api/orders — tạo đơn tay
export async function POST(req: NextRequest) {
  const session = await getSession();
  if (!session) return NextResponse.json({ ok: false }, { status: 401 });
  if ((await levelOf(session, "orders")) < 2) return NextResponse.json({ ok: false, error: "forbidden" }, { status: 403 });

  const b = await req.json().catch(() => null);
  if (!b || !Array.isArray(b.items) || !b.items.length || !b.items.every((i: { productTitle?: string }) => i.productTitle)) {
    return NextResponse.json({ ok: false, error: "need at least 1 named product" }, { status: 400 });
  }
  const platform = (schema.orders.platform.enumValues as readonly string[]).includes(b.platform) ? b.platform : "etsy";
  const externalId = String(b.externalId ?? "").trim() || `MANUAL-${Date.now()}`;

  const scope = await resolveScope(session, "orders");
  const sellerId = scope === "all" ? (b.sellerId || null) : session.sub;

  // Nhập tay mà để trống phí → ước tính theo % của shop (đánh dấu "Fee (est.)"); nhập số → phí THẬT.
  const manualTotal = Number(b.total ?? 0);
  const manualFee = Number(b.platformFee ?? 0);
  const mFeePct = manualFee > 0 ? 0 : await storeFeePct(b.storeId || null);
  const [order] = await db.insert(schema.orders).values({
    externalId, platform: platform as never,
    storeId: b.storeId || null, sellerId,
    status: "new", source: "manual",
    buyerFirst: b.buyerFirst ?? null, buyerLast: b.buyerLast ?? null,
    addr1: b.addr1 ?? null, addr2: b.addr2 ?? null, city: b.city ?? null,
    state: b.state ?? null, zip: b.zip ?? null, country: b.country || "United States",
    total: manualTotal.toFixed(2), platformFee: manualFee > 0 ? manualFee.toFixed(2) : estFee(manualTotal, mFeePct),
    feeEstimated: !(manualFee > 0) && mFeePct > 0,
    orderedAt: new Date(),
  }).returning();

  for (const it of b.items as { productTitle: string; internalSku?: string; qty?: number; unitPrice?: number }[]) {
    await db.insert(schema.orderItems).values({
      orderId: order.id, productTitle: String(it.productTitle).trim(),
      internalSku: it.internalSku?.trim() || null,
      qty: Number.isInteger(it.qty) && it.qty! >= 1 ? it.qty! : 1,
      unitPrice: String(Number(it.unitPrice ?? 0).toFixed(2)),
    });
  }
  return NextResponse.json({ ok: true, order });
}
