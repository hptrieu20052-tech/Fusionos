import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { sql } from "drizzle-orm";
import { getSession } from "@/lib/auth";
import { levelOf } from "@/lib/rbac";
import { KIT_ITEMS, KIT_PLACEHOLDERS, kitSlug, loadKits, pickKit, unknownPlaceholders, type KitItemKey } from "@/lib/store-kit";

export const dynamic = "force-dynamic";

// v748 · STORE TEMPLATES — các bộ câu chữ policy/trang dùng chung cho mọi store Shopify.
// GET: ai có quyền Stores đều xem được. PUT/DELETE: CHỈ admin (sửa 1 chữ ở đây là đổi cho mọi store publish sau đó).

const isItemKey = (k: string): k is KitItemKey => KIT_ITEMS.some((it) => it.key === k);

export async function GET() {
  const session = await getSession();
  if (!session) return NextResponse.json({ ok: false }, { status: 401 });
  if ((await levelOf(session, "stores")) < 1) return NextResponse.json({ ok: false, error: "forbidden" }, { status: 403 });
  const { kits, migrated } = await loadKits();
  return NextResponse.json({
    ok: true, migrated, kits,
    items: KIT_ITEMS.map((it) => ({ key: it.key, label: it.label, kind: it.kind, path: it.path })),
    placeholders: KIT_PLACEHOLDERS,
    canEdit: session.role === "admin",
  });
}

export async function PUT(req: NextRequest) {
  const session = await getSession();
  if (!session) return NextResponse.json({ ok: false }, { status: 401 });
  if (session.role !== "admin") return NextResponse.json({ ok: false, error: "Only admins can edit store templates" }, { status: 403 });
  const b = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!b) return NextResponse.json({ ok: false, error: "bad request" }, { status: 400 });

  const { kits, migrated } = await loadKits();
  if (!migrated) return NextResponse.json({ ok: false, error: "Run MIGRATION_v748_store_kit.sql in Supabase first" }, { status: 400 });
  const action = String(b.action ?? "");

  if (action === "create") {
    const name = String(b.name ?? "").trim().slice(0, 60);
    const id = kitSlug(name);
    if (!name || !id) return NextResponse.json({ ok: false, error: "Enter a template name" }, { status: 400 });
    if (kits.some((k) => k.id === id)) return NextResponse.json({ ok: false, error: `A template named "${name}" already exists` }, { status: 409 });
    const src = pickKit(kits, String(b.cloneFrom ?? ""));
    // Chép TRỌN nội dung bộ nguồn → sau này sửa bộ nguồn không lan sang bộ mới.
    await db.execute(sql`INSERT INTO store_kits (id, name, items, updated_by) VALUES (${id}, ${name}, ${JSON.stringify(src.items)}::jsonb, ${session.sub}::uuid)`);
    return NextResponse.json({ ok: true, id });
  }

  const id = String(b.id ?? "");
  const kit = kits.filter((k) => k.id === id)[0];
  if (!kit) return NextResponse.json({ ok: false, error: "template not found" }, { status: 404 });

  if (action === "saveItem") {
    const key = String(b.key ?? "");
    if (!isItemKey(key)) return NextResponse.json({ ok: false, error: "unknown item" }, { status: 400 });
    const title = String(b.title ?? "").trim().slice(0, 120);
    const body = String(b.body ?? "").replace(/\r/g, "");
    if (!title || !body.trim()) return NextResponse.json({ ok: false, error: "Title and text are required" }, { status: 400 });
    if (body.length > 200_000) return NextResponse.json({ ok: false, error: "Text is too long (max 200,000 characters)" }, { status: 400 });
    const bad = unknownPlaceholders(body);
    if (bad.length) return NextResponse.json({ ok: false, error: `Unknown placeholder: ${bad.join(", ")}. Allowed: ${KIT_PLACEHOLDERS.map((p) => `{{${p}}}`).join(" ")}` }, { status: 400 });
    const patch = JSON.stringify({ [key]: { title, body } });
    await db.execute(sql`
      INSERT INTO store_kits (id, name, items, updated_by) VALUES (${kit.id}, ${kit.name}, ${patch}::jsonb, ${session.sub}::uuid)
      ON CONFLICT (id) DO UPDATE SET items = store_kits.items || EXCLUDED.items, updated_at = now(), updated_by = EXCLUDED.updated_by`);
    return NextResponse.json({ ok: true });
  }

  if (action === "resetItem") {
    const key = String(b.key ?? "");
    if (!isItemKey(key)) return NextResponse.json({ ok: false, error: "unknown item" }, { status: 400 });
    // Xoá phần sửa của mục này → quay về câu chữ mặc định (bộ Sorawix trong code).
    await db.execute(sql`UPDATE store_kits SET items = items - ${key}::text, updated_at = now(), updated_by = ${session.sub}::uuid WHERE id = ${kit.id}`);
    return NextResponse.json({ ok: true });
  }

  if (action === "rename") {
    if (kit.builtin) return NextResponse.json({ ok: false, error: "The built-in template cannot be renamed" }, { status: 400 });
    const name = String(b.name ?? "").trim().slice(0, 60);
    if (!name) return NextResponse.json({ ok: false, error: "Enter a template name" }, { status: 400 });
    await db.execute(sql`UPDATE store_kits SET name = ${name}, updated_at = now(), updated_by = ${session.sub}::uuid WHERE id = ${kit.id}`);
    return NextResponse.json({ ok: true });
  }

  return NextResponse.json({ ok: false, error: "unknown action" }, { status: 400 });
}

export async function DELETE(req: NextRequest) {
  const session = await getSession();
  if (!session) return NextResponse.json({ ok: false }, { status: 401 });
  if (session.role !== "admin") return NextResponse.json({ ok: false, error: "Only admins can delete store templates" }, { status: 403 });
  const id = String(req.nextUrl.searchParams.get("id") ?? "");
  const { kits, migrated } = await loadKits();
  if (!migrated) return NextResponse.json({ ok: false, error: "Run MIGRATION_v748_store_kit.sql in Supabase first" }, { status: 400 });
  const kit = kits.filter((k) => k.id === id)[0];
  if (!kit) return NextResponse.json({ ok: false, error: "template not found" }, { status: 404 });
  if (kit.builtin) return NextResponse.json({ ok: false, error: "The built-in template cannot be deleted" }, { status: 400 });
  // Store đang chọn bộ này sẽ tự rơi về bộ mặc định (pickKit) — nội dung đã publish trên Shopify không đổi.
  await db.execute(sql`DELETE FROM store_kits WHERE id = ${kit.id}`);
  return NextResponse.json({ ok: true });
}
