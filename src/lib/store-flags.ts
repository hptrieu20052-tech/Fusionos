// v763 · CỜ THEO TỪNG STORE, lưu trong stores.kit_profile (jsonb) dưới khoá `listing` — không cần migration mới
// (cột kit_profile có từ MIGRATION_v748_store_kit.sql). Đọc / ghi bằng SQL thô như lib/store-kit.ts.
//   listing.sellerActivate = true  → seller được tự bật Active / đưa về Draft listing CỦA MÌNH trên store này
//                                    (sau khi qua AI policy check — xem api/shopify-products/set-status).
// Thiếu cột (DB chưa chạy migration v748) → coi như tắt, không ném lỗi.
import { db } from "@/lib/db";
import { sql } from "drizzle-orm";

const missing = (e: unknown) => /kit_profile|does not exist|42703|42P01/i.test(String((e as Error)?.message ?? e));

/** Id các store đang bật "seller tự Active". */
export async function sellerActivateStoreIds(): Promise<string[]> {
  try {
    const rs = await db.execute(sql`SELECT id FROM stores WHERE kit_profile->'listing'->>'sellerActivate' = 'true'`);
    return (rs.rows as { id: string }[]).map((r) => String(r.id));
  } catch (e) {
    if (!missing(e)) throw e;
    return [];
  }
}

export async function storeSellerActivate(storeId: string): Promise<boolean> {
  try {
    const rs = await db.execute(sql`SELECT kit_profile->'listing'->>'sellerActivate' AS v FROM stores WHERE id = ${storeId}::uuid`);
    return String((rs.rows[0] as { v?: unknown } | undefined)?.v ?? "") === "true";
  } catch (e) {
    if (!missing(e)) throw e;
    return false;
  }
}

/** Bật / tắt cờ; giữ nguyên mọi khoá khác của kit_profile (profile, applied, checks, published). */
export async function setSellerActivate(storeId: string, on: boolean): Promise<void> {
  const patch = JSON.stringify({ sellerActivate: !!on });
  try {
    await db.execute(sql`
      UPDATE stores
      SET kit_profile = jsonb_set(COALESCE(kit_profile, '{}'::jsonb), '{listing}', COALESCE(kit_profile->'listing', '{}'::jsonb) || ${patch}::jsonb, true)
      WHERE id = ${storeId}::uuid`);
  } catch (e) {
    if (!missing(e)) throw e;
    throw new Error("Database is missing the v748 migration — run MIGRATION_v748_store_kit.sql first");
  }
}
