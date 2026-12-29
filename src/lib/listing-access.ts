// v761 · Quyền trên TỪNG LISTING Shopify — gom về một chỗ cho các route mới (Copy listing, Manage Collections).
// Luật giữ nguyên từ v567 / v631 ("của ai người đó thấy"):
//   - admin, hoặc role không bị giới hạn store (scopeIds = null): thấy và sửa mọi listing.
//   - CHỦ store (stores.seller_id): thấy và sửa mọi listing của store mình.
//   - seller được share store: chỉ listing MÌNH tạo (created_by), hoặc listing chưa gán chủ mà listing Etsy gốc là của mình.
//   - role khác bị giới hạn store: thêm listing do admin tạo / chưa rõ chủ (chỉ XEM).
import { db, schema } from "@/lib/db";
import { eq, or } from "drizzle-orm";

/** Chủ listing theo CHUỖI ETSY (như webhook đơn v597 và GET /api/shopify-products v631). */
export async function etsyChainOwner(etsyPid: string | null | undefined, gid: string | null | undefined): Promise<string | null> {
  try {
    if (!etsyPid && !gid) return null;
    const conds = [
      ...(etsyPid ? [eq(schema.etsyProducts.id, etsyPid)] : []),
      ...(gid ? [eq(schema.etsyProducts.shopifyProductId, gid)] : []),
    ];
    const [e] = await db.select({ sellerId: schema.stores.sellerId }).from(schema.etsyProducts)
      .leftJoin(schema.stores, eq(schema.stores.id, schema.etsyProducts.storeId))
      .where(conds.length > 1 ? or(...conds) : conds[0]).limit(1);
    return e?.sellerId ?? null;
  } catch { return null; }
}

export type ListingViewer = { userId: string; role: string; scopeIds: string[] | null; admins: string[] };
export type ListingRef = { storeSellerId: string | null | undefined; createdBy: string | null | undefined };

/** Người này có được SỬA listing không (hàm thuần; chưa xét chuỗi Etsy). */
export function canEditListing(v: ListingViewer, r: ListingRef): boolean {
  if (v.role === "admin" || !v.scopeIds) return true;
  return r.storeSellerId === v.userId || (!!r.createdBy && r.createdBy === v.userId);
}

/** Người này có được THẤY listing không (hàm thuần; chưa xét chuỗi Etsy). */
export function canSeeListing(v: ListingViewer, r: ListingRef): boolean {
  if (canEditListing(v, r)) return true;
  if (v.role === "seller") return false;
  return !r.createdBy || v.admins.indexOf(r.createdBy) >= 0;
}
