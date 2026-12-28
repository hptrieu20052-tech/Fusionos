import { NextRequest, NextResponse } from "next/server";
import { db, schema } from "@/lib/db";
import { eq, inArray } from "drizzle-orm";
import { getSession } from "@/lib/auth";
import { levelOf } from "@/lib/rbac";
import { storeOwnerScopeIds, sharedStoreIds, adminUserIds, storeInScope } from "@/lib/scope";
import { shopHost, type ShopifyCred } from "@/lib/shopify";
import { listPublications, listCustomCollections } from "@/lib/shopify-bulk";
import { mapIdsByName, swapStoreName, uniqueTemplateName, type NamedRef } from "@/lib/template-copy";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

type Lists = { pubs: NamedRef[] | null; colls: NamedRef[] | null };
type CopyResult = {
  id: string; name: string; ok: boolean; error?: string;
  newId?: string; newName?: string;
  channels?: { kept: number; total: number; missed: string[]; fallback: boolean };
  collections?: { kept: number; total: number; missed: string[] };
  renamed?: number;
};

const configured = (mk: unknown, cred: ShopifyCred) =>
  mk === "shopify" && !!shopHost(cred) && !!(cred.adminToken || (cred.clientId && cred.clientSecret));

// Kênh bán + collection thủ công của 1 store. Lỗi / chưa cấu hình API → null (không chặn việc chép).
async function loadLists(mk: unknown, credRaw: unknown): Promise<Lists> {
  const cred = (credRaw ?? {}) as ShopifyCred;
  if (!configured(mk, cred)) return { pubs: null, colls: null };
  const [pubs, colls] = await Promise.all([
    listPublications(cred).then((l) => l.map((p) => ({ id: p.id, name: p.name }))).catch(() => null),
    listCustomCollections(cred).then((l) => l.map((c) => ({ id: c.id, name: c.title }))).catch(() => null),
  ]);
  return { pubs, colls };
}

/**
 * POST /api/shopify-templates/copy { ids: string[], storeId: string }
 *
 * v755 · Chép template sang store Shopify khác (hoặc nhân bản trong chính store đó).
 * Store mới mở ra cần ngay template cho từng loại hàng (áo, sách, lịch, pijama…) — trước đây phải tạo lại tay.
 *
 * CHÉP: tên, ảnh mẫu, options + variants + giá + SKU, product type, theme template, category + category
 *       metafields, 3 khối nội dung, custom options (personalization), số ngày giao hàng, status.
 * KHỚP LẠI THEO TÊN (ID là riêng từng store): kênh bán (publication) và collection thủ công.
 *       Không tra được tên kênh bán bên store nguồn → mặc định "Online Store" của store đích.
 * ĐỔI: tên store nguồn → tên store đích trong vendor và 3 khối nội dung (talewix.com → trendbn.com).
 * Người chép là chủ template mới (created_by) ⇒ sửa/xoá được như template mình tạo.
 */
export async function POST(req: NextRequest) {
  const session = await getSession();
  if (!session || (await levelOf(session, "products")) < 2) return NextResponse.json({ ok: false, error: "forbidden" }, { status: 403 });
  const b = await req.json().catch(() => null);
  const ids = (Array.isArray(b?.ids) ? b.ids : []).map(String).filter((x: string) => /^[0-9a-f-]{36}$/i.test(x)).slice(0, 50) as string[];
  const targetId = String(b?.storeId ?? "").trim();
  if (!ids.length || !/^[0-9a-f-]{36}$/i.test(targetId)) return NextResponse.json({ ok: false, error: "ids + storeId required" }, { status: 400 });

  const scopeIds = await storeOwnerScopeIds(session);
  const shared = await sharedStoreIds(scopeIds);

  const [target] = await db.select().from(schema.stores).where(eq(schema.stores.id, targetId)).limit(1);
  if (!target || target.marketplace !== "shopify" || (target.status as string) === "deleted") {
    return NextResponse.json({ ok: false, error: "target store is not Shopify" }, { status: 400 });
  }
  if (!storeInScope(scopeIds, shared, target.sellerId, target.id)) {
    return NextResponse.json({ ok: false, error: "forbidden: target store not in your scope" }, { status: 403 });
  }

  const tpls = await db.select().from(schema.shopifyTemplates).where(inArray(schema.shopifyTemplates.id, ids));
  if (!tpls.length) return NextResponse.json({ ok: false, error: "template not found" }, { status: 404 });

  // Store nguồn của các template + quyền XEM template (cùng luật với GET /api/shopify-templates):
  // store trong scope / được share, và template do mình tạo / admin tạo / không rõ người tạo.
  const srcStoreIds: string[] = [];
  for (const t of tpls) if (srcStoreIds.indexOf(t.storeId) < 0) srcStoreIds.push(t.storeId);
  const srcStores = await db.select().from(schema.stores).where(inArray(schema.stores.id, srcStoreIds));
  const storeById: Record<string, (typeof srcStores)[number]> = {};
  for (const s of srcStores) storeById[s.id] = s;
  const admins = session.role === "admin" ? [] : await adminUserIds();
  const canSee = (t: (typeof tpls)[number]) => {
    const s = storeById[t.storeId];
    if (!s || s.marketplace !== "shopify") return false;
    if (!storeInScope(scopeIds, shared, s.sellerId, s.id)) return false;
    if (session.role === "admin") return true;
    return !t.createdBy || t.createdBy === session.sub || admins.indexOf(t.createdBy) >= 0;
  };

  // Tên template đang có ở store đích — bản chép trùng tên thì thêm " (2)".
  const taken = (await db.select({ name: schema.shopifyTemplates.name }).from(schema.shopifyTemplates)
    .where(eq(schema.shopifyTemplates.storeId, targetId))).map((r) => r.name);

  // Danh sách kênh bán / collection: store đích 1 lần, mỗi store nguồn 1 lần.
  const needLists = tpls.some((t) => t.storeId !== targetId && canSee(t));
  const targetLists: Lists = needLists ? await loadLists(target.marketplace, target.apiCredentials) : { pubs: null, colls: null };
  const srcLists: Record<string, Lists> = {};
  const listsOf = async (storeId: string): Promise<Lists> => {
    if (!srcLists[storeId]) {
      const s = storeById[storeId];
      srcLists[storeId] = await loadLists(s?.marketplace, s?.apiCredentials);
    }
    return srcLists[storeId];
  };

  const results: CopyResult[] = [];
  for (const id of ids) {
    const t = tpls.find((x) => x.id === id);
    if (!t) { results.push({ id, name: "", ok: false, error: "template not found" }); continue; }
    if (!canSee(t)) { results.push({ id, name: t.name, ok: false, error: "forbidden" }); continue; }
    try {
      const sameStore = t.storeId === targetId;
      const src = storeById[t.storeId];
      const srcPubIds = (Array.isArray(t.publicationIds) ? t.publicationIds : []).map(String);
      const srcCollIds = (Array.isArray(t.collectionIds) ? t.collectionIds : []).map(String);

      let publicationIds = srcPubIds;
      let collectionIds = srcCollIds;
      let chMissed: string[] = [];
      let coMissed: string[] = [];
      let fallback = false;
      let renamed = 0;
      let vendor = t.vendor ?? null;
      let baseDescription = t.baseDescription ?? null;
      let productDetails = t.productDetails ?? null;
      let shippingInfo = t.shippingInfo ?? null;

      if (!sameStore) {
        const sl = await listsOf(t.storeId);
        // ---- Kênh bán
        publicationIds = [];
        if (srcPubIds.length && targetLists.pubs) {
          const m = sl.pubs ? mapIdsByName(srcPubIds, sl.pubs, targetLists.pubs) : { ids: [] as string[], missed: [] as string[], unknown: srcPubIds.length };
          publicationIds = m.ids;
          chMissed = m.missed;
          // Không tra được tên bên store nguồn (API lỗi / kênh đã gỡ) → ít nhất phải lên Online Store,
          // không thì listing đẩy lên xong khách không thấy.
          if (!publicationIds.length) {
            const os = targetLists.pubs.find((p) => p.name.trim().toLowerCase() === "online store");
            if (os) { publicationIds = [os.id]; fallback = true; }
          }
        }
        // ---- Collection thủ công
        collectionIds = [];
        if (srcCollIds.length && targetLists.colls && sl.colls) {
          const m = mapIdsByName(srcCollIds, sl.colls, targetLists.colls);
          collectionIds = m.ids;
          coMissed = m.missed;
        }
        // ---- Tên store trong vendor + nội dung
        const from = String(src?.name ?? "");
        const to = String(target.name ?? "");
        const v = swapStoreName(vendor, from, to);
        const d1 = swapStoreName(baseDescription, from, to);
        const d2 = swapStoreName(productDetails, from, to);
        const d3 = swapStoreName(shippingInfo, from, to);
        vendor = v.text; baseDescription = d1.text; productDetails = d2.text; shippingInfo = d3.text;
        renamed = v.n + d1.n + d2.n + d3.n;
      }

      const name = uniqueTemplateName(t.name, taken);
      taken.push(name);
      const [row] = await db.insert(schema.shopifyTemplates).values({
        storeId: targetId,
        name,
        thumbUrl: t.thumbUrl ?? null,
        options: t.options ?? [],
        variants: t.variants ?? [],
        collectionIds,
        publicationIds,
        status: t.status || "DRAFT",
        productType: t.productType ?? null,
        vendor,
        themeTemplate: t.themeTemplate ?? null,
        createdBy: session.sub,
        category: t.category ?? null,
        categoryMetafields: t.categoryMetafields ?? [],
        personalization: t.personalization ?? [],
        baseDescription,
        productDetails,
        shippingInfo,
        shipProcMin: t.shipProcMin ?? null, shipProcMax: t.shipProcMax ?? null,
        shipUsMin: t.shipUsMin ?? null, shipUsMax: t.shipUsMax ?? null,
        shipIntlMin: t.shipIntlMin ?? null, shipIntlMax: t.shipIntlMax ?? null,
        shipCutoffHour: t.shipCutoffHour ?? null,
        shipCountries: t.shipCountries ?? {},
        updatedAt: new Date(),
      }).returning({ id: schema.shopifyTemplates.id });

      results.push({
        id, name: t.name, ok: true, newId: row?.id, newName: name,
        channels: { kept: publicationIds.length, total: srcPubIds.length, missed: chMissed, fallback },
        collections: { kept: collectionIds.length, total: srcCollIds.length, missed: coMissed },
        renamed,
      });
    } catch (e) {
      results.push({ id, name: t.name, ok: false, error: String((e as Error)?.message ?? e).slice(0, 200) });
    }
  }

  const copied = results.filter((r) => r.ok).length;
  if (!copied) return NextResponse.json({ ok: false, error: results[0]?.error ?? "copy failed", results }, { status: results.some((r) => r.error === "forbidden") ? 403 : 400 });
  return NextResponse.json({
    ok: true, copied, failed: results.length - copied, store: target.name,
    // Store đích chưa cấu hình API / không đọc được danh sách → kênh bán + collection để trống, phải chọn tay.
    listsUnavailable: needLists && !targetLists.pubs,
    results,
  });
}
