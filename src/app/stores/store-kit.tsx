"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { useConfirm, usePrompt } from "@/components/confirm-provider";
import { CloneCatalog } from "./store-clone";

// v748 · STORE TEMPLATE — mở từ phần setting của 1 store Shopify (trang Stores).
// Trên cùng là LAUNCH CHECKLIST (mọi việc cần xong để store mới bán được), rồi 3 khối:
// (1) thông tin thật của store · (2) chọn mục rồi publish lên Shopify · (3) admin sửa bộ template.
// Giao diện tiếng Anh như phần còn lại của modal store; không emoji, dùng style sẵn của FUSION.

type Profile = { kit: string; brand: string; domain: string; company: string; address: string; email: string; phone: string; hours: string; state: string; aboutIntro: string };
type Field = { key: keyof Profile; label: string; required: boolean; hint: string; multiline?: boolean };
type Item = { key: string; label: string; kind: string; path: string };
type LiveItem = { key: string; exists: boolean; id: string | null; chars: number; url: string | null; stale?: boolean; replaceable?: boolean };
type Live = { shop: { name: string; domain: string; email: string } | null; scopes: string[] | null; missingScopes: string[]; items: LiveItem[]; errors: string[] };
type Result = { key: string; label: string; status: "written" | "skipped" | "error"; detail: string };
type Check = { key: string; group: string; label: string; hint: string; auto: boolean; done: boolean | null; detail: string; action?: "webhooks" | "publish" };
type Other = { id: string; name: string; company: string; address: string; phone: string; hours: string; state: string; kit: string };
type State = {
  migrated: boolean; storeName: string; connected: boolean; checklist: Check[]; profile: Profile; hasProfile: boolean;
  suggest: { brand: string; domain: string; email: string } | null;
  applied: { at: string; by: string; kit: string; results: Result[] } | null;
  published?: Record<string, string>; // v750 · mục FUSION đã publish lên store này (key → thời điểm)
  live: Live | null; liveError: string; kits: { id: string; name: string }[]; items: Item[]; fields: Field[];
  others: Other[]; canEditTemplates: boolean; canWrite: boolean;
};
type KitFull = { id: string; name: string; builtin: boolean; edited: string[]; items: Record<string, { title: string; body: string }> };

const inp: React.CSSProperties = { width: "100%", padding: "8px 11px", border: "1px solid var(--line)", borderRadius: 10, fontSize: 13, background: "#fff" };
const ghost: React.CSSProperties = { background: "#fff", color: "var(--ink)", border: "1px solid var(--line)", borderRadius: 10, padding: "7px 13px", fontSize: 12.5, fontWeight: 600, cursor: "pointer" };
const th: React.CSSProperties = { textAlign: "left", fontSize: 11, fontWeight: 700, color: "var(--muted)", textTransform: "uppercase", letterSpacing: 0.3, padding: "7px 8px", borderBottom: "1px solid var(--line)" };
const td: React.CSSProperties = { fontSize: 12.5, padding: "8px 8px", borderBottom: "1px solid var(--line)", verticalAlign: "middle" };
const h3: React.CSSProperties = { fontSize: 13.5, fontWeight: 800, margin: "0 0 4px" };
const sub: React.CSSProperties = { fontSize: 11.5, color: "var(--muted)", margin: "0 0 10px", lineHeight: 1.5 };
const note = (tone: "warn" | "bad" | "info"): React.CSSProperties => ({
  fontSize: 12, lineHeight: 1.5, borderRadius: 10, padding: "8px 11px", margin: "0 0 10px",
  background: tone === "bad" ? "var(--red-soft)" : tone === "warn" ? "#FFF6E5" : "var(--blue-soft)",
  color: tone === "bad" ? "var(--red)" : tone === "warn" ? "#8A5A00" : "var(--blue)",
});
const post = (url: string, method: string, body: unknown) =>
  fetch(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
    .then((r) => r.json()).catch(() => ({ ok: false, error: "network" }));

export function StoreKitModal({ storeId, close, flash }: { storeId: string; close: () => void; flash: (m: string) => void }) {
  const confirm = useConfirm();
  const prompt = usePrompt();
  const [st, setSt] = useState<State | null>(null);
  const [loadErr, setLoadErr] = useState("");
  const [p, setP] = useState<Profile | null>(null);
  const [dirty, setDirty] = useState(false);
  const [sel, setSel] = useState<string[]>([]);
  const [overwrite, setOverwrite] = useState(false);
  const [busy, setBusy] = useState("");
  const [results, setResults] = useState<Result[] | null>(null);
  const [preview, setPreview] = useState<{ key: string; title: string; html: string; missing: string[] } | null>(null);

  const liveOf = (live: Live | null, key: string) => (live ? live.items.filter((x) => x.key === key)[0] : undefined);
  // Mặc định chỉ tick mục store CHƯA có → publish lần đầu không đè gì.
  // v764 · thêm: MENU đang có nhưng link đã cũ so với bộ mẫu (vd thiếu Track Your Order) và thay được mà không cần ghi đè
  // (FUSION từng publish, hoặc menu đầu trang còn mặc định) → cũng tick sẵn, để bấm Publish là link hiện ra.
  const defaultSel = (s: State) => (s.live ? s.items.filter((it) => {
    const lv = liveOf(s.live, it.key);
    if (!lv?.exists) return true;
    return !!lv.stale && (!!lv.replaceable || !!(s.published && s.published[it.key]));
  }).map((it) => it.key) : []);

  const load = useCallback(() => {
    setLoadErr("");
    fetch(`/api/store-kit/store?storeId=${storeId}`).then((r) => r.json()).then((j) => {
      if (!j.ok) { setLoadErr(j.error ?? "Cannot load"); return; }
      const s = j as State;
      const prof = { ...s.profile };
      let filled = false;
      // Store chưa có profile → điền sẵn tên shop / domain / email lấy từ Shopify để seller chỉ phải xem lại.
      if (!s.hasProfile && s.suggest) {
        if (!prof.brand && s.suggest.brand) { prof.brand = s.suggest.brand; filled = true; }
        if (!prof.domain && s.suggest.domain) { prof.domain = s.suggest.domain; filled = true; }
        if (!prof.email && s.suggest.email) { prof.email = s.suggest.email; filled = true; }
      }
      setSt(s); setP(prof); setDirty(filled); setSel(defaultSel(s));
    }).catch(() => setLoadErr("network"));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storeId]);
  useEffect(() => { load(); }, [load]);

  // Admin vừa thêm/xoá/sửa bộ template → chỉ nạp lại DANH SÁCH bộ (không nạp lại cả form, kẻo mất phần đang gõ dở).
  const refreshKits = useCallback(() => {
    fetch("/api/store-kit").then((r) => r.json()).then((j) => {
      if (!j.ok) return;
      const kits = ((j.kits ?? []) as { id: string; name: string }[]).map((k) => ({ id: k.id, name: k.name }));
      setSt((cur) => (cur ? { ...cur, kits } : cur));
    }).catch(() => {});
  }, []);

  const set = (k: keyof Profile, v: string) => { if (!p) return; setP({ ...p, [k]: v }); setDirty(true); };
  const copyFrom = (id: string) => {
    if (!st || !p) return;
    const o = st.others.filter((x) => x.id === id)[0];
    if (!o) return;
    setP({ ...p, company: o.company, address: o.address, phone: o.phone, hours: o.hours, state: o.state, kit: o.kit });
    setDirty(true);
  };

  const save = async () => {
    if (!p) return;
    setBusy("save");
    const j = await post("/api/store-kit/store", "PUT", { storeId, profile: p });
    setBusy("");
    if (!j.ok) { flash("✗ " + (j.error ?? "Error")); return; }
    setP(j.profile as Profile); setDirty(false);
    const probs = (j.problems ?? []) as string[];
    flash(probs.length ? "Saved — still missing: " + probs.join(" · ") : "✓ Store details saved");
  };

  const openPreview = async (key: string) => {
    if (!p) return;
    setBusy("preview:" + key);
    const j = await post("/api/store-kit/store", "POST", { storeId, action: "preview", key, profile: p });
    setBusy("");
    if (!j.ok) { flash("✗ " + (j.error ?? "Error")); return; }
    setPreview({ key, title: String(j.title ?? ""), html: String(j.html ?? ""), missing: (j.missing ?? []) as string[] });
  };

  // v750 · mục FUSION đã publish trước đây (own) được publish LẠI theo thông tin mới mà không cần bật ghi đè.
  const own = (key: string) => !!(st && st.published && st.published[key]);
  const ownKeys = st ? st.items.filter((it) => own(it.key) && liveOf(st.live, it.key)?.exists).map((it) => it.key) : [];

  const publish = async (only?: string[]) => {
    const keys = only ?? sel;
    if (!st || !p || !keys.length) return;
    const picked = st.items.filter((it) => keys.indexOf(it.key) >= 0);
    const labels = picked.map((it) => it.label);
    const exists = picked.filter((it) => liveOf(st.live, it.key)?.exists);
    const updating = exists.filter((it) => own(it.key)).map((it) => it.label);                 // do FUSION publish → cập nhật
    const replacing = overwrite ? exists.filter((it) => !own(it.key)).map((it) => it.label) : []; // nội dung người khác viết → thay
    const yes = await confirm({
      title: `Publish to ${st.storeName}`,
      message: `${labels.length} item(s) will be written to this Shopify store: ${labels.join(", ")}.` +
        (updating.length ? ` Updated with the current store details: ${updating.join(", ")}.` : "") +
        (replacing.length ? ` EXISTING content not written by FUSION will be REPLACED for: ${replacing.join(", ")}.` : "") +
        (!updating.length && !replacing.length ? " Items the store already has are left untouched." : ""),
      confirmText: "Publish", danger: replacing.length > 0,
    });
    if (!yes) return;
    setBusy("publish"); setResults(null);
    const j = await post("/api/store-kit/store", "POST", { storeId, action: "apply", keys, overwrite, profile: p });
    setBusy("");
    if (!j.results) { flash("✗ " + (j.error ?? "Error")); return; }
    const rs = j.results as Result[];
    setResults(rs); setDirty(false); setOverwrite(false);
    const next: State = { ...st, live: (j.live as Live | null) ?? st.live, applied: j.applied ?? st.applied, hasProfile: true, checklist: (j.checklist as Check[] | undefined) ?? st.checklist, published: (j.published as Record<string, string> | undefined) ?? st.published };
    setSt(next);
    setSel(rs.filter((r) => r.status === "error").map((r) => r.key));
    const w = rs.filter((r) => r.status === "written").length, e = rs.filter((r) => r.status === "error").length;
    flash(e ? `✗ ${e} failed · ${w} published` : `✓ ${w} published`);
  };

  // v750 · nút hành động ngay trong checklist: đăng ký webhook đơn hàng / nhảy xuống mục Publish.
  const publishRef = useRef<HTMLDivElement | null>(null);
  const doAction = async (action: string) => {
    if (action === "publish") { if (publishRef.current) publishRef.current.scrollIntoView({ behavior: "smooth", block: "start" }); return; }
    if (action !== "webhooks") return;
    setBusy("webhooks");
    const j = await post("/api/shopify/register-webhooks", "POST", { storeId });
    setBusy("");
    const r0 = ((j.results ?? []) as { error?: string }[])[0];
    if (j.ok) { flash("✓ Order webhooks registered"); load(); }
    else flash("✗ " + (r0?.error ?? j.error ?? "Error"));
  };

  // Tick/bỏ tick 1 bước LÀM TAY → lưu ngay (bước tự kiểm tra thì không tick được).
  const tickCheck = async (key: string, on: boolean) => {
    if (!st) return;
    const list = st.checklist.map((c) => (c.key === key ? { ...c, done: on } : c));
    setSt({ ...st, checklist: list });
    const checks: Record<string, boolean> = {};
    list.forEach((c) => { if (!c.auto && c.done) checks[c.key] = true; });
    const j = await post("/api/store-kit/store", "PUT", { storeId, checks });
    if (!j.ok) { flash("✗ " + (j.error ?? "Error")); load(); }
  };

  const toggle = (key: string) => setSel((cur) => (cur.indexOf(key) >= 0 ? cur.filter((k) => k !== key) : cur.concat([key])));
  const resOf = (key: string) => (results ? results.filter((r) => r.key === key)[0] : undefined);

  return (
    <div style={{ position: "fixed", inset: 0, background: "rgba(42,48,60,.5)", zIndex: 120, display: "flex", alignItems: "center", justifyContent: "center", padding: 20 }} onClick={close}>
      <div className="modal-card" style={{ background: "#fff", borderRadius: 16, width: 860, maxWidth: "96vw", maxHeight: "92vh", overflowY: "auto", padding: 24 }} onClick={(e) => e.stopPropagation()}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 14 }}>
          <b style={{ fontSize: 15 }}>Store template{st ? ` · ${st.storeName}` : ""}</b>
          <button onClick={close} style={{ background: "none", border: "none", fontSize: 17, cursor: "pointer", color: "var(--muted)" }}>✕</button>
        </div>

        {loadErr && <div style={note("bad")}>{loadErr}</div>}
        {!st && !loadErr && <div style={{ fontSize: 13, color: "var(--muted)", padding: "20px 0" }}>Loading…</div>}

        {st && p && (
          <>
            {!st.migrated && <div style={note("warn")}>Database is not ready: run <b>MIGRATION_v748_store_kit.sql</b> in Supabase, then reopen this window.</div>}
            {!st.connected && <div style={note("warn")}>This store has no Shopify app yet. In the store settings: <b>Save app</b> → <b>Check connection</b>, then come back.</div>}

            <Checklist list={st.checklist} canWrite={st.canWrite && st.migrated} onTick={tickCheck} onAction={doAction} busy={busy} />

            {/* 1 · Store details */}
            <div className="card" style={{ padding: "14px 16px", marginBottom: 14 }}>
              <div style={h3}>1 · Store details</div>
              <p style={sub}>These values are printed inside every policy and page. Use the company that really operates this store.</p>
              <div className="m-stack-sm" style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "10px 14px" }}>
                <label style={{ display: "block" }}>
                  <span style={{ fontSize: 12, fontWeight: 600, color: "var(--muted)", display: "block", marginBottom: 4 }}>Template</span>
                  <select value={p.kit} onChange={(e) => set("kit", e.target.value)} style={inp}>
                    {st.kits.map((k) => <option key={k.id} value={k.id}>{k.name}</option>)}
                  </select>
                </label>
                <label style={{ display: "block" }}>
                  <span style={{ fontSize: 12, fontWeight: 600, color: "var(--muted)", display: "block", marginBottom: 4 }}>Copy company details from</span>
                  <select value="" onChange={(e) => copyFrom(e.target.value)} style={inp} disabled={!st.others.length}>
                    <option value="">{st.others.length ? "Choose a store…" : "No other store has details yet"}</option>
                    {st.others.map((o) => <option key={o.id} value={o.id}>{o.name} — {o.company}</option>)}
                  </select>
                </label>
                {st.fields.map((f) => (
                  <label key={f.key} style={{ display: "block", gridColumn: f.multiline ? "1 / -1" : undefined }}>
                    <span style={{ fontSize: 12, fontWeight: 600, color: "var(--muted)", display: "block", marginBottom: 4 }}>{f.label}{f.required ? " *" : ""}</span>
                    {f.multiline
                      ? <textarea value={p[f.key]} onChange={(e) => set(f.key, e.target.value)} placeholder={f.hint} rows={f.key === "address" ? 3 : 2} style={{ ...inp, resize: "vertical", fontFamily: "inherit" }} />
                      : <input value={p[f.key]} onChange={(e) => set(f.key, e.target.value)} placeholder={f.hint} style={inp} autoComplete="off" data-lpignore="true" data-1p-ignore />}
                  </label>
                ))}
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 10, marginTop: 12 }}>
                <button onClick={save} disabled={!!busy || !st.canWrite || !st.migrated} style={{ ...ghost, opacity: busy || !st.canWrite || !st.migrated ? 0.6 : 1 }}>{busy === "save" ? "Saving…" : "Save details"}</button>
                {dirty && <span style={{ fontSize: 11.5, color: "#8A5A00", fontWeight: 600 }}>Unsaved changes</span>}
              </div>
            </div>

            {/* 2 · Publish */}
            <div ref={publishRef} className="card" style={{ padding: "14px 16px", marginBottom: 14 }}>
              <div style={h3}>2 · Publish to Shopify</div>
              <p style={sub}>Policies go to Settings → Policies, pages to Online Store → Pages, and two footer menus are created with fixed handles (<b>fusion-policies</b>, <b>fusion-info</b>) so one master theme works on every store. The header menu (<b>main-menu</b>) is set to Home, About Us, Contact Us, Track Your Order while it is still Shopify&apos;s default; a menu you built yourself is only replaced with the switch below. When a page is published, the menus that link to it are refreshed in the same run. Theme and logo are not touched.</p>
              {st.live && st.live.missingScopes.length > 0 && (
                <div style={note("warn")}>
                  The store&apos;s app is missing access: <b>{st.live.missingScopes.join(", ")}</b>. Add these scopes in the Shopify Dev Dashboard, release a new version of the app, then reopen this window.
                </div>
              )}
              {st.liveError && <div style={note("bad")}>Cannot read the store: {st.liveError}</div>}
              {st.live && st.live.errors.map((e, i) => <div key={i} style={note("bad")}>{e}</div>)}

              <table style={{ width: "100%", borderCollapse: "collapse", marginBottom: 10, tableLayout: "fixed" }}>
                <thead>
                  <tr><th style={{ ...th, width: 30 }} /><th style={{ ...th, width: "33%" }}>Item</th><th style={{ ...th, width: 62 }}>Type</th><th style={{ ...th, width: 170 }}>On store now</th><th style={th}>Result</th><th style={{ ...th, width: 84 }} /></tr>
                </thead>
                <tbody>
                  {st.items.map((it) => {
                    const lv = liveOf(st.live, it.key);
                    const locked = !!lv?.exists && !overwrite && !own(it.key) && !lv?.replaceable; // mục FUSION tự publish (hoặc menu thay được) thì luôn chọn lại được
                    const menuStale = it.kind === "menu" && !!lv?.exists && !!lv.stale;
                    const r = resOf(it.key);
                    return (
                      <tr key={it.key}>
                        <td style={td}><input type="checkbox" checked={sel.indexOf(it.key) >= 0 && !locked} disabled={locked || !st.live} onChange={() => toggle(it.key)} /></td>
                        <td style={td}><b>{it.label}</b><div style={{ fontSize: 11, color: "var(--muted)" }}>{it.path}</div></td>
                        <td style={{ ...td, textTransform: "capitalize" }}>{it.kind}</td>
                        <td style={td}>
                          {!st.live ? <span style={{ color: "var(--muted)" }}>—</span>
                            : menuStale && (own(it.key) || lv?.replaceable) ? <span style={{ color: "#8A5A00", fontWeight: 600 }}>Links out of date</span>
                            : menuStale ? <span style={{ color: "#8A5A00", fontWeight: 600 }}>Custom menu</span>
                            : lv?.exists && own(it.key) ? <span style={{ color: "#2E7D46", fontWeight: 600 }}>Published by FUSION</span>
                            : it.kind === "menu" && lv?.exists && lv.replaceable ? <span style={{ color: "#2E7D46", fontWeight: 600 }}>Up to date</span>
                            : lv?.exists ? <span style={{ color: "#8A5A00", fontWeight: 600 }}>{it.kind === "policy" ? `Has content (${lv.chars.toLocaleString()} chars)` : "Exists"}</span>
                            : <span style={{ color: "var(--muted)" }}>Empty</span>}
                        </td>
                        <td style={td}>
                          {r && <span style={{ fontWeight: 600, color: r.status === "written" ? "#2E7D46" : r.status === "error" ? "var(--red)" : "var(--muted)" }} title={r.detail}>
                            {r.status === "written" ? "Published" : r.status === "skipped" ? "Skipped" : "Failed"}{r.status === "error" ? ` — ${r.detail.length > 110 ? r.detail.slice(0, 110) + "…" : r.detail}` : ""}
                          </span>}
                        </td>
                        <td style={{ ...td, textAlign: "right" }}>
                          {it.kind !== "menu" && <button onClick={() => openPreview(it.key)} disabled={!!busy} style={{ ...ghost, padding: "4px 9px", fontSize: 11.5 }}>{busy === "preview:" + it.key ? "…" : "Preview"}</button>}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>

              <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12.5, marginBottom: 10 }}>
                <input type="checkbox" checked={overwrite} onChange={(e) => { setOverwrite(e.target.checked); if (!e.target.checked) setSel((cur) => cur.filter((k) => !liveOf(st.live, k)?.exists || own(k) || !!liveOf(st.live, k)?.replaceable)); }} />
                <span>Allow replacing content FUSION did not write <span style={{ color: "var(--muted)" }}>(off = only empty items and items FUSION published)</span></span>
              </label>

              <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
                <button onClick={() => { publish(); }} disabled={!!busy || !sel.length || !st.connected || !st.canWrite || !st.migrated} className="btn btn-primary" style={{ opacity: busy || !sel.length || !st.connected || !st.canWrite || !st.migrated ? 0.6 : 1 }}>
                  {busy === "publish" ? "Publishing…" : `Publish ${sel.length} selected`}
                </button>
                {/* v750 · sửa thông tin store xong → 1 nút cập nhật mọi mục FUSION đã publish */}
                {ownKeys.length > 0 && (
                  <button onClick={() => { publish(ownKeys); }} disabled={!!busy || !st.connected || !st.canWrite || !st.migrated} style={ghost} title="Re-publish the items FUSION published before, using the store details above">
                    Update {ownKeys.length} published
                  </button>
                )}
                <button onClick={load} disabled={!!busy} style={ghost}>Refresh</button>
                {st.applied && <span style={{ fontSize: 11.5, color: "var(--muted)" }}>Last published {new Date(st.applied.at).toLocaleString()} by {st.applied.by}</span>}
              </div>
            </div>

            {preview && (
              <div className="card" style={{ padding: "14px 16px", marginBottom: 14 }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
                  <div style={h3}>Preview · {preview.title}</div>
                  <button onClick={() => setPreview(null)} style={{ ...ghost, padding: "4px 9px", fontSize: 11.5 }}>Close preview</button>
                </div>
                {preview.missing.length > 0 && <div style={note("warn")}>Fill these store details first: <b>{preview.missing.join(", ")}</b>. Publishing is blocked while they are empty.</div>}
                {/* iframe sandbox: HTML của template không chạy script, không ăn CSS của FUSION. */}
                <iframe title="preview" sandbox="" style={{ width: "100%", height: 360, border: "1px solid var(--line)", borderRadius: 10, background: "#fff" }}
                  srcDoc={`<!doctype html><html><head><meta charset="utf-8"><style>body{font:14px/1.6 -apple-system,Segoe UI,Roboto,Arial,sans-serif;color:#222;padding:14px 18px;margin:0}h2{font-size:16px;margin:18px 0 6px}table{border-collapse:collapse}td,th{border:1px solid #ddd;padding:6px 10px;text-align:left}a{color:#1f5bc4}</style></head><body><h1 style="font-size:20px;margin:0 0 10px">${preview.title.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</h1>${preview.html}</body></html>`} />
              </div>
            )}

            {/* v757 · chép template + sản phẩm + collection từ store khác (chỉ admin — canEditTemplates = admin) */}
            {st.canEditTemplates && <CloneCatalog storeId={storeId} storeName={st.storeName} connected={st.connected} flash={flash} />}

            {st.canEditTemplates && <TemplateEditor flash={flash} confirm={confirm} prompt={prompt} onChanged={refreshKits} disabled={!st.migrated} />}
          </>
        )}
      </div>
    </div>
  );
}

// LAUNCH CHECKLIST — gom theo nhóm; bước tự kiểm tra hiện trạng thái, bước làm tay có ô tick.
// v750 · mặc định CHỈ hiện bước chưa xong (bước xong bấm "Show done" mới hiện); bước FUSION làm được có nút bấm ngay.
function Checklist({ list, canWrite, onTick, onAction, busy }: {
  list: Check[]; canWrite: boolean; busy: string;
  onTick: (key: string, on: boolean) => void; onAction: (action: string) => void;
}) {
  const [showDone, setShowDone] = useState(false);
  const done = list.filter((c) => c.done === true).length;
  const visible = list.filter((c) => showDone || c.done !== true);
  const groups: string[] = [];
  visible.forEach((c) => { if (groups.indexOf(c.group) < 0) groups.push(c.group); });
  const pct = list.length ? Math.round((done / list.length) * 100) : 0;
  const allDone = done === list.length;
  return (
    <div className="card" style={{ padding: "14px 16px", marginBottom: 14 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
        <div style={{ ...h3, margin: 0 }}>Launch checklist</div>
        <span style={{ fontSize: 12.5, fontWeight: 700, color: allDone ? "#2E7D46" : "var(--blue)" }}>{allDone ? "All done — ready to sell" : `${list.length - done} left · ${done} / ${list.length} done`}</span>
        <div style={{ flex: 1, height: 6, borderRadius: 999, background: "var(--line)", overflow: "hidden" }}>
          <div style={{ width: `${pct}%`, height: "100%", background: allDone ? "#2E7D46" : "var(--blue)" }} />
        </div>
        {done > 0 && <button onClick={() => setShowDone(!showDone)} style={{ ...ghost, padding: "4px 9px", fontSize: 11.5 }}>{showDone ? "Hide done" : `Show done (${done})`}</button>}
      </div>
      {groups.map((g) => (
        <div key={g} style={{ marginTop: 12 }}>
          <div style={{ fontSize: 11, fontWeight: 700, color: "var(--muted)", textTransform: "uppercase", letterSpacing: 0.3, marginBottom: 4 }}>{g}</div>
          {visible.filter((c) => c.group === g).map((c) => (
            <div key={c.key} style={{ display: "grid", gridTemplateColumns: "74px 1fr auto", gap: 10, alignItems: "start", padding: "6px 0", borderTop: "1px solid var(--line)" }}>
              <div style={{ paddingTop: 1 }}>
                {c.auto ? (
                  <span style={{ fontSize: 11.5, fontWeight: 700, color: c.done === true ? "#2E7D46" : c.done === false ? "var(--muted)" : "#8A5A00" }}>
                    {c.done === true ? "Done" : c.done === false ? "To do" : "Not checked"}
                  </span>
                ) : (
                  <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 11.5, fontWeight: 700, color: c.done ? "#2E7D46" : "var(--muted)", cursor: canWrite ? "pointer" : "default" }}>
                    <input type="checkbox" checked={c.done === true} disabled={!canWrite} onChange={(e) => onTick(c.key, e.target.checked)} />
                    {c.done ? "Done" : "To do"}
                  </label>
                )}
              </div>
              <div>
                <div style={{ fontSize: 12.5, fontWeight: 600 }}>
                  {c.label}
                  {c.detail && <span style={{ fontWeight: 500, color: "var(--muted)" }}> · {c.detail}</span>}
                </div>
                {c.done !== true && <div style={{ fontSize: 11.5, color: "var(--muted)", lineHeight: 1.45 }}>{c.hint}{c.auto ? "" : " Tick when done."}</div>}
              </div>
              <div>
                {c.action && c.done !== true && canWrite && (
                  <button onClick={() => onAction(c.action as string)} disabled={!!busy} style={{ ...ghost, padding: "4px 10px", fontSize: 11.5, whiteSpace: "nowrap" }}>
                    {c.action === "webhooks" ? (busy === "webhooks" ? "Registering…" : "Register now") : "Go to Publish"}
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

// 3 · Admin: sửa câu chữ của bộ template (áp dụng cho MỌI store publish sau đó; store đã publish không tự đổi).
function TemplateEditor({ flash, confirm, prompt, onChanged, disabled }: {
  flash: (m: string) => void; disabled: boolean; onChanged: () => void;
  confirm: ReturnType<typeof useConfirm>; prompt: ReturnType<typeof usePrompt>;
}) {
  const [open, setOpen] = useState(false);
  const [kits, setKits] = useState<KitFull[]>([]);
  const [items, setItems] = useState<Item[]>([]);
  const [holders, setHolders] = useState<string[]>([]);
  const [kitId, setKitId] = useState("");
  const [key, setKey] = useState("");
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);

  const pick = (ks: KitFull[], id: string, k: string) => {
    const kit = ks.filter((x) => x.id === id)[0];
    const it = kit ? kit.items[k] : undefined;
    setKitId(id); setKey(k); setTitle(it ? it.title : ""); setBody(it ? it.body : "");
  };
  const load = useCallback((keepKit?: string, keepKey?: string) => {
    fetch("/api/store-kit").then((r) => r.json()).then((j) => {
      if (!j.ok) return;
      const ks = (j.kits ?? []) as KitFull[];
      const its = (j.items ?? []) as Item[];
      setKits(ks); setItems(its); setHolders((j.placeholders ?? []) as string[]);
      const id = keepKit && ks.some((x) => x.id === keepKit) ? keepKit : (ks[0] ? ks[0].id : "");
      const k = keepKey && its.some((x) => x.key === keepKey) ? keepKey : (its[0] ? its[0].key : "");
      pick(ks, id, k);
    }).catch(() => {});
  }, []);
  useEffect(() => { if (open && !kits.length) load(); }, [open, kits.length, load]);

  const kit = kits.filter((x) => x.id === kitId)[0];
  const act = async (payload: Record<string, unknown>, okMsg: string, nextKit?: string) => {
    setBusy(true);
    const j = await post("/api/store-kit", "PUT", payload);
    setBusy(false);
    if (!j.ok) { flash("✗ " + (j.error ?? "Error")); return; }
    flash(okMsg); load(nextKit ?? (j.id as string | undefined) ?? kitId, key); onChanged();
  };
  const create = async () => {
    const name = await prompt({ title: "New store template", message: `Starts as a copy of "${kit ? kit.name : "Sorawix"}". Name it after the store style, e.g. Talewix.`, confirmText: "Create", input: { placeholder: "Template name", minLength: 2 } });
    if (!name) return;
    await act({ action: "create", name, cloneFrom: kitId }, "✓ Template created");
  };
  const remove = async () => {
    if (!kit || kit.builtin) return;
    const yes = await confirm({ title: `Delete template "${kit.name}"`, message: "Stores using it fall back to the Sorawix template. Content already published on Shopify is not changed.", confirmText: "Delete", danger: true });
    if (!yes) return;
    setBusy(true);
    const j = await fetch(`/api/store-kit?id=${encodeURIComponent(kit.id)}`, { method: "DELETE" }).then((r) => r.json()).catch(() => ({ ok: false, error: "network" }));
    setBusy(false);
    if (!j.ok) { flash("✗ " + (j.error ?? "Error")); return; }
    flash("✓ Template deleted"); load(undefined, key); onChanged();
  };

  return (
    <div className="card" style={{ padding: "14px 16px" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <div>
          <div style={h3}>3 · Edit templates (admin)</div>
          <p style={{ ...sub, margin: 0 }}>Wording shared by all stores. A change applies the next time a store is published; stores already published keep their text.</p>
        </div>
        <button onClick={() => setOpen(!open)} style={ghost}>{open ? "Hide" : "Open editor"}</button>
      </div>
      {open && (
        <div style={{ marginTop: 12 }}>
          {disabled && <div style={note("warn")}>Run MIGRATION_v748_store_kit.sql before editing templates.</div>}
          <div className="m-stack-sm" style={{ display: "grid", gridTemplateColumns: "1fr 1fr auto auto", gap: 10, alignItems: "end", marginBottom: 10 }}>
            <label style={{ display: "block" }}>
              <span style={{ fontSize: 12, fontWeight: 600, color: "var(--muted)", display: "block", marginBottom: 4 }}>Template</span>
              <select value={kitId} onChange={(e) => pick(kits, e.target.value, key)} style={inp}>
                {kits.map((k) => <option key={k.id} value={k.id}>{k.name}{k.builtin ? " (built-in)" : ""}</option>)}
              </select>
            </label>
            <label style={{ display: "block" }}>
              <span style={{ fontSize: 12, fontWeight: 600, color: "var(--muted)", display: "block", marginBottom: 4 }}>Page / policy</span>
              <select value={key} onChange={(e) => pick(kits, kitId, e.target.value)} style={inp}>
                {items.map((it) => <option key={it.key} value={it.key}>{it.label}{kit && kit.edited.indexOf(it.key) >= 0 ? " · edited" : ""}</option>)}
              </select>
            </label>
            <button onClick={create} disabled={busy || disabled} style={ghost}>New template</button>
            <button onClick={remove} disabled={busy || disabled || !kit || kit.builtin} style={{ ...ghost, color: "var(--red)", opacity: !kit || kit.builtin ? 0.5 : 1 }}>Delete</button>
          </div>
          <label style={{ display: "block", marginBottom: 10 }}>
            <span style={{ fontSize: 12, fontWeight: 600, color: "var(--muted)", display: "block", marginBottom: 4 }}>Title (page title and footer link text)</span>
            <input value={title} onChange={(e) => setTitle(e.target.value)} style={inp} />
          </label>
          <label style={{ display: "block", marginBottom: 6 }}>
            <span style={{ fontSize: 12, fontWeight: 600, color: "var(--muted)", display: "block", marginBottom: 4 }}>Text (HTML, one block per line)</span>
            <textarea value={body} onChange={(e) => setBody(e.target.value)} rows={14} spellCheck={false} style={{ ...inp, fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace", fontSize: 12, lineHeight: 1.5, resize: "vertical" }} />
          </label>
          <p style={sub}>
            Placeholders filled from each store&apos;s details: {holders.map((h) => `{{${h}}}`).join("  ")}. A line containing {"{{phone}}"} is removed when the store has no phone.
          </p>
          <div style={{ display: "flex", gap: 10 }}>
            <button onClick={() => act({ action: "saveItem", id: kitId, key, title, body }, "✓ Template saved")} disabled={busy || disabled || !kitId || !key} className="btn btn-primary" style={{ opacity: busy || disabled ? 0.6 : 1 }}>{busy ? "Saving…" : "Save text"}</button>
            <button onClick={() => act({ action: "resetItem", id: kitId, key }, "✓ Back to default text")} disabled={busy || disabled || !kit || kit.edited.indexOf(key) < 0} style={{ ...ghost, opacity: !kit || kit.edited.indexOf(key) < 0 ? 0.5 : 1 }}>Reset to default</button>
          </div>
        </div>
      )}
    </div>
  );
}
