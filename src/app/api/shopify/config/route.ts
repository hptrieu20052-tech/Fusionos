import { NextRequest, NextResponse } from "next/server";
import { db, schema } from "@/lib/db";
import { eq } from "drizzle-orm";
import { getSession } from "@/lib/auth";
import { levelOf } from "@/lib/rbac";
import { normalizeShopDomain } from "@/lib/shopify";

export const dynamic = "force-dynamic";

/**
 * POST /api/shopify/config  { storeId, shopDomain, clientId, clientSecret }
 * Lưu credentials app Dev Dashboard vào stores.api_credentials, đặt connect_method = 'api'.
 * KHÔNG cần chạy SQL tay nữa. clientSecret để trống = giữ nguyên cũ.
 */
export async function POST(req: NextRequest) {
  const session = await getSession();
  if (!session) return NextResponse.json({ ok: false }, { status: 401 });
  if ((await levelOf(session, "stores")) < 2) return NextResponse.json({ ok: false, error: "forbidden" }, { status: 403 });

  const b = await req.json().catch(() => null);
  const storeId = String(b?.storeId ?? "").trim();
  if (!storeId) return NextResponse.json({ ok: false, error: "missing storeId" }, { status: 400 });

  const [s] = await db.select().from(schema.stores).where(eq(schema.stores.id, storeId)).limit(1);
  if (!s) return NextResponse.json({ ok: false, error: "store not found" }, { status: 404 });
  if (s.marketplace !== "shopify") return NextResponse.json({ ok: false, error: "not a Shopify store" }, { status: 400 });

  // v763 · cấu hình API app của store Shopify: seller không đổi (kể cả seller đứng tên chủ store) — việc của admin.
  if (session.role === "seller") {
    return NextResponse.json({ ok: false, error: "forbidden: sellers cannot change a Shopify store's API settings — ask an admin" }, { status: 403 });
  }

  // v749 · Chuẩn hoá shopDomain: nhận cả link admin (admin.shopify.com/store/xxx) lẫn handle trần → xxx.myshopify.com.
  // Domain riêng (talewix.com) thì TỪ CHỐI ngay: Admin API + webhook chỉ khớp theo domain .myshopify.com.
  const shopDomain = normalizeShopDomain(b?.shopDomain);
  if (shopDomain && !/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(shopDomain)) {
    return NextResponse.json({ ok: false, error: `"${shopDomain}" is not a .myshopify.com domain. Paste the store's admin link (admin.shopify.com/store/…) or the xxx.myshopify.com domain from Shopify → Settings → Domains.` }, { status: 400 });
  }
  const clientId = String(b?.clientId ?? "").trim();
  const clientSecret = String(b?.clientSecret ?? "").trim();

  const cur = (s.apiCredentials ?? {}) as Record<string, string>;
  const merged = { ...cur };
  if (shopDomain) merged.shopDomain = shopDomain; else delete merged.shopDomain;
  if (clientId) merged.clientId = clientId; else delete merged.clientId;
  if (clientSecret) merged.clientSecret = clientSecret; // để trống = giữ nguyên secret cũ

  await db.update(schema.stores)
    .set({ apiCredentials: merged, connectMethod: "api" })
    .where(eq(schema.stores.id, storeId));

  // Trả domain đã chuẩn hoá để ô nhập hiện đúng thứ vừa lưu.
  return NextResponse.json({ ok: true, shopDomain: merged.shopDomain ?? "" });
}
