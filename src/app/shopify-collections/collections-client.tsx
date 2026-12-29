"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useConfirm } from "@/components/confirm-provider";
import { IconEyeOpen, IconLink, IconPlus, IconTrash } from "@/components/icons";

/**
 * v761 · Manage Collections · Shopify
 *   trái  = collection của store (đọc thẳng từ Shopify) — tạo mới, xoá
 *   phải  = sản phẩm trong collection đang chọn — Remove, + Add products (chỉ collection THỦ CÔNG;
 *           collection tự động do Shopify lọc theo điều kiện nên chỉ xem)
 * Seller chỉ thấy store mình được gắn và chỉ thêm / gỡ listing mình tạo (server quyết định, client chỉ hiển thị).
 */
type Store = { id: string; name: string };
type Col = { id: string; title: string; handle: string; kind: "manual" | "automated"; products: number | null; published: boolean | null; url: string | null };
type ColProduct = { localId: string | null; gid: string; title: string; status: string; thumb: string | null; owner: string | null; url: string | null; canRemove: boolean };
type Candidate = { id: string; title: string; status: string; thumb: string | null; owner: string | null };
type Detail = { collection: { id: string; title: string; handle: string; kind: "manual" | "automated"; url: string | null }; products: ColProduct[]; hidden: number; more: boolean; candidates: Candidate[]; notPushed: number };

const SHOP_GREEN = "#5E8E3E";
const inp: React.CSSProperties = { padding: "9px 12px", borderRadius: 10, border: "1px solid var(--line)", background: "#fff", fontSize: 13, boxSizing: "border-box", font: "inherit" };
const card: React.CSSProperties = { background: "#fff", border: "1px solid var(--line)", borderRadius: 14 };
const btn = (bg: string, fg: string): React.CSSProperties => ({ background: bg, color: fg, border: 0, borderRadius: 10, padding: "9px 16px", fontWeight: 700, fontSize: 13, cursor: "pointer" });
const ghost: React.CSSProperties = { ...btn("#fff", "var(--ink)"), border: "1px solid var(--line)" };
const PICK_SHOWN = 300;
// v762 · nút icon vuông (rê chuột hiện tên): mở trên store / copy link / xoá
const iconBtn: React.CSSProperties = { display: "inline-flex", alignItems: "center", justifyContent: "center", width: 30, height: 30, borderRadius: 8, border: "1px solid var(--line)", background: "#fff", color: "var(--ink)", cursor: "pointer", padding: 0, textDecoration: "none", boxSizing: "border-box", flexShrink: 0 };

const statusChip = (s: string) => {
  const m: Record<string, [string, string]> = { ACTIVE: ["#E7F6EC", "#217A3B"], DRAFT: ["#FFF4E5", "#9A6400"], ARCHIVED: ["#EEF0F4", "#5A6474"] };
  const k = (s || "").toUpperCase();
  const c = m[k] ?? ["#EEF0F4", "#5A6474"];
  return <span style={{ background: c[0], color: c[1], borderRadius: 999, padding: "2px 9px", fontSize: 11, fontWeight: 800 }}>{k || "—"}</span>;
};
const Thumb = ({ src }: { src: string | null }) => src
  // eslint-disable-next-line @next/next/no-img-element
  ? <img src={src} alt="" width={40} height={40} style={{ width: 40, height: 40, objectFit: "cover", borderRadius: 8, border: "1px solid var(--line)", flexShrink: 0 }} />
  : <div style={{ width: 40, height: 40, borderRadius: 8, background: "#EEF0F4", flexShrink: 0 }} />;

export default function ShopifyCollectionsClient({ stores }: { stores: Store[] }) {
  const confirm = useConfirm();
  const [storeId, setStoreId] = useState(stores[0]?.id ?? "");
  const [cols, setCols] = useState<Col[]>([]);
  const [canEdit, setCanEdit] = useState(false);
  const [canDelete, setCanDelete] = useState(false);
  const [colsLoading, setColsLoading] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [activeId, setActiveId] = useState("");
  const [detail, setDetail] = useState<Detail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [msg, setMsg] = useState<{ text: string; ok: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [filter, setFilter] = useState("");
  const [pick, setPick] = useState<null | { sel: Record<string, boolean>; q: string }>(null);

  const flash = (text: string, ok = true) => { setMsg({ text, ok }); setTimeout(() => setMsg(null), 7000); };
  // Copy link cho khách (collection / sản phẩm) — seller dán vào bài đăng.
  const copyLink = async (url: string, what: string) => {
    let done = false;
    try { if (navigator.clipboard && navigator.clipboard.writeText) { await navigator.clipboard.writeText(url); done = true; } } catch { done = false; }
    if (!done) {
      try {
        const ta = document.createElement("textarea");
        ta.value = url; ta.setAttribute("readonly", ""); ta.style.position = "fixed"; ta.style.opacity = "0";
        document.body.appendChild(ta); ta.select(); done = document.execCommand("copy"); document.body.removeChild(ta);
      } catch { done = false; }
    }
    flash(done ? `✓ ${what} link copied: ${url}` : `✗ Could not copy — the link is ${url}`, done);
  };
  const post = async (body: Record<string, unknown>) => {
    const r = await fetch("/api/shopify-collections", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ storeId, ...body }) });
    return await r.json().catch(() => ({ ok: false, error: `HTTP ${r.status}` }));
  };

  const loadCols = useCallback(async (sid: string, keep?: string) => {
    if (!sid) return;
    setColsLoading(true); setLoadError("");
    if (!keep) { setActiveId(""); setDetail(null); }
    try {
      const j = await fetch(`/api/shopify-collections?storeId=${sid}`).then((r) => r.json());
      if (j.ok) { setCols(j.collections ?? []); setCanEdit(!!j.canEdit); setCanDelete(!!j.canDelete); }
      else { setCols([]); setCanEdit(false); setCanDelete(false); setLoadError(String(j.error ?? "Failed to load")); }
    } catch { setCols([]); setLoadError("Network error"); }
    setColsLoading(false);
  }, []);
  useEffect(() => { setFilter(""); setNewTitle(""); loadCols(storeId); }, [storeId, loadCols]);

  const openCol = async (id: string) => {
    setActiveId(id); setDetail(null); setDetailLoading(true); setPick(null);
    try {
      const j = await fetch(`/api/shopify-collections?storeId=${storeId}&collectionId=${encodeURIComponent(id)}`).then((r) => r.json());
      if (j.ok) {
        setDetail({ collection: j.collection, products: j.products ?? [], hidden: Number(j.hidden ?? 0), more: !!j.more, candidates: j.candidates ?? [], notPushed: Number(j.notPushed ?? 0) });
        // Số đếm bên trái lấy theo lần đọc mới nhất (số của Shopify có thể trễ vài giây sau khi thêm / gỡ).
        if (!j.more) setCols((list) => list.map((c) => c.id === id ? { ...c, products: (j.products ?? []).length + Number(j.hidden ?? 0) } : c));
      } else { flash("✗ " + (j.error ?? "Failed to load products"), false); setActiveId(""); }
    } catch { flash("✗ Network error", false); setActiveId(""); }
    setDetailLoading(false);
  };

  const createCol = async () => {
    const title = newTitle.replace(/\s+/g, " ").trim();
    if (!title || busy) return;
    setBusy(true);
    try {
      const j = await post({ action: "create", title });
      if (j.ok) {
        setNewTitle("");
        flash(j.note ? `✓ Created "${title}" · ${j.note}` : `✓ Created "${title}" and published it to the Online Store`, !j.note);
        await loadCols(storeId, "keep");
        if (j.id) openCol(String(j.id));
      } else flash("✗ " + (j.error ?? "Create failed"), false);
    } catch { flash("✗ Network error", false); }
    setBusy(false);
  };

  const deleteCol = async (c: Col) => {
    const n = c.products;
    const yes = await confirm({
      title: `Delete collection "${c.title}"`,
      message: `This deletes the collection on Shopify and cannot be undone.${n ? ` Its ${n} product${n === 1 ? "" : "s"} stay on the store` : " Products stay on the store"}, but menus and home page sections that point to /collections/${c.handle} will be empty.`,
      confirmText: "Delete collection", danger: true,
    });
    if (!yes) return;
    setBusy(true);
    try {
      const j = await post({ action: "delete", collectionId: c.id });
      if (j.ok) {
        flash(`✓ Deleted "${c.title}"`);
        setCols((list) => list.filter((x) => x.id !== c.id));
        if (activeId === c.id) { setActiveId(""); setDetail(null); }
      } else flash("✗ " + (j.error ?? "Delete failed"), false);
    } catch { flash("✗ Network error", false); }
    setBusy(false);
  };

  const removeProduct = async (p: ColProduct) => {
    if (!detail || !p.localId) return;
    setBusy(true);
    try {
      const j = await post({ action: "remove", collectionId: detail.collection.id, productIds: [p.localId] });
      if (j.ok) { flash(`✓ Removed from "${detail.collection.title}"`); await openCol(detail.collection.id); }
      else flash("✗ " + (j.error ?? "Remove failed"), false);
    } catch { flash("✗ Network error", false); }
    setBusy(false);
  };

  const doAdd = async () => {
    if (!detail || !pick) return;
    const ids = detail.candidates.filter((r) => pick.sel[r.id]).map((r) => r.id);
    if (!ids.length) return;
    setBusy(true);
    let done = 0; let err = "";
    try {
      for (let i = 0; i < ids.length && !err; i += 250) {
        const j = await post({ action: "add", collectionId: detail.collection.id, productIds: ids.slice(i, i + 250) });
        if (j.ok) done += Number(j.done ?? 0); else err = String(j.error ?? "Add failed");
      }
    } catch { err = "Network error"; }
    if (done) flash(`${err ? "⚠" : "✓"} Added ${done} of ${ids.length} product${ids.length === 1 ? "" : "s"} to "${detail.collection.title}"${err ? " · " + err : ""}`, !err);
    else flash("✗ " + err, false);
    setPick(null);
    if (done) await openCol(detail.collection.id);
    setBusy(false);
  };

  const shownCols = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return q ? cols.filter((c) => c.title.toLowerCase().indexOf(q) >= 0 || c.handle.toLowerCase().indexOf(q) >= 0) : cols;
  }, [cols, filter]);
  const pickList = useMemo(() => {
    if (!pick || !detail) return [] as Candidate[];
    const q = pick.q.trim().toLowerCase();
    return q ? detail.candidates.filter((r) => r.title.toLowerCase().indexOf(q) >= 0) : detail.candidates;
  }, [pick, detail]);
  const pickCount = pick ? Object.keys(pick.sel).filter((k) => pick.sel[k]).length : 0;
  const active = cols.filter((c) => c.id === activeId)[0] ?? null;
  const manual = detail?.collection.kind === "manual";

  return (
    <div style={{ maxWidth: 1180, margin: "0 auto", padding: "0 4px" }}>
      <div style={{ ...card, display: "flex", alignItems: "center", gap: 14, padding: "16px 20px", marginBottom: 14, flexWrap: "wrap" }}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/marketplaces/shopify.png" alt="Shopify" width={38} height={38} style={{ width: 38, height: 38, objectFit: "contain", display: "block", flexShrink: 0 }} />
        <div>
          <div style={{ fontSize: 19, fontWeight: 800 }}>Manage Collections · Shopify</div>
          <div style={{ fontSize: 12.5, color: "var(--muted)", fontWeight: 600 }}>Read live from Shopify. Create and delete collections, add and remove products.</div>
        </div>
        <div style={{ marginLeft: "auto", display: "flex", gap: 10, alignItems: "center" }}>
          <select value={storeId} aria-label="Store" onChange={(e) => setStoreId(e.target.value)} style={{ ...inp, width: "auto", minWidth: 170 }}>
            {stores.length === 0 && <option value="">No Shopify store</option>}
            {stores.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
          <button onClick={() => loadCols(storeId)} disabled={colsLoading || !storeId} style={{ ...ghost, opacity: colsLoading ? .6 : 1 }}>{colsLoading ? "Loading…" : "Refresh"}</button>
        </div>
      </div>

      {msg && <div role="status" style={{ fontSize: 13, padding: "9px 13px", borderRadius: 10, marginBottom: 12, background: msg.ok ? "#E7F6EC" : "var(--red-soft)", color: msg.ok ? "#217A3B" : "var(--red)", fontWeight: 600 }}>{msg.text}</div>}
      {stores.length === 0 && <div style={{ ...card, padding: 30, textAlign: "center", color: "var(--muted)", fontSize: 13.5 }}>No Shopify store is assigned to you yet.</div>}

      {stores.length > 0 && (
        <div style={{ display: "grid", gridTemplateColumns: "340px 1fr", gap: 14, alignItems: "start" }} className="m-stack-sm">
          {/* Trái: collections */}
          <div style={{ ...card, padding: 14 }}>
            <div style={{ fontSize: 11.5, fontWeight: 800, color: "var(--muted)", textTransform: "uppercase", letterSpacing: ".4px", marginBottom: 10 }}>Collections ({cols.length})</div>
            {canEdit && (
              <div style={{ display: "flex", gap: 8, marginBottom: 10 }}>
                <input value={newTitle} maxLength={255} aria-label="New collection title" onChange={(e) => setNewTitle(e.target.value)} placeholder="New collection title" onKeyDown={(e) => { if (e.key === "Enter") createCol(); }} style={{ ...inp, flex: 1, minWidth: 0 }} />
                <button onClick={createCol} disabled={busy || !newTitle.trim()} style={{ ...btn(SHOP_GREEN, "#fff"), opacity: busy || !newTitle.trim() ? .5 : 1, whiteSpace: "nowrap" }}>Create</button>
              </div>
            )}
            {cols.length > 10 && <input value={filter} aria-label="Filter collections" onChange={(e) => setFilter(e.target.value)} placeholder="Filter collections" style={{ ...inp, width: "100%", marginBottom: 10 }} />}
            {colsLoading ? <div style={{ color: "var(--muted)", fontSize: 13, padding: 8 }}>Loading…</div>
              : loadError ? <div style={{ color: "var(--red)", fontSize: 13, padding: 8, lineHeight: 1.5 }}>{loadError}</div>
              : cols.length === 0 ? <div style={{ color: "var(--muted)", fontSize: 13, padding: 8 }}>No collections on this store yet{canEdit ? ". Create one above." : "."}</div>
              : shownCols.length === 0 ? <div style={{ color: "var(--muted)", fontSize: 13, padding: 8 }}>No collection matches the filter.</div>
              : <div style={{ display: "grid", gap: 4 }}>
                  {shownCols.map((c) => (
                    <div key={c.id} role="button" tabIndex={0} onClick={() => openCol(c.id)} onKeyDown={(e) => { if (e.key === "Enter") openCol(c.id); }}
                      style={{ display: "flex", alignItems: "center", gap: 8, padding: "9px 10px", borderRadius: 10, cursor: "pointer", background: activeId === c.id ? "#F1F7EC" : "transparent", border: activeId === c.id ? "1px solid #CFE2BF" : "1px solid transparent" }}>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ fontWeight: 700, fontSize: 13.5, color: activeId === c.id ? "#3F6B25" : "#14213D", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{c.title}</div>
                        <div style={{ fontSize: 11.5, color: "var(--muted)" }}>
                          {c.kind === "manual" ? "Manual" : "Automated"}{c.products != null ? ` · ${c.products} product${c.products === 1 ? "" : "s"}` : ""}{c.published === false ? " · not on Online Store" : ""}
                        </div>
                      </div>
                      {c.url && <button onClick={(e) => { e.stopPropagation(); copyLink(c.url as string, "Collection"); }} title="Copy collection link" aria-label={`Copy link of ${c.title}`} style={{ ...iconBtn, width: 28, height: 28, color: SHOP_GREEN }}><IconLink width={14} height={14} /></button>}
                      {canDelete && (
                        <button onClick={(e) => { e.stopPropagation(); deleteCol(c); }} disabled={busy} title="Delete this collection on Shopify" aria-label={`Delete ${c.title}`} style={{ ...iconBtn, width: 28, height: 28, color: "var(--red)", borderColor: "#F3C9C9" }}><IconTrash width={14} height={14} /></button>
                      )}
                    </div>
                  ))}
                </div>}
          </div>

          {/* Phải: sản phẩm trong collection */}
          <div style={{ ...card, padding: 16, minHeight: 240 }}>
            {!activeId ? (
              <div style={{ color: "var(--muted)", fontSize: 13.5, padding: "60px 0", textAlign: "center" }}>Select a collection on the left to see its products.</div>
            ) : detailLoading || !detail ? (
              <div style={{ color: "var(--muted)", fontSize: 13, padding: 12 }}>Loading {active ? `"${active.title}"` : "collection"}…</div>
            ) : (
              <>
                <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 12, flexWrap: "wrap" }}>
                  <div style={{ fontWeight: 800, fontSize: 16, color: "#14213D" }}>{detail.collection.title} <span style={{ color: "var(--muted)", fontWeight: 600, fontSize: 13 }}>({detail.products.length + detail.hidden}{detail.more ? "+" : ""})</span></div>
                  <span style={{ background: manual ? "#EEF3FF" : "#F1F1F4", color: manual ? "#3A5BC7" : "#5A6474", borderRadius: 999, padding: "3px 11px", fontSize: 11.5, fontWeight: 800 }}>{manual ? "Manual" : "Automated"}</span>
                  {detail.collection.url && <a href={detail.collection.url} target="_blank" rel="noreferrer" title="Open on the storefront" aria-label="Open collection on the storefront" style={{ ...iconBtn, color: SHOP_GREEN }}><IconEyeOpen width={15} height={15} /></a>}
                  {detail.collection.url && <button onClick={() => copyLink(detail.collection.url as string, "Collection")} title="Copy collection link" aria-label="Copy collection link" style={{ ...iconBtn, color: SHOP_GREEN }}><IconLink width={14} height={14} /></button>}
                  {/* v762 · nút thêm sản phẩm đặt NGAY cạnh tên collection (trước nằm tít mép phải, dễ sót) */}
                  {canEdit && manual && <button onClick={() => setPick({ sel: {}, q: "" })} disabled={busy} style={{ ...btn(SHOP_GREEN, "#fff"), display: "inline-flex", alignItems: "center", gap: 6, padding: "7px 14px", opacity: busy ? .6 : 1 }}><IconPlus width={14} height={14} />Add products</button>}
                </div>
                {!manual && <div style={{ fontSize: 12.5, color: "var(--muted)", background: "#F7F8FA", border: "1px solid var(--line)", borderRadius: 10, padding: "9px 12px", marginBottom: 12, lineHeight: 1.5 }}>Automated collection: Shopify fills it by its conditions, so products cannot be added or removed here. Change the conditions in Shopify admin.</div>}
                {detail.products.length === 0 && detail.hidden === 0 ? (
                    <div style={{ color: "var(--muted)", fontSize: 13, padding: "26px 12px", textAlign: "center", border: "1px dashed var(--line)", borderRadius: 12 }}>
                      <div>No products in this collection yet.</div>
                      {canEdit && manual && <button onClick={() => setPick({ sel: {}, q: "" })} disabled={busy} style={{ ...ghost, display: "inline-flex", alignItems: "center", gap: 6, marginTop: 10 }}><IconPlus width={14} height={14} />Add products</button>}
                    </div>
                  )
                  : <div style={{ display: "grid", gap: 6 }}>
                      {detail.products.map((it) => (
                        <div key={it.gid} style={{ display: "flex", alignItems: "center", gap: 12, border: "1px solid var(--line)", borderRadius: 10, padding: "8px 12px" }}>
                          <Thumb src={it.thumb} />
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <div style={{ fontWeight: 700, fontSize: 13.5, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{it.title}</div>
                            <div style={{ fontSize: 11.5, color: "var(--muted)" }}>{it.localId ? (it.owner ?? "No owner") : "Not in FUSION yet — run Sync in Manage Products"}</div>
                          </div>
                          {statusChip(it.status)}
                          {it.url && <a href={it.url} target="_blank" rel="noreferrer" title="Open on the storefront" aria-label={`Open ${it.title} on the storefront`} style={{ ...iconBtn, color: SHOP_GREEN }}><IconEyeOpen width={15} height={15} /></a>}
                          {it.url && <button onClick={() => copyLink(it.url as string, "Product")} title="Copy product link" aria-label={`Copy link of ${it.title}`} style={{ ...iconBtn, color: SHOP_GREEN }}><IconLink width={14} height={14} /></button>}
                          {it.canRemove && <button onClick={() => removeProduct(it)} disabled={busy} title="Remove from this collection" aria-label={`Remove ${it.title} from this collection`} style={{ ...iconBtn, color: "var(--red)", borderColor: "#F3C9C9" }}><IconTrash width={14} height={14} /></button>}
                        </div>
                      ))}
                    </div>}
                {canEdit && manual && detail.products.length > 6 && <button onClick={() => setPick({ sel: {}, q: "" })} disabled={busy} style={{ ...ghost, display: "inline-flex", alignItems: "center", gap: 6, marginTop: 10 }}><IconPlus width={14} height={14} />Add products</button>}
                {detail.hidden > 0 && <div style={{ fontSize: 12.5, color: "var(--muted)", marginTop: 10 }}>{detail.hidden} more product{detail.hidden === 1 ? "" : "s"} in this collection belong{detail.hidden === 1 ? "s" : ""} to other sellers.</div>}
                {detail.more && <div style={{ fontSize: 12.5, color: "var(--muted)", marginTop: 10 }}>Showing the first 1,000 products.</div>}
              </>
            )}
          </div>
        </div>
      )}

      {/* + Add products */}
      {pick && detail && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(10,14,20,.45)", zIndex: 3000, display: "flex", alignItems: "center", justifyContent: "center", padding: 20 }} onClick={() => !busy && setPick(null)}>
          <div style={{ background: "#fff", width: 640, maxWidth: "96vw", maxHeight: "88vh", borderRadius: 16, padding: 22, display: "flex", flexDirection: "column", boxShadow: "0 24px 60px rgba(16,24,40,.24)" }} onClick={(e) => e.stopPropagation()}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 12 }}>
              <b style={{ fontSize: 16 }}>Add products to {detail.collection.title}</b>
              <button onClick={() => !busy && setPick(null)} aria-label="Close" style={{ border: "none", background: "#F3F4F6", borderRadius: 9, width: 30, height: 30, cursor: "pointer", fontSize: 16, color: "var(--muted)" }}>×</button>
            </div>
            {detail.candidates.length === 0 ? (
              <div style={{ color: "var(--muted)", fontSize: 13.5, padding: "18px 4px", lineHeight: 1.6 }}>
                No listing left to add.{detail.notPushed > 0 ? ` ${detail.notPushed} of your listings are still drafts in FUSION — Push them to Shopify first.` : ""}
              </div>
            ) : (
              <>
                <input value={pick.q} autoFocus aria-label="Search products" onChange={(e) => setPick({ sel: pick.sel, q: e.target.value })} placeholder="Search by title" style={{ ...inp, width: "100%", marginBottom: 10 }} />
                <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 8, fontSize: 12.5, color: "var(--muted)" }}>
                  <span>{pickList.length} listing{pickList.length === 1 ? "" : "s"}{pickCount ? ` · ${pickCount} selected` : ""}</span>
                  <button onClick={() => { const sel: Record<string, boolean> = {}; for (const k of Object.keys(pick.sel)) sel[k] = pick.sel[k]; for (let i = 0; i < pickList.length; i++) sel[pickList[i].id] = true; setPick({ sel, q: pick.q }); }} style={{ border: 0, background: "none", color: SHOP_GREEN, fontWeight: 700, fontSize: 12.5, cursor: "pointer", padding: 0 }}>Select all {pickList.length}</button>
                  {pickCount > 0 && <button onClick={() => setPick({ sel: {}, q: pick.q })} style={{ border: 0, background: "none", color: "var(--muted)", fontWeight: 700, fontSize: 12.5, cursor: "pointer", padding: 0 }}>Clear</button>}
                </div>
                <div style={{ overflowY: "auto", flex: 1, minHeight: 120, display: "grid", gap: 4, alignContent: "start" }}>
                  {pickList.slice(0, PICK_SHOWN).map((r) => (
                    <label key={r.id} style={{ display: "flex", alignItems: "center", gap: 10, border: "1px solid var(--line)", borderRadius: 10, padding: "7px 10px", cursor: "pointer", background: pick.sel[r.id] ? "#F1F7EC" : "#fff" }}>
                      <input type="checkbox" checked={!!pick.sel[r.id]} onChange={(e) => { const sel: Record<string, boolean> = {}; for (const k of Object.keys(pick.sel)) sel[k] = pick.sel[k]; sel[r.id] = e.target.checked; setPick({ sel, q: pick.q }); }} />
                      <Thumb src={r.thumb} />
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ fontWeight: 700, fontSize: 13, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{r.title}</div>
                        {r.owner && <div style={{ fontSize: 11.5, color: "var(--muted)" }}>{r.owner}</div>}
                      </div>
                      {statusChip(r.status)}
                    </label>
                  ))}
                  {pickList.length > PICK_SHOWN && <div style={{ fontSize: 12.5, color: "var(--muted)", padding: "6px 4px" }}>Showing the first {PICK_SHOWN}. Search to narrow the list; Select all still takes every match.</div>}
                  {pickList.length === 0 && <div style={{ fontSize: 13, color: "var(--muted)", padding: "10px 4px" }}>No listing matches the search.</div>}
                </div>
                {detail.notPushed > 0 && <div style={{ fontSize: 12, color: "var(--muted)", marginTop: 8 }}>{detail.notPushed} draft{detail.notPushed === 1 ? " is" : "s are"} not listed here because {detail.notPushed === 1 ? "it is" : "they are"} not on Shopify yet.</div>}
              </>
            )}
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 14 }}>
              <button onClick={() => setPick(null)} disabled={busy} style={ghost}>Cancel</button>
              {detail.candidates.length > 0 && <button onClick={doAdd} disabled={busy || !pickCount} style={{ ...btn(SHOP_GREEN, "#fff"), opacity: busy || !pickCount ? .5 : 1 }}>{busy ? "Adding…" : `Add ${pickCount || ""} product${pickCount === 1 ? "" : "s"}`.replace("  ", " ")}</button>}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
