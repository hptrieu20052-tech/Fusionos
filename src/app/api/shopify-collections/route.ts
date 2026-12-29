import { NextRequest, NextResponse } from "next/server";
import { db, schema } from "@/lib/db";
import { and, eq, inArray, isNotNull } from "drizzle-orm";
import { getSession, type Session } from "@/lib/auth";
import { levelOf } from "@/lib/rbac";
import { storeOwnerScopeIds, sharedStoreIds, adminUserIds, storeInScope } from "@/lib/scope";
import { shopHost, type ShopifyCred } from "@/lib/shopify";
import { listPublications, publishToPublications, collectionAddProducts, collectionRemoveProducts } from "@/lib/shopify-bulk";
import { createCollection } from "@/lib/store-clone";
import { cleanCollectionTitle, collectionUrl, deleteShopCollection, inCollection, listShopCollections, originOf, patchCollections, readPrimaryOrigin, readShopCollection } from "@/lib/shopify-collections";
import { canEditListing, canSeeListing, type ListingViewer } from "@/lib/listing-access";
import { descriptionToHtml } from "@/lib/shopify-draft";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const UUID = /^[0-9a-f-]{36}$/i;
const COLL_GID = /^gid:\/\/shopify\/Collection\/\d+$/;
const short = (e: unknown) => String((e as Error)?.message ?? e).slice(0, 240);
const bad = (error: string, status = 400) => NextResponse.json({ ok: false, error }, { status });

/**
 * v761 · Manage Collections · Shopify
 *   GET  ?storeId=                    → collection của store (đọc thẳng từ Shopify)
 *   GET  ?storeId=&collectionId=      → sản phẩm trong collection + listing còn thêm vào được
 *        (mỗi collection / sản phẩm kèm link cho khách để seller copy gắn vào bài đăng)
 *   POST { storeId, action: "create", title, description? }      → tạo collection THỦ CÔNG, đăng lên Online Store
 *   POST { storeId, action: "delete", collectionId }             → xoá collection (không hoàn tác)
 *   POST { storeId, action: "add" | "remove", collectionId, productIds }   → thêm / gỡ listing (id local)
 *
 * QUYỀN ("seller gắn với store nào thì chỉ thấy của store đấy"):
 *   - Store phải là store Shopify của mình hoặc được share (store_members). Store khác → 403.
 *   - Xem: module products mức 1; ghi: mức 2.
 *   - Tạo collection: mọi người có quyền ghi trên store.
 *   - XOÁ collection: admin, role không giới hạn store, hoặc CHỦ store — seller được share không xoá được
 *     (menu và trang chủ của cả store trỏ vào collection).
 *   - Thêm / gỡ listing: chỉ listing người đó SỬA được (seller được share: listing mình tạo).
 *   - Danh sách sản phẩm: seller được share chỉ thấy listing của mình; phần còn lại báo bằng một con số.
 */
type Ctx = { session: Session; store: typeof schema.stores.$inferSelect; cred: ShopifyCred; viewer: ListingViewer; level: number; isOwner: boolean; canDelete: boolean };

async function context(storeId: string): Promise<Ctx | NextResponse> {
  const session = await getSession();
  if (!session) return bad("forbidden", 403);
  const level = await levelOf(session, "products");
  if (level < 1) return bad("forbidden", 403);
  if (!UUID.test(storeId)) return bad("storeId required");
  const [store] = await db.select().from(schema.stores).where(eq(schema.stores.id, storeId)).limit(1);
  if (!store || store.marketplace !== "shopify" || (store.status as string) === "deleted") return bad("store is not a Shopify store");
  const scopeIds = await storeOwnerScopeIds(session);
  if (!storeInScope(scopeIds, await sharedStoreIds(scopeIds), store.sellerId, store.id)) return bad("forbidden: this store is not assigned to you", 403);
  const cred = (store.apiCredentials ?? {}) as ShopifyCred;
  if (!shopHost(cred) || !(cred.adminToken || (cred.clientId && cred.clientSecret))) return bad("This store has no Shopify API connected — connect it in Stores first");
  const unrestricted = session.role === "admin" || !scopeIds;
  const isOwner = !!store.sellerId && store.sellerId === session.sub;
  const viewer: ListingViewer = { userId: session.sub, role: session.role as string, scopeIds, admins: unrestricted ? [] : await adminUserIds() };
  return { session, store, cred, viewer, level, isOwner, canDelete: level >= 2 && (unrestricted || isOwner) };
}

async function onlineStoreId(cred: ShopifyCred): Promise<string | null> {
  try {
    const list = await listPublications(cred);
    const os = list.filter((x) => x.name.trim().toLowerCase() === "online store")[0];
    return os ? os.id : null;
  } catch { return null; }
}

/**
 * Gốc link cho khách (để seller copy link gắn bài đăng): domain chính Shopify đang dùng → domain trong link sản phẩm
 * đã lưu → xxx.myshopify.com (vẫn mở được, Shopify tự chuyển về domain chính).
 */
async function publicBase(storeId: string, cred: ShopifyCred): Promise<string> {
  const primary = await readPrimaryOrigin(cred);
  if (primary) return primary;
  try {
    const [r] = await db.select({ u: schema.shopifyProducts.onlineStoreUrl }).from(schema.shopifyProducts)
      .where(and(eq(schema.shopifyProducts.storeId, storeId), isNotNull(schema.shopifyProducts.onlineStoreUrl))).limit(1);
    const o = originOf(r?.u);
    if (o) return o;
  } catch { /* bỏ qua — dùng myshopify */ }
  const host = shopHost(cred);
  return host ? `https://${host}` : "";
}

type LocalRow = { id: string; title: string; gid: string; status: string; images: unknown; createdBy: string | null; collections: unknown; onlineStoreUrl: string | null };
async function localRows(storeId: string): Promise<LocalRow[]> {
  return await db.select({
    id: schema.shopifyProducts.id, title: schema.shopifyProducts.title, gid: schema.shopifyProducts.shopifyProductId,
    status: schema.shopifyProducts.status, images: schema.shopifyProducts.images, createdBy: schema.shopifyProducts.createdBy,
    collections: schema.shopifyProducts.collections, onlineStoreUrl: schema.shopifyProducts.onlineStoreUrl,
  }).from(schema.shopifyProducts).where(eq(schema.shopifyProducts.storeId, storeId)) as LocalRow[];
}
const thumbOf = (images: unknown): string | null => {
  const list = (Array.isArray(images) ? images : []) as { src?: string; position?: number }[];
  let best: { src?: string; position?: number } | null = null;
  for (let i = 0; i < list.length; i++) if (list[i]?.src && (!best || (list[i].position ?? 99) < (best.position ?? 99))) best = list[i];
  return best?.src ? String(best.src) : null;
};

export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  const c = await context(String(sp.get("storeId") ?? ""));
  if (c instanceof NextResponse) return c;
  const collectionId = String(sp.get("collectionId") ?? "");
  const base = await publicBase(c.store.id, c.cred);

  if (!collectionId) {
    try {
      const pub = await onlineStoreId(c.cred);
      const list = await listShopCollections(c.cred, pub);
      return NextResponse.json({
        ok: true, store: { id: c.store.id, name: c.store.name }, canEdit: c.level >= 2, canDelete: c.canDelete,
        collections: list.map((x) => ({ ...x, url: collectionUrl(base, x.handle) })),
      });
    } catch (e) { return bad("Shopify: " + short(e), 502); }
  }

  if (!COLL_GID.test(collectionId)) return bad("collectionId is not valid");
  let col: Awaited<ReturnType<typeof readShopCollection>>;
  try { col = await readShopCollection(c.cred, collectionId); }
  catch (e) { return bad("Shopify: " + short(e), 502); }
  if (!col) return bad("This collection no longer exists on Shopify", 404);

  const rows = await localRows(c.store.id);
  const byGid: Record<string, LocalRow> = {};
  for (let i = 0; i < rows.length; i++) if (rows[i].gid) byGid[rows[i].gid] = rows[i];
  const ownerIds = Array.from(new Set(rows.map((r) => r.createdBy).filter(Boolean))) as string[];
  const owners = ownerIds.length ? await db.select({ id: schema.users.id, name: schema.users.fullName }).from(schema.users).where(inArray(schema.users.id, ownerIds)) : [];
  const ownerName: Record<string, string> = {};
  for (let i = 0; i < owners.length; i++) ownerName[owners[i].id] = owners[i].name;
  const unrestricted = c.viewer.role === "admin" || !c.viewer.scopeIds || c.isOwner;
  const manual = col.kind === "manual";

  const inGids: Record<string, boolean> = {};
  let hidden = 0;
  const products: { localId: string | null; gid: string; title: string; status: string; thumb: string | null; owner: string | null; url: string | null; canRemove: boolean }[] = [];
  for (let i = 0; i < col.products.length; i++) {
    const sp2 = col.products[i];
    inGids[sp2.gid] = true;
    const r = byGid[sp2.gid];
    const ref = r ? { storeSellerId: c.store.sellerId, createdBy: r.createdBy } : null;
    if (r && ref && canSeeListing(c.viewer, ref)) {
      products.push({
        localId: r.id, gid: sp2.gid, title: r.title || sp2.title, status: sp2.status || r.status, thumb: thumbOf(r.images),
        owner: r.createdBy ? (ownerName[r.createdBy] ?? null) : null, url: r.onlineStoreUrl ?? null,
        canRemove: manual && c.level >= 2 && canEditListing(c.viewer, ref),
      });
    } else if (!r && unrestricted) {
      // Có trên Shopify nhưng chưa có trong FUSION (chưa Sync) — chỉ người quản lý cả store mới thấy dòng này.
      products.push({ localId: null, gid: sp2.gid, title: sp2.title, status: sp2.status, thumb: null, owner: null, url: null, canRemove: false });
    } else hidden++;
  }
  // Listing còn thêm vào được: đã lên Shopify, người này sửa được, chưa nằm trong collection.
  const candidates = manual && c.level >= 2
    ? rows.filter((r) => r.gid && !inGids[r.gid] && canEditListing(c.viewer, { storeSellerId: c.store.sellerId, createdBy: r.createdBy }))
        .map((r) => ({ id: r.id, title: r.title, status: r.status, thumb: thumbOf(r.images), owner: r.createdBy ? (ownerName[r.createdBy] ?? null) : null }))
        .sort((a, b) => (a.title.toLowerCase() < b.title.toLowerCase() ? -1 : a.title.toLowerCase() > b.title.toLowerCase() ? 1 : 0))
    : [];
  const notPushed = manual && c.level >= 2
    ? rows.filter((r) => !r.gid && canEditListing(c.viewer, { storeSellerId: c.store.sellerId, createdBy: r.createdBy })).length
    : 0;

  return NextResponse.json({
    ok: true,
    collection: { id: col.id, title: col.title, handle: col.handle, kind: col.kind, url: collectionUrl(base, col.handle) },
    products, hidden, more: col.more, candidates, notPushed,
    canEdit: c.level >= 2, canDelete: c.canDelete,
  });
}

export async function POST(req: NextRequest) {
  const b = await req.json().catch(() => null);
  const c = await context(String(b?.storeId ?? ""));
  if (c instanceof NextResponse) return c;
  if (c.level < 2) return bad("forbidden", 403);
  const action = String(b?.action ?? "");

  if (action === "create") {
    const title = cleanCollectionTitle(b?.title);
    if (!title) return bad("Title is required");
    try {
      const pub = await onlineStoreId(c.cred);
      const existing = await listShopCollections(c.cred, null);
      const same = existing.filter((x) => x.title.trim().toLowerCase() === title.toLowerCase())[0];
      if (same) return bad(`A collection named "${same.title}" already exists on ${c.store.name}`, 409);
      const html = descriptionToHtml(b?.description);
      const made = await createCollection(c.cred, html ? { title, descriptionHtml: html } : { title });
      let published = false; let note = "";
      if (pub) {
        try { await publishToPublications(c.cred, made.id, [pub]); published = true; }
        catch (e) { note = "Created, but not published to the Online Store: " + short(e); }
      } else note = "Created, but the Online Store channel was not found — publish it in Shopify";
      return NextResponse.json({ ok: true, id: made.id, handle: made.handle, title, published, note });
    } catch (e) { return bad("Shopify: " + short(e), 502); }
  }

  const collectionId = String(b?.collectionId ?? "");
  if (!COLL_GID.test(collectionId)) return bad("collectionId is not valid");

  if (action === "delete") {
    if (!c.canDelete) return bad("forbidden: only an admin or the store owner can delete a collection", 403);
    try { await deleteShopCollection(c.cred, collectionId); }
    catch (e) { return bad("Shopify: " + short(e), 502); }
    // Gỡ collection khỏi cột `collections` local của mọi listing trong store (không chờ Sync).
    const rows = await db.select({ id: schema.shopifyProducts.id, collections: schema.shopifyProducts.collections })
      .from(schema.shopifyProducts).where(eq(schema.shopifyProducts.storeId, c.store.id));
    let cleaned = 0;
    for (let i = 0; i < rows.length; i++) {
      if (!inCollection(rows[i].collections, collectionId)) continue;
      await db.update(schema.shopifyProducts).set({ collections: patchCollections(rows[i].collections, { id: collectionId, title: "" }, false) }).where(eq(schema.shopifyProducts.id, rows[i].id));
      cleaned++;
    }
    return NextResponse.json({ ok: true, deleted: collectionId, cleaned });
  }

  if (action === "add" || action === "remove") {
    const ids = Array.from(new Set((Array.isArray(b?.productIds) ? b.productIds : []).map(String).filter((x: string) => UUID.test(x)))).slice(0, 250) as string[];
    if (!ids.length) return bad("productIds required");
    const rows = await db.select({ id: schema.shopifyProducts.id, title: schema.shopifyProducts.title, gid: schema.shopifyProducts.shopifyProductId, createdBy: schema.shopifyProducts.createdBy, collections: schema.shopifyProducts.collections })
      .from(schema.shopifyProducts).where(and(eq(schema.shopifyProducts.storeId, c.store.id), inArray(schema.shopifyProducts.id, ids)));
    if (rows.length !== ids.length) return bad("Some listings do not belong to this store", 400);
    if (rows.some((r) => !canEditListing(c.viewer, { storeSellerId: c.store.sellerId, createdBy: r.createdBy }))) {
      return bad("forbidden: you can only add or remove listings you created", 403);
    }
    const pushed = rows.filter((r) => !!r.gid);
    const skipped = rows.length - pushed.length;
    if (!pushed.length) return bad("These listings are not on Shopify yet — Push them first");
    try {
      let col = { id: collectionId, title: "" };
      if (action === "add") col = await collectionAddProducts(c.cred, collectionId, pushed.map((r) => r.gid));
      else await collectionRemoveProducts(c.cred, collectionId, pushed.map((r) => r.gid));
      for (let i = 0; i < pushed.length; i++) {
        await db.update(schema.shopifyProducts)
          .set({ collections: patchCollections(pushed[i].collections, { id: collectionId, title: col.title }, action === "add"), updatedAt: new Date() })
          .where(eq(schema.shopifyProducts.id, pushed[i].id));
      }
      return NextResponse.json({ ok: true, done: pushed.length, skipped });
    } catch (e) { return bad("Shopify: " + short(e), 502); }
  }

  return bad("unknown action");
}
