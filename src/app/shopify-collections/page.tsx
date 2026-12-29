import { getSession } from "@/lib/auth";
import { levelOf } from "@/lib/rbac";
import { db, schema } from "@/lib/db";
import { and, asc, eq, inArray, ne, or } from "drizzle-orm";
import { storeOwnerScopeIds, sharedStoreIds } from "@/lib/scope";
import ShopifyCollectionsClient from "./collections-client";

export const dynamic = "force-dynamic";

// v761 · Manage Collections · Shopify — xem / tạo / xoá collection, thêm bớt listing ngay trong FUSION.
// Quyền: module products (1 = xem, 2 = sửa). Seller chỉ thấy store CỦA MÌNH và store được share.
export default async function ShopifyCollectionsPage() {
  const session = await getSession();
  if (!session) return <div className="panel empty">You don&apos;t have permission to view Collections.</div>;
  const lvl = await levelOf(session, "products");
  if (lvl < 1) return <div className="panel empty">You don&apos;t have permission to view Collections.</div>;

  const scopeIds = await storeOwnerScopeIds(session);
  const notDeleted = ne(schema.stores.status, "deleted" as never);
  const shared = await sharedStoreIds(scopeIds);
  const where = scopeIds
    ? and(eq(schema.stores.marketplace, "shopify"), or(
        inArray(schema.stores.sellerId, scopeIds),
        ...(shared.length ? [inArray(schema.stores.id, shared)] : []),
      ))
    : eq(schema.stores.marketplace, "shopify");
  const stores = await db.select({ id: schema.stores.id, name: schema.stores.name })
    .from(schema.stores).where(and(where, notDeleted)).orderBy(asc(schema.stores.name));

  return <ShopifyCollectionsClient stores={stores} />;
}
