import { NextRequest, NextResponse } from "next/server";
import { db, schema } from "@/lib/db";
import { eq, sql } from "drizzle-orm";
import { getSession } from "@/lib/auth";
import type { Session } from "@/lib/auth";
import { levelOf } from "@/lib/rbac";
import { shopHost, type ShopifyCred } from "@/lib/shopify";
import {
  KIT_ITEMS, KIT_MENUS, PROFILE_FIELDS, applyKit, kitMenuLabel, buildChecklist, cleanProfile, emptyProfile, kitVars, loadKits, loadStoreKit,
  pickKit, profileProblems, readKitLive, renderKitText, saveStoreKit, type KitCounts, type KitItemKey, type KitLive,
} from "@/lib/store-kit";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// v748 · STORE TEMPLATE cho 1 store Shopify: thông tin store (profile) + trạng thái trên Shopify +
// xem trước + publish. Quyền: Stores ≥ 1 để xem, ≥ 2 để lưu/publish; seller chỉ với store của mình
// (giống PATCH /api/stores/[id]).

type StoreRow = typeof schema.stores.$inferSelect;

async function loadStore(session: Session, storeId: string, min: 1 | 2): Promise<{ store: StoreRow } | { res: NextResponse }> {
  if ((await levelOf(session, "stores")) < min) return { res: NextResponse.json({ ok: false, error: "forbidden" }, { status: 403 }) };
  if (!/^[0-9a-f-]{36}$/i.test(storeId)) return { res: NextResponse.json({ ok: false, error: "missing storeId" }, { status: 400 }) };
  const [s] = await db.select().from(schema.stores).where(eq(schema.stores.id, storeId)).limit(1);
  if (!s) return { res: NextResponse.json({ ok: false, error: "store not found" }, { status: 404 }) };
  if (session.role === "seller" && s.sellerId !== session.sub) return { res: NextResponse.json({ ok: false, error: "forbidden" }, { status: 403 }) };
  if (s.marketplace !== "shopify") return { res: NextResponse.json({ ok: false, error: "Store templates are available for Shopify stores only" }, { status: 400 }) };
  return { store: s };
}

function credOf(s: StoreRow): ShopifyCred | null {
  const cred = (s.apiCredentials ?? {}) as ShopifyCred;
  if (!shopHost(cred) || !(cred.adminToken || (cred.clientId && cred.clientSecret))) return null;
  return cred;
}

// Số liệu trong DB của FUSION cho checklist. Mỗi truy vấn tự bắt lỗi → null = "không kiểm tra được".
async function kitCounts(storeId: string, email: string): Promise<KitCounts> {
  const one = async (q: ReturnType<typeof sql>): Promise<number | null> => {
    try { const rs = await db.execute(q); return Number((rs.rows[0] as { n?: unknown } | undefined)?.n ?? 0); } catch { return null; }
  };
  const [orders, products, mail] = await Promise.all([
    one(sql`SELECT count(*)::int AS n FROM orders WHERE store_id = ${storeId}::uuid`),
    one(sql`SELECT count(*)::int AS n FROM shopify_products WHERE store_id = ${storeId}::uuid AND status = 'ACTIVE'`),
    email ? one(sql`SELECT count(*)::int AS n FROM support_email_accounts WHERE lower(email) = lower(${email}::text) AND active`) : Promise.resolve(null),
  ]);
  return { orders, products, mailbox: email ? (mail === null ? null : mail > 0) : false };
}

const ALL_KEYS = KIT_ITEMS.map((it) => it.key as string).concat(KIT_MENUS.map((m) => m.key));
const itemList = () => KIT_ITEMS.map((it) => ({ key: it.key as string, label: it.label, kind: it.kind as string, path: it.path }))
  .concat(KIT_MENUS.map((m) => ({ key: m.key, label: kitMenuLabel(m), kind: "menu", path: `handle: ${m.handle}` })));

export async function GET(req: NextRequest) {
  const session = await getSession();
  if (!session) return NextResponse.json({ ok: false }, { status: 401 });
  const got = await loadStore(session, String(req.nextUrl.searchParams.get("storeId") ?? ""), 1);
  if ("res" in got) return got.res;
  const store = got.store;

  const [{ kits, migrated }, stored] = await Promise.all([loadKits(), loadStoreKit(store.id)]);
  const cred = credOf(store);
  let live: KitLive | null = null;
  let liveError = "";
  if (cred) {
    try { live = await readKitLive(cred); } catch (e) { liveError = String((e as Error)?.message ?? e).slice(0, 220); }
  }

  // Store khác đã có profile → nút "Copy company details from…" (chỉ chép phần pháp nhân, không chép thương hiệu).
  let others: { id: string; name: string; company: string; address: string; phone: string; hours: string; state: string; kit: string }[] = [];
  if (migrated && stored.migrated) {
    const rs = session.role === "seller"
      ? await db.execute(sql`SELECT id, name, kit_profile FROM stores WHERE kit_profile IS NOT NULL AND id <> ${store.id}::uuid AND status <> 'deleted' AND seller_id = ${session.sub}::uuid ORDER BY name`)
      : await db.execute(sql`SELECT id, name, kit_profile FROM stores WHERE kit_profile IS NOT NULL AND id <> ${store.id}::uuid AND status <> 'deleted' ORDER BY name`);
    others = (rs.rows as { id: string; name: string; kit_profile: { profile?: unknown } | null }[])
      .filter((r) => !!r.kit_profile?.profile)
      .map((r) => {
        const p = cleanProfile(r.kit_profile?.profile);
        return { id: r.id, name: r.name, company: p.company, address: p.address, phone: p.phone, hours: p.hours, state: p.state, kit: p.kit };
      })
      .filter((r) => !!r.company);
  }

  const counts = await kitCounts(store.id, stored.profile?.email ?? "");

  return NextResponse.json({
    ok: true,
    migrated: migrated && stored.migrated,
    storeName: store.name,
    connected: !!cred,
    checklist: buildChecklist(live, !!cred, counts, stored.checks),
    profile: stored.profile ?? emptyProfile(),
    hasProfile: !!stored.profile,
    // Gợi ý điền sẵn từ Shopify (tên shop, domain chính, email gửi khách) — người dùng xem lại rồi mới lưu.
    suggest: live?.shop ? { brand: live.shop.name, domain: live.shop.domain, email: live.shop.email } : null,
    applied: stored.applied,
    published: stored.published,
    live, liveError,
    kits: kits.map((k) => ({ id: k.id, name: k.name })),
    items: itemList(),
    fields: PROFILE_FIELDS,
    others,
    canEditTemplates: session.role === "admin",
    canWrite: (await levelOf(session, "stores")) >= 2,
  });
}

// PUT — lưu thông tin store { profile } HOẶC các bước làm tay đã tick { checks } (chưa publish gì lên Shopify).
export async function PUT(req: NextRequest) {
  const session = await getSession();
  if (!session) return NextResponse.json({ ok: false }, { status: 401 });
  const b = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!b) return NextResponse.json({ ok: false, error: "bad request" }, { status: 400 });
  const got = await loadStore(session, String(b.storeId ?? ""), 2);
  if ("res" in got) return got.res;
  if (b.checks && typeof b.checks === "object") {
    try { await saveStoreKit(got.store.id, { checks: b.checks as Record<string, boolean> }); }
    catch (e) { return NextResponse.json({ ok: false, error: String((e as Error)?.message ?? e).slice(0, 220) }, { status: 400 }); }
    return NextResponse.json({ ok: true });
  }
  const profile = cleanProfile(b.profile);
  try {
    await saveStoreKit(got.store.id, { profile });
  } catch (e) {
    return NextResponse.json({ ok: false, error: String((e as Error)?.message ?? e).slice(0, 220) }, { status: 400 });
  }
  return NextResponse.json({ ok: true, profile, problems: profileProblems(profile) });
}

// POST — { action: "preview", key, profile } | { action: "apply", keys, overwrite, profile }
export async function POST(req: NextRequest) {
  const session = await getSession();
  if (!session) return NextResponse.json({ ok: false }, { status: 401 });
  const b = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!b) return NextResponse.json({ ok: false, error: "bad request" }, { status: 400 });
  const got = await loadStore(session, String(b.storeId ?? ""), 2);
  if ("res" in got) return got.res;
  const store = got.store;

  const profile = cleanProfile(b.profile);
  const { kits } = await loadKits();
  const kit = pickKit(kits, profile.kit);
  const action = String(b.action ?? "");

  if (action === "preview") {
    const key = String(b.key ?? "");
    const def = KIT_ITEMS.filter((it) => it.key === key)[0];
    if (!def) return NextResponse.json({ ok: false, error: "unknown item" }, { status: 400 });
    const r = renderKitText(kit.items[def.key as KitItemKey].body, kitVars(profile));
    return NextResponse.json({ ok: true, title: kit.items[def.key as KitItemKey].title, html: r.html, missing: r.missing, kit: kit.name });
  }

  if (action === "apply") {
    const problems = profileProblems(profile);
    if (problems.length) return NextResponse.json({ ok: false, error: problems.join(" · ") }, { status: 400 });
    const cred = credOf(store);
    if (!cred) return NextResponse.json({ ok: false, error: "Connect the Shopify app first (Shop domain + Client ID + Client Secret)" }, { status: 400 });
    const keys = (Array.isArray(b.keys) ? b.keys : []).map((k) => String(k)).filter((k) => ALL_KEYS.indexOf(k) >= 0);
    if (!keys.length) return NextResponse.json({ ok: false, error: "Select at least one item to publish" }, { status: 400 });
    const overwrite = b.overwrite === true;

    // Lưu profile TRƯỚC khi ghi lên Shopify → thứ đã publish luôn khớp thứ đang lưu trong FUSION.
    try { await saveStoreKit(store.id, { profile }); }
    catch (e) { return NextResponse.json({ ok: false, error: String((e as Error)?.message ?? e).slice(0, 220) }, { status: 400 }); }

    // v750 · mục FUSION từng publish lên store này được publish lại (cập nhật theo thông tin mới) mà không cần bật ghi đè.
    const before = await loadStoreKit(store.id);
    const results = await applyKit(cred, kit, profile, keys, overwrite, Object.keys(before.published));
    const at = new Date().toISOString();
    const applied = { at, by: session.name, kit: kit.id, results };
    const published: Record<string, string> = {};
    results.forEach((r) => { if (r.status === "written") published[r.key] = at; });
    await saveStoreKit(store.id, { applied, published }).catch(() => {});
    let live: KitLive | null = null;
    try { live = await readKitLive(cred); } catch { live = null; }
    // Trả luôn checklist mới để phần "Policies published…" trên cùng đổi trạng thái ngay sau khi publish.
    const [after, counts] = await Promise.all([loadStoreKit(store.id), kitCounts(store.id, profile.email)]);
    return NextResponse.json({
      ok: !results.some((r) => r.status === "error"), results, applied, live,
      published: after.published,
      checklist: buildChecklist(live, true, counts, after.checks),
    });
  }

  return NextResponse.json({ ok: false, error: "unknown action" }, { status: 400 });
}
