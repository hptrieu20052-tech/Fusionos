import { NextRequest, NextResponse } from "next/server";
import { db, schema } from "@/lib/db";
import { and, eq, inArray, ne, or, sql } from "drizzle-orm";
import { shopHost, type ShopifyCred } from "@/lib/shopify";
import {
  buildPublicOrder, labelPattern, makeLimiter, matchStore, normOrderRef, normZip, zipMatches,
  type TrackItemRow, type TrackOrderRow, type TrackShipRow, type TrackStore,
} from "@/lib/order-tracking";

export const dynamic = "force-dynamic";

// v759 · GET /api/public/order-tracking?shop=<xxx.myshopify.com | domain>&order=<số đơn>&zip=<ZIP giao hàng>
// PUBLIC (khách trên storefront không có session FUSION — middleware mở /api/public/). Tự bảo vệ:
//   · phải đúng CẢ số đơn lẫn ZIP của địa chỉ giao hàng, và đúng store đang gọi;
//   · sai gì cũng trả cùng một câu "not_found" (không cho biết số đơn có tồn tại hay không);
//   · giới hạn 30 lần / 10 phút mỗi IP;
//   · chỉ trả trạng thái + sản phẩm + mã vận đơn — không tên, địa chỉ, điện thoại, giá.
// CORS "*": không dùng cookie, dữ liệu chỉ lộ cho người biết số đơn + ZIP.

const CORS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
  "Cache-Control": "no-store",
};
const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: CORS });
const allow = makeLimiter(30, 10 * 60 * 1000);

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS });
}

async function shopifyStores(): Promise<TrackStore[]> {
  type Row = { id: string; api_credentials: unknown; store_url: string | null; domain?: string | null };
  let rows: Row[] = [];
  try {
    const rs = await db.execute(sql`SELECT id, api_credentials, store_url, kit_profile->'profile'->>'domain' AS domain FROM stores WHERE marketplace = 'shopify' AND status <> 'deleted'`);
    rows = rs.rows as Row[];
  } catch {
    // Chưa chạy migration v748 (không có cột kit_profile) → chỉ khớp theo xxx.myshopify.com / store_url.
    const rs = await db.execute(sql`SELECT id, api_credentials, store_url FROM stores WHERE marketplace = 'shopify' AND status <> 'deleted'`);
    rows = rs.rows as Row[];
  }
  return rows.map((r) => ({ id: String(r.id), shopDomain: shopHost((r.api_credentials ?? {}) as ShopifyCred), domain: String(r.domain || r.store_url || "") }));
}

export async function GET(req: NextRequest) {
  const ip = (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim() || "unknown";
  if (!allow(ip, Date.now())) return json({ ok: false, error: "rate" }, 429);

  const q = req.nextUrl.searchParams;
  const ref = normOrderRef(q.get("order"));
  const zip = normZip(q.get("zip"));
  if (!ref || zip.length < 3) return json({ ok: false, error: "invalid" });

  try {
    const store = matchStore(await shopifyStores(), q.get("shop"));
    if (!store) return json({ ok: false, error: "not_found" });

    const found = await db.select({
      id: schema.orders.id, externalId: schema.orders.externalId, orderLabel: schema.orders.orderLabel,
      status: schema.orders.status, zip: schema.orders.zip, orderedOn: sql<string>`to_char(${schema.orders.orderedAt}, 'YYYY-MM-DD')`,
    }).from(schema.orders)
      .where(and(
        eq(schema.orders.storeId, store.id),
        ne(schema.orders.status, "trash"),
        or(eq(schema.orders.externalId, ref), sql`coalesce(${schema.orders.orderLabel}, '') ~ ${labelPattern(ref)}`),
      ))
      .limit(12);

    // Chỉ giữ các dòng đúng ZIP. Không dòng nào khớp → coi như không tìm thấy.
    const rows: TrackOrderRow[] = found.filter((r) => zipMatches(zip, r.zip)).map((r) => ({
      id: r.id, externalId: r.externalId, orderLabel: r.orderLabel, status: String(r.status), zip: r.zip, orderedOn: String(r.orderedOn ?? ""),
    }));
    if (!rows.length) return json({ ok: false, error: "not_found" });

    const ids = rows.map((r) => r.id);
    const [ships, items] = await Promise.all([
      db.select({
        orderId: schema.fulfillmentOrders.orderId, status: schema.fulfillmentOrders.status,
        trackingNumber: schema.fulfillmentOrders.trackingNumber, trackingCarrier: schema.fulfillmentOrders.trackingCarrier, trackingUrl: schema.fulfillmentOrders.trackingUrl,
      }).from(schema.fulfillmentOrders).where(inArray(schema.fulfillmentOrders.orderId, ids)),
      db.select({ orderId: schema.orderItems.orderId, qty: schema.orderItems.qty, productTitle: schema.orderItems.productTitle })
        .from(schema.orderItems).where(inArray(schema.orderItems.orderId, ids)),
    ]);
    const order = buildPublicOrder(rows, ships.map((s) => ({ ...s, status: String(s.status) })) as TrackShipRow[], items as TrackItemRow[], ref);
    if (!order) return json({ ok: false, error: "not_found" });
    return json({ ok: true, order });
  } catch {
    return json({ ok: false, error: "unavailable" }, 500);
  }
}
