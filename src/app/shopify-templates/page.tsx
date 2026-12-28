import { getSession } from "@/lib/auth";
import { levelOf } from "@/lib/rbac";
import { db, schema } from "@/lib/db";
import { and, asc, eq, inArray, ne, or } from "drizzle-orm";
import { storeOwnerScopeIds, sharedStoreIds } from "@/lib/scope";
import ShopifyTemplatesClient from "./templates-client";

export const dynamic = "force-dynamic";

export default async function ShopifyTemplatesPage() {
  const session = await getSession();
  if (!session) return <div className="panel empty">You don&apos;t have permission to view Templates.</div>;
  const lvl = await levelOf(session, "products");
  if (lvl < 2) return <div className="panel empty">You don&apos;t have permission to manage Templates.</div>;

  const scopeIds = await storeOwnerScopeIds(session);
  // v751 · store đã xoá mềm (status='deleted') không được hiện trong ô chọn / bộ lọc store.
  const notDeleted = ne(schema.stores.status, "deleted" as never);
  // v755 · kèm store được SHARE (store_members) — seller list chung store cần thấy template của store đó
  // (API /api/shopify-templates vốn đã cho; trước đây chỉ thiếu ở ô chọn store này).
  const shared = await sharedStoreIds(scopeIds);
  const where = scopeIds
    ? and(eq(schema.stores.marketplace, "shopify"), or(
        inArray(schema.stores.sellerId, scopeIds),
        ...(shared.length ? [inArray(schema.stores.id, shared)] : []),
      ))
    : eq(schema.stores.marketplace, "shopify");
  const stores = await db.select({ id: schema.stores.id, name: schema.stores.name })
    .from(schema.stores).where(and(where, notDeleted)).orderBy(asc(schema.stores.name));

  return <ShopifyTemplatesClient stores={stores} />;
}
