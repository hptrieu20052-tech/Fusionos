import { NextRequest, NextResponse } from "next/server";
import { db, schema } from "@/lib/db";
import { eq } from "drizzle-orm";
import { getSession } from "@/lib/auth";
import { levelOf } from "@/lib/rbac";
import { shopifyApi, shopHost, type ShopifyCred } from "@/lib/shopify";

export const dynamic = "force-dynamic";

/**
 * POST /api/shopify/check  { storeId }
 * Test kết nối: đổi token client_credentials + GET shop.json → trả tên shop, domain thật.
 * Dùng để xác nhận shopDomain/clientId/clientSecret nhập đúng trước khi đăng ký webhook.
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

  const cred = (s.apiCredentials ?? {}) as ShopifyCred;
  if (!shopHost(cred) || !(cred.adminToken || (cred.clientId && cred.clientSecret))) {
    return NextResponse.json({ ok: false, error: "Chưa nhập đủ Shop domain + Client ID + Client Secret" }, { status: 400 });
  }

  try {
    const r = await shopifyApi(cred, "shop.json");
    const shop = (r.shop ?? {}) as Record<string, unknown>;
    return NextResponse.json({
      ok: true,
      shopName: String(shop.name ?? ""),
      myshopifyDomain: String(shop.myshopify_domain ?? ""),
      email: String(shop.email ?? ""),
      currency: String(shop.currency ?? ""),
    });
  } catch (e) {
    const msg = String((e as Error)?.message ?? e);
    // v749 · Lỗi lúc XIN TOKEN đã được lib giải thích đúng nguyên nhân ("Shopify token HTTP …") → không gắn thêm
    // gợi ý (trước đây mọi 401/403 đều bị gán "Sai Client Secret…", kể cả khi sai domain hay bị chống bot chặn).
    // Chỉ gợi ý cho lỗi của chính lệnh shop.json ("Shopify HTTP …").
    let hint = "";
    if (/^Shopify HTTP 404/.test(msg)) hint = " — Shop domain looks wrong. Use xxx.myshopify.com from Shopify → Settings → Domains.";
    else if (/^Shopify HTTP (401|403)/.test(msg)) hint = " — The app is missing an access scope, or its new version is not approved in the store admin yet.";
    return NextResponse.json({ ok: false, error: msg.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").slice(0, 320) + hint }, { status: 200 });
  }
}
