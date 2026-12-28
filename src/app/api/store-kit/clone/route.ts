import { NextRequest, NextResponse } from "next/server";
import { db, schema } from "@/lib/db";
import { and, asc, eq, ne, sql } from "drizzle-orm";
import { getSession } from "@/lib/auth";
import { shopHost, type ShopifyCred } from "@/lib/shopify";
import { listPublications, publishToPublications, collectionAddProducts } from "@/lib/shopify-bulk";
import { titleKey } from "@/lib/title-key";
import {
  chunk, cloneDraftValues, collectionCreateInput, createCollection, dupKey, matchTemplateByName, readCollectionProductHandles,
  readCollections, rulesPortable, sourceTemplateOf, type CloneCollection, type CloneSrcProduct, type CloneTpl,
} from "@/lib/store-clone";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

// v757 · CHÉP CATALOG từ một store Shopify khác sang store này (mở từ Store template của store ĐÍCH).
//   GET  ?storeId=<đích>                                   → các store nguồn có thể chọn + số sản phẩm
//   POST { action:"products",    storeId, sourceStoreId, keepStatus, offset }  → bản nháp ở store đích (từng lô)
//   POST { action:"collections", storeId, sourceStoreId }                      → tạo collection trên Shopify đích
//   POST { action:"pending",     storeId, sourceStoreId }                      → id các bản nháp vừa chép CHƯA lên Shopify (để giao diện Push)
// v758 · collection THỦ CÔNG: bản nháp chưa lên Shopify được GHI SẴN collection vào dòng listing (cột collections) —
// Push là tự vào collection (applyTplExtras cộng collection riêng của bản nháp), cột Collections hiện ngay.
// CHỈ ADMIN: chép mọi listing của store nguồn, kể cả listing của seller khác.

type StoreRow = typeof schema.stores.$inferSelect;
const UUID = /^[0-9a-f-]{36}$/i;
const BATCH = 40;                 // sản phẩm mỗi lần gọi (mỗi dòng mang cả variants + mô tả)
const BUDGET_MS = 45_000;         // collections: quá thời gian thì dừng, bấm lại chạy tiếp (lệnh chạy lại được)

const credOf = (s: StoreRow): ShopifyCred | null => {
  const cred = (s.apiCredentials ?? {}) as ShopifyCred;
  return shopHost(cred) && (cred.adminToken || (cred.clientId && cred.clientSecret)) ? cred : null;
};
const short = (e: unknown) => String((e as Error)?.message ?? e).replace(/\s+/g, " ").slice(0, 220);
const liveShopify = (s: StoreRow | undefined): s is StoreRow => !!s && s.marketplace === "shopify" && (s.status as string) !== "deleted";

async function loadPair(targetId: string, sourceId: string): Promise<{ target: StoreRow; source: StoreRow } | { error: string; status: number }> {
  if (!UUID.test(targetId) || !UUID.test(sourceId)) return { error: "storeId + sourceStoreId required", status: 400 };
  if (targetId === sourceId) return { error: "Pick a different store to copy from", status: 400 };
  const [target] = await db.select().from(schema.stores).where(eq(schema.stores.id, targetId)).limit(1);
  const [source] = await db.select().from(schema.stores).where(eq(schema.stores.id, sourceId)).limit(1);
  if (!liveShopify(target)) return { error: "This store is not a Shopify store", status: 400 };
  if (!liveShopify(source)) return { error: "The source store is not a Shopify store", status: 400 };
  return { target, source };
}

export async function GET(req: NextRequest) {
  const session = await getSession();
  if (!session || session.role !== "admin") return NextResponse.json({ ok: false, error: "forbidden" }, { status: 403 });
  const storeId = String(req.nextUrl.searchParams.get("storeId") ?? "");
  if (!UUID.test(storeId)) return NextResponse.json({ ok: false, error: "missing storeId" }, { status: 400 });
  const stores = await db.select({ id: schema.stores.id, name: schema.stores.name, marketplace: schema.stores.marketplace, status: schema.stores.status, cred: schema.stores.apiCredentials })
    .from(schema.stores).where(eq(schema.stores.marketplace, "shopify")).orderBy(asc(schema.stores.name));
  // Số listing đang nằm trên Shopify (có GID, chưa archive) của từng store — đó là thứ sẽ được chép.
  const rs = await db.execute(sql`SELECT store_id, count(*)::int AS n FROM shopify_products WHERE shopify_product_id <> '' AND status <> 'ARCHIVED' GROUP BY store_id`);
  const counts: Record<string, number> = {};
  for (const r of rs.rows as { store_id: string; n: number }[]) counts[String(r.store_id)] = Number(r.n) || 0;
  const all = await db.execute(sql`SELECT count(*)::int AS n FROM shopify_products WHERE store_id = ${storeId}::uuid`);
  const sources = stores.filter((s) => s.id !== storeId && (s.status as string) !== "deleted").map((s) => {
    const c = (s.cred ?? {}) as ShopifyCred;
    return { id: s.id, name: s.name, products: counts[s.id] ?? 0, connected: !!(shopHost(c) && (c.adminToken || (c.clientId && c.clientSecret))) };
  });
  return NextResponse.json({ ok: true, sources, targetProducts: Number((all.rows[0] as { n?: number } | undefined)?.n ?? 0) });
}

export async function POST(req: NextRequest) {
  const session = await getSession();
  if (!session || session.role !== "admin") return NextResponse.json({ ok: false, error: "forbidden" }, { status: 403 });
  const b = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!b) return NextResponse.json({ ok: false, error: "bad request" }, { status: 400 });
  const pair = await loadPair(String(b.storeId ?? ""), String(b.sourceStoreId ?? ""));
  if ("error" in pair) return NextResponse.json({ ok: false, error: pair.error }, { status: pair.status });
  const { target, source } = pair;
  const action = String(b.action ?? "");

  // ------------------------------------------------------------------ PENDING (bản nháp của lần chép, chưa Push)
  if (action === "pending") {
    // Chỉ bản nháp TRÙNG TITLE với listing đang có trên Shopify của store nguồn — không đụng bản nháp
    // người khác đang làm dở ở store đích.
    const srcLive = await db.select({ title: schema.shopifyProducts.title }).from(schema.shopifyProducts)
      .where(and(eq(schema.shopifyProducts.storeId, source.id), ne(schema.shopifyProducts.shopifyProductId, ""), ne(schema.shopifyProducts.status, "ARCHIVED")));
    const want: Record<string, boolean> = {};
    for (const r of srcLive) { const k = dupKey(r.title); if (k) want[k] = true; }
    const drafts = await db.select({ id: schema.shopifyProducts.id, title: schema.shopifyProducts.title }).from(schema.shopifyProducts)
      .where(and(eq(schema.shopifyProducts.storeId, target.id), eq(schema.shopifyProducts.shopifyProductId, "")))
      .orderBy(asc(schema.shopifyProducts.createdAt), asc(schema.shopifyProducts.id));
    const ids = drafts.filter((d) => { const k = dupKey(d.title); return !!k && want[k]; }).map((d) => d.id);
    return NextResponse.json({ ok: true, ids, total: ids.length });
  }

  // ------------------------------------------------------------------ PRODUCTS
  if (action === "products") {
    const offset = Math.max(0, Math.floor(Number(b.offset) || 0));
    const keepStatus = b.keepStatus !== false;
    const live = and(eq(schema.shopifyProducts.storeId, source.id), ne(schema.shopifyProducts.shopifyProductId, ""), ne(schema.shopifyProducts.status, "ARCHIVED"));
    const tot = await db.execute(sql`SELECT count(*)::int AS n FROM shopify_products WHERE store_id = ${source.id}::uuid AND shopify_product_id <> '' AND status <> 'ARCHIVED'`);
    const total = Number((tot.rows[0] as { n?: number } | undefined)?.n ?? 0);
    const rows = await db.select().from(schema.shopifyProducts).where(live)
      .orderBy(asc(schema.shopifyProducts.createdAt), asc(schema.shopifyProducts.id)).limit(BATCH).offset(offset);

    const tpls = await db.select().from(schema.shopifyTemplates);
    const srcTpls = tpls.filter((t) => t.storeId === source.id) as unknown as CloneTpl[];
    const tgtTpls = tpls.filter((t) => t.storeId === target.id) as unknown as CloneTpl[];

    // Đã có ở store đích (bất kỳ trạng thái nào) → bỏ qua, không tạo bản thứ hai.
    const have: Record<string, boolean> = {};
    const catalog = await db.select({ title: schema.shopifyProducts.title }).from(schema.shopifyProducts).where(eq(schema.shopifyProducts.storeId, target.id));
    for (const c of catalog) { const k = dupKey(c.title); if (k) have[k] = true; }

    let created = 0, skipped = 0, noTemplate = 0;
    const errors: { title: string; error: string }[] = [];
    for (const p of rows) {
      const k = dupKey(p.title);
      if (k && have[k]) { skipped++; continue; }
      try {
        const srcTpl = sourceTemplateOf(p, srcTpls);
        const targetTpl = matchTemplateByName(srcTpl, tgtTpls);
        if (srcTpl && !targetTpl) noTemplate++;
        await db.insert(schema.shopifyProducts).values(cloneDraftValues(p as unknown as CloneSrcProduct, {
          targetStoreId: target.id, targetStoreName: target.name, sourceStoreName: source.name,
          createdBy: session.sub, keepStatus, srcTpl, targetTpl,
        }));
        if (k) have[k] = true;
        created++;
      } catch (e) { errors.push({ title: p.title, error: short(e) }); }
    }
    const next = offset + rows.length;
    return NextResponse.json({
      ok: true, created, skipped, noTemplate, failed: errors.length, errors: errors.slice(0, 20),
      total, done: Math.min(next, total), nextOffset: rows.length === BATCH && next < total ? next : null,
      store: target.name, source: source.name,
    });
  }

  // ------------------------------------------------------------------ COLLECTIONS
  if (action === "collections") {
    const tCred = credOf(target), sCred = credOf(source);
    if (!tCred) return NextResponse.json({ ok: false, error: "Connect the Shopify app of this store first (Shop domain + Client ID + Client Secret)" }, { status: 400 });
    if (!sCred) return NextResponse.json({ ok: false, error: `The source store "${source.name}" has no Shopify app connected` }, { status: 400 });
    const started = Date.now();
    const onlineOf = async (cred: ShopifyCred): Promise<string | null> => {
      try { const l = await listPublications(cred); const os = l.filter((x) => x.name.trim().toLowerCase() === "online store")[0]; return os ? os.id : null; } catch { return null; }
    };
    let srcList: CloneCollection[] = [], tgtList: CloneCollection[] = [];
    let tOnline: string | null = null;
    try {
      const [sOnline, tOn] = await Promise.all([onlineOf(sCred), onlineOf(tCred)]);
      tOnline = tOn;
      [srcList, tgtList] = await Promise.all([readCollections(sCred, sOnline), readCollections(tCred, tOn)]);
    } catch (e) { return NextResponse.json({ ok: false, error: "Could not read collections from Shopify: " + short(e) }, { status: 502 }); }

    const tgtByHandle: Record<string, CloneCollection> = {};
    for (const c of tgtList) tgtByHandle[c.handle] = c;

    // Sản phẩm ĐÃ CÓ trên Shopify của store đích (trong FUSION): handle → GID, và titleKey → GID để khớp khi
    // Shopify đặt handle khác đi. Handle của store nguồn → titleKey lấy từ listing của store nguồn.
    const allTgt = await db.select({ id: schema.shopifyProducts.id, handle: schema.shopifyProducts.handle, title: schema.shopifyProducts.title, gid: schema.shopifyProducts.shopifyProductId, collections: schema.shopifyProducts.collections })
      .from(schema.shopifyProducts).where(eq(schema.shopifyProducts.storeId, target.id));
    const tgtRows = allTgt.filter((r) => !!r.gid);
    const gidByHandle: Record<string, string> = {}, gidByTitle: Record<string, string> = {}, handleByGid: Record<string, string> = {};
    for (const r of tgtRows) {
      if (r.handle) { gidByHandle[r.handle] = r.gid; handleByGid[r.gid] = r.handle; }
      const k = titleKey(r.title); if (k && !gidByTitle[k]) gidByTitle[k] = r.gid;
    }
    // v758 · BẢN NHÁP chưa lên Shopify của store đích: khớp theo handle (bản chép giữ handle nguồn) rồi theo title.
    // Collection thủ công được ghi sẵn vào cột collections của bản nháp → Push là tự vào collection.
    type DraftColl = { id: string; title: string };
    const draftByHandle: Record<string, string> = {}, draftByTitle: Record<string, string> = {};
    const draftColls: Record<string, DraftColl[]> = {};
    const draftTouched: Record<string, boolean> = {};
    for (const r of allTgt) {
      if (r.gid) continue;
      if (r.handle && !draftByHandle[r.handle]) draftByHandle[r.handle] = r.id;
      const k = titleKey(r.title); if (k && !draftByTitle[k]) draftByTitle[k] = r.id;
      draftColls[r.id] = (Array.isArray(r.collections) ? (r.collections as DraftColl[]) : []).filter((c) => c && c.id).map((c) => ({ id: String(c.id), title: String(c.title ?? "") }));
    }
    const srcRows = await db.select({ handle: schema.shopifyProducts.handle, title: schema.shopifyProducts.title })
      .from(schema.shopifyProducts).where(eq(schema.shopifyProducts.storeId, source.id));
    const srcTitleByHandle: Record<string, string> = {};
    for (const r of srcRows) if (r.handle) srcTitleByHandle[r.handle] = r.title;
    const targetGidFor = (srcHandle: string): string | null => {
      if (gidByHandle[srcHandle]) return gidByHandle[srcHandle];
      const t = srcTitleByHandle[srcHandle];
      const k = t ? titleKey(t) : "";
      return k && gidByTitle[k] ? gidByTitle[k] : null;
    };
    const targetDraftFor = (srcHandle: string): string | null => {
      if (draftByHandle[srcHandle]) return draftByHandle[srcHandle];
      const t = srcTitleByHandle[srcHandle];
      const k = t ? titleKey(t) : "";
      return k && draftByTitle[k] ? draftByTitle[k] : null;
    };

    type Res = { handle: string; title: string; kind: "automated" | "manual"; status: "created" | "exists" | "skipped" | "error" | "pending"; detail: string };
    const results: Res[] = [];
    for (const c of srcList) {
      if (c.handle === "frontpage") continue;                       // "Home page" có sẵn ở mọi store Shopify
      const kind: Res["kind"] = c.ruleSet ? "automated" : "manual";
      if (Date.now() - started > BUDGET_MS) { results.push({ handle: c.handle, title: c.title, kind, status: "pending", detail: "not processed yet — run Copy collections again" }); continue; }
      const port = rulesPortable(c);
      if (!port.ok) { results.push({ handle: c.handle, title: c.title, kind, status: "skipped", detail: port.reason }); continue; }
      try {
        const existing = tgtByHandle[c.handle];
        let id = existing ? existing.id : "";
        const notes: string[] = [];
        if (existing) notes.push("already on this store");
        else id = (await createCollection(tCred, collectionCreateInput(c, source.name, target.name))).id;

        // Collection THỦ CÔNG: thêm các sản phẩm đã có trên store đích (khớp theo handle, rồi theo title).
        if (!c.ruleSet) {
          const srcHandles = await readCollectionProductHandles(sCred, c.id);
          const want: string[] = [];
          let missing = 0, queued = 0;
          const title = existing ? existing.title : c.title;
          for (const h of srcHandles) {
            const g = targetGidFor(h);
            if (g) { if (want.indexOf(g) < 0) want.push(g); continue; }
            const d = targetDraftFor(h);
            if (!d) { missing++; continue; }
            if (!draftColls[d].some((x) => x.id === id)) { draftColls[d].push({ id, title }); draftTouched[d] = true; }
            queued++;
          }
          let add = want;
          if (existing && want.length) {
            const inTarget = await readCollectionProductHandles(tCred, id);
            const hasIt: Record<string, boolean> = {};
            for (const h of inTarget) hasIt[h] = true;
            add = want.filter((g) => !(handleByGid[g] && hasIt[handleByGid[g]]));
          }
          for (const part of chunk(add, 200)) await collectionAddProducts(tCred, id, part);
          if (add.length || !queued) notes.push(`${add.length} product${add.length === 1 ? "" : "s"} added`);
          if (queued) notes.push(`${queued} draft${queued === 1 ? "" : "s"} will join when pushed`);
          if (missing) notes.push(`${missing} not copied to this store`);
        } else if (!existing) {
          notes.push(`${c.ruleSet.rules.length} condition${c.ruleSet.rules.length === 1 ? "" : "s"} copied`);
        }

        // Đăng lên Online Store nếu collection nguồn đang hiện với khách (collection tạo qua API mặc định CHƯA đăng).
        if (c.published !== false && tOnline && !(existing && existing.published)) {
          try { await publishToPublications(tCred, id, [tOnline]); notes.push("published to Online Store"); }
          catch (e) { notes.push("NOT published to Online Store: " + short(e)); }
        } else if (c.published === false && !existing) notes.push("hidden on the source store — left unpublished");
        else if (!tOnline && !existing) notes.push("Online Store channel not found — publish it in Shopify");

        results.push({ handle: c.handle, title: c.title, kind, status: existing ? "exists" : "created", detail: notes.join(" · ") });
        if (!existing) tgtByHandle[c.handle] = { ...c, id, published: true };
      } catch (e) {
        results.push({ handle: c.handle, title: c.title, kind, status: "error", detail: short(e) });
      }
    }
    // Ghi collection đã xếp vào các bản nháp (chỉ dòng có thay đổi). Lỗi ghi không làm hỏng kết quả trên Shopify.
    let draftsTagged = 0;
    for (const did of Object.keys(draftTouched)) {
      try {
        await db.update(schema.shopifyProducts).set({ collections: draftColls[did], updatedAt: new Date() }).where(eq(schema.shopifyProducts.id, did));
        draftsTagged++;
      } catch { /* bản nháp này sẽ được gắn ở lần chạy sau */ }
    }
    const count = (s: Res["status"]) => results.filter((r) => r.status === s).length;
    return NextResponse.json({
      ok: true, results, created: count("created"), existing: count("exists"), skipped: count("skipped"), failed: count("error"),
      more: count("pending") > 0, draftsTagged, store: target.name, source: source.name,
    });
  }

  return NextResponse.json({ ok: false, error: "unknown action" }, { status: 400 });
}
