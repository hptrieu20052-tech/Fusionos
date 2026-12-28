"use client";
import { useEffect, useState } from "react";

// v757 · COPY CATALOG FROM ANOTHER STORE — khối trong Store template của store ĐÍCH (chỉ admin).
// 3 bước theo đúng thứ tự phải làm: (1) template → (2) sản phẩm (thành bản nháp ở store này) → (3) collection
// (tạo thẳng trên Shopify của store này). Mỗi bước một nút, chạy lại được, kết quả hiện ngay bên dưới.
// v758 · nút Copy products làm trọn chuỗi: chép bản nháp → dựng collection (bản nháp mang sẵn collection) →
// Push lên Shopify từng lô 5 (cùng route với Manage Products). Dừng giữa chừng thì bấm lại là chạy tiếp.

type Source = { id: string; name: string; products: number; connected: boolean };
type TplRes = { copied: number; already: number; failed: number; noChannel: number };
type ProdRes = { created: number; skipped: number; noTemplate: number; failed: number; total: number; errors: { title: string; error: string }[] };
type CollRow = { handle: string; title: string; kind: string; status: "created" | "exists" | "skipped" | "error" | "pending"; detail: string };
type CollRes = { created: number; existing: number; skipped: number; failed: number; more: boolean; results: CollRow[] };
type PushRes = { pushed: number; failed: number; total: number; errors: string[] };

const inp: React.CSSProperties = { padding: "8px 11px", border: "1px solid var(--line)", borderRadius: 10, fontSize: 13, background: "#fff" };
const ghost: React.CSSProperties = { background: "#fff", color: "var(--ink)", border: "1px solid var(--line)", borderRadius: 10, padding: "7px 13px", fontSize: 12.5, fontWeight: 600, cursor: "pointer", whiteSpace: "nowrap" };
const h3: React.CSSProperties = { fontSize: 13.5, fontWeight: 800, margin: "0 0 4px" };
const sub: React.CSSProperties = { fontSize: 11.5, color: "var(--muted)", margin: "0 0 10px", lineHeight: 1.5 };
const th: React.CSSProperties = { textAlign: "left", fontSize: 11, fontWeight: 700, color: "var(--muted)", textTransform: "uppercase", letterSpacing: 0.3, padding: "6px 8px", borderBottom: "1px solid var(--line)" };
const td: React.CSSProperties = { fontSize: 12.5, padding: "7px 8px", borderBottom: "1px solid var(--line)", verticalAlign: "top" };
const stepRow: React.CSSProperties = { display: "flex", gap: 12, alignItems: "flex-start", padding: "10px 0", borderTop: "1px solid var(--line)" };
const warnBox: React.CSSProperties = { fontSize: 12, lineHeight: 1.5, borderRadius: 10, padding: "7px 10px", marginTop: 6, background: "#FFF6E5", color: "#8A5A00" };
const badBox: React.CSSProperties = { ...warnBox, background: "var(--red-soft)", color: "var(--red)" };

const call = (url: string, method: string, body?: unknown) =>
  fetch(url, body === undefined ? { method } : { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
    .then((r) => r.json()).catch(() => ({ ok: false, error: "network" }));

export function CloneCatalog({ storeId, storeName, connected, flash }: { storeId: string; storeName: string; connected: boolean; flash: (m: string) => void }) {
  const [sources, setSources] = useState<Source[] | null>(null);
  const [err, setErr] = useState("");
  const [src, setSrc] = useState("");
  const [keepStatus, setKeepStatus] = useState(true);
  const [pushNow, setPushNow] = useState(true);
  const [pushRes, setPushRes] = useState<PushRes | null>(null);
  const [busy, setBusy] = useState<"" | "tpl" | "prod" | "coll">("");
  const [all, setAll] = useState(false);          // đang chạy chuỗi "Copy everything"
  const [progress, setProgress] = useState("");
  const [tplRes, setTplRes] = useState<TplRes | null>(null);
  const [prodRes, setProdRes] = useState<ProdRes | null>(null);
  const [collRes, setCollRes] = useState<CollRes | null>(null);
  const [stepErr, setStepErr] = useState<{ tpl?: string; prod?: string; coll?: string }>({});

  useEffect(() => {
    let alive = true;
    call(`/api/store-kit/clone?storeId=${storeId}`, "GET").then((j) => {
      if (!alive) return;
      if (!j.ok) { setErr(String(j.error ?? "Could not load the store list")); return; }
      const list = (Array.isArray(j.sources) ? j.sources : []) as Source[];
      setSources(list);
      // Mặc định chọn store có nhiều sản phẩm nhất (thường chính là store đang dùng làm mẫu).
      const best = list.slice().sort((a, b) => b.products - a.products)[0];
      if (best) setSrc(best.id);
    });
    return () => { alive = false; };
  }, [storeId]);

  const source = (sources ?? []).filter((s) => s.id === src)[0] ?? null;
  const pickSource = (id: string) => { setSrc(id); setTplRes(null); setProdRes(null); setCollRes(null); setPushRes(null); setStepErr({}); };
  const canCollections = connected && !!source && source.connected;

  // (1) Template: chỉ chép template mà store này CHƯA có (so theo tên) — bấm lại không sinh bản trùng.
  const runTemplates = async () => {
    setStepErr((e) => ({ ...e, tpl: undefined }));
    try {
      const [a, b] = await Promise.all([call(`/api/shopify-templates?storeId=${src}`, "GET"), call(`/api/shopify-templates?storeId=${storeId}`, "GET")]);
      if (!a.ok || !b.ok) throw new Error(String(a.error ?? b.error ?? "Could not read templates"));
      const have: Record<string, boolean> = {};
      for (const t of (b.templates ?? []) as { name: string }[]) have[String(t.name).trim().toLowerCase()] = true;
      const list = (a.templates ?? []) as { id: string; name: string }[];
      const todo = list.filter((t) => !have[String(t.name).trim().toLowerCase()]);
      let copied = 0, failed = 0, noChannel = 0;
      if (todo.length) {
        const j = await call("/api/shopify-templates/copy", "POST", { ids: todo.map((t) => t.id), storeId });
        if (!j.ok && !Array.isArray(j.results)) throw new Error(String(j.error ?? "Copy failed"));
        for (const r of (j.results ?? []) as { ok: boolean; channels?: { kept: number } }[]) {
          if (r.ok) { copied++; if ((r.channels?.kept ?? 0) === 0) noChannel++; } else failed++;
        }
      }
      setTplRes({ copied, already: list.length - todo.length, failed, noChannel });
    } catch (e) { setStepErr((x) => ({ ...x, tpl: String((e as Error)?.message ?? e) })); }
  };
  const copyTemplates = async () => { if (!src) return; setBusy("tpl"); await runTemplates(); setBusy(""); };

  // (2) Sản phẩm: gọi từng lô cho tới hết; lô nào lỗi thì dừng và báo đã xong bao nhiêu.
  const runProducts = async () => {
    setProgress(""); setStepErr((e) => ({ ...e, prod: undefined }));
    const sum: ProdRes = { created: 0, skipped: 0, noTemplate: 0, failed: 0, total: 0, errors: [] };
    try {
      let offset: number | null = 0;
      for (let guard = 0; offset !== null && guard < 500; guard++) {
        const j: Record<string, unknown> = await call("/api/store-kit/clone", "POST", { action: "products", storeId, sourceStoreId: src, keepStatus, offset });
        if (!j.ok) throw new Error(String(j.error ?? "Copy failed"));
        sum.created += Number(j.created) || 0; sum.skipped += Number(j.skipped) || 0; sum.noTemplate += Number(j.noTemplate) || 0;
        sum.failed += Number(j.failed) || 0; sum.total = Number(j.total) || 0;
        sum.errors = sum.errors.concat((Array.isArray(j.errors) ? j.errors : []) as { title: string; error: string }[]).slice(0, 20);
        setProgress(`${Number(j.done) || 0} / ${sum.total}`);
        offset = typeof j.nextOffset === "number" ? j.nextOffset : null;
      }
      setProdRes(sum);
      if (sum.created) flash(`Copied ${sum.created} products to ${storeName} as drafts`);

      // Collection trước khi Push: bản nháp được ghi sẵn collection thủ công → Push là vào collection luôn.
      if (canCollections) { setProgress("collections"); await runCollections(); }

      // Push: chỉ các bản nháp của lần chép này (trùng title với store nguồn) còn chưa lên Shopify.
      if (pushNow) {
        if (!connected) throw new Error("Connect the Shopify app of this store first, then press Copy products again to push");
        const pj = await call("/api/store-kit/clone", "POST", { action: "pending", storeId, sourceStoreId: src });
        if (!pj.ok) throw new Error(String(pj.error ?? "Could not list the drafts to push"));
        const ids = (Array.isArray(pj.ids) ? pj.ids : []) as string[];
        const pr: PushRes = { pushed: 0, failed: 0, total: ids.length, errors: [] };
        setPushRes(null);
        for (let i = 0; i < ids.length; i += 5) {
          const batch = ids.slice(i, i + 5);
          setProgress(`push ${i} / ${ids.length}`);
          const j = await call("/api/shopify-products/push", "POST", { ids: batch, override: false });
          const got = Number(j.pushed) || 0;
          pr.pushed += got; pr.failed += batch.length - got;
          for (const r of (Array.isArray(j.results) ? j.results : []) as { ok: boolean; title?: string; error?: string }[]) {
            if (!r.ok && pr.errors.length < 3) pr.errors.push(`${r.title ?? "?"}: ${r.error ?? "failed"}`);
          }
          if (!Array.isArray(j.results) && pr.errors.length < 3) pr.errors.push(String(j.error ?? "no answer from the server"));
          setPushRes({ ...pr });
        }
        setPushRes({ ...pr });
        if (pr.pushed) flash(`Pushed ${pr.pushed} products to ${storeName}`);
      }
    } catch (e) {
      setProdRes(sum.created || sum.skipped ? sum : null);
      setStepErr((x) => ({ ...x, prod: String((e as Error)?.message ?? e) }));
    }
    setProgress("");
  };
  const copyProducts = async () => { if (!src) return; setBusy("prod"); await runProducts(); setBusy(""); };
  // MỘT NÚT cho cả chuỗi: template → sản phẩm (kèm collection + Push). Lỗi ở bước nào hiện ngay ở dòng bước đó.
  const copyAll = async () => {
    if (!src) return;
    setAll(true);
    setBusy("tpl"); await runTemplates();
    setBusy("prod"); await runProducts();
    setBusy(""); setAll(false);
  };
  const phase = busy === "tpl" ? "Templates…" : busy === "coll" || progress === "collections" ? "Collections…"
    : progress.indexOf("push ") === 0 ? `Pushing ${progress.slice(5)}` : busy === "prod" ? `Copying ${progress}` : "";

  // (3) Collection: tạo trên Shopify của store này. Chạy lại được (đã có thì bỏ qua, collection thủ công thì thêm sản phẩm còn thiếu).
  const runCollections = async () => {
    setStepErr((e) => ({ ...e, coll: undefined }));
    const j = await call("/api/store-kit/clone", "POST", { action: "collections", storeId, sourceStoreId: src });
    if (j.ok) setCollRes({ created: j.created ?? 0, existing: j.existing ?? 0, skipped: j.skipped ?? 0, failed: j.failed ?? 0, more: !!j.more, results: Array.isArray(j.results) ? j.results : [] });
    else setStepErr((x) => ({ ...x, coll: String(j.error ?? "Copy failed") }));
  };
  const copyCollections = async () => {
    if (!src) return;
    setBusy("coll");
    await runCollections();
    setBusy("");
  };

  const tone = (s: CollRow["status"]) => s === "created" ? "var(--green)" : s === "error" ? "var(--red)" : s === "exists" ? "var(--muted)" : "#8A5A00";
  const label = (s: CollRow["status"]) => s === "created" ? "Created" : s === "exists" ? "Already there" : s === "skipped" ? "Skipped" : s === "pending" ? "Not yet" : "Error";

  return (
    <div className="card" style={{ padding: "14px 16px", marginBottom: 14 }}>
      <div style={h3}>Copy catalog from another store</div>
      <p style={sub}>Bring the templates, products and collections of a store you already run into {storeName}. One button does it all; every step can be run again safely.</p>
      {err && <div style={badBox}>{err}</div>}
      {!err && !sources && <div style={{ fontSize: 12.5, color: "var(--muted)" }}>Loading…</div>}
      {sources && sources.length === 0 && <div style={{ fontSize: 12.5, color: "var(--muted)" }}>No other Shopify store to copy from yet.</div>}

      {sources && sources.length > 0 && (<>
        <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap", marginBottom: 10 }}>
          <label style={{ fontSize: 12, fontWeight: 700, color: "var(--muted)" }}>Copy from</label>
          <select value={src} onChange={(e) => pickSource(e.target.value)} disabled={!!busy} style={{ ...inp, minWidth: 220 }}>
            {sources.map((s) => <option key={s.id} value={s.id}>{s.name} · {s.products} product{s.products === 1 ? "" : "s"}</option>)}
          </select>
          <button onClick={copyAll} disabled={!!busy || !src} style={{ background: "var(--green)", color: "#fff", border: "none", borderRadius: 10, padding: "9px 16px", fontSize: 13, fontWeight: 700, cursor: "pointer", opacity: busy || !src ? 0.6 : 1, whiteSpace: "nowrap" }}>{all ? (phase || "Working…") : "Copy everything"}</button>
          <span style={{ fontSize: 11.5, color: "var(--muted)" }}>Templates, products, collections and the push to Shopify, in that order. The small buttons redo one step.</span>
        </div>

        {/* 1 · Templates */}
        <div style={stepRow}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: 13, fontWeight: 700 }}>1 · Templates</div>
            <div style={{ fontSize: 12, color: "var(--muted)", lineHeight: 1.5 }}>Options, prices, custom options and delivery times. Templates this store already has (same name) are left alone.</div>
            {tplRes && <div style={{ fontSize: 12.5, marginTop: 6 }}>{tplRes.copied} copied · {tplRes.already} already here{tplRes.failed ? ` · ${tplRes.failed} failed` : ""}</div>}
            {tplRes && tplRes.noChannel > 0 && <div style={warnBox}>{tplRes.noChannel} template{tplRes.noChannel === 1 ? " has" : "s have"} no sales channel. New products from them are put on Online Store by default.</div>}
            {stepErr.tpl && <div style={badBox}>{stepErr.tpl}</div>}
          </div>
          <button onClick={copyTemplates} disabled={!!busy || !src} style={{ ...ghost, opacity: busy || !src ? 0.55 : 1 }}>{busy === "tpl" ? "Copying…" : "Copy templates"}</button>
        </div>

        {/* 2 · Products */}
        <div style={stepRow}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: 13, fontWeight: 700 }}>2 · Products{source ? ` (${source.products})` : ""}</div>
            <div style={{ fontSize: 12, color: "var(--muted)", lineHeight: 1.5 }}>Copied into this store with their collections, then pushed to Shopify. A product this store already has (same title) is skipped. Stopped half-way? Press the button again and it continues.</div>
            <label style={{ display: "flex", gap: 7, alignItems: "center", fontSize: 12.5, marginTop: 6, cursor: "pointer" }}>
              <input type="checkbox" checked={pushNow} disabled={!!busy} onChange={(e) => setPushNow(e.target.checked)} />
              Push to Shopify right after copying (a few seconds per product — keep this window open)
            </label>
            <label style={{ display: "flex", gap: 7, alignItems: "center", fontSize: 12.5, marginTop: 4, cursor: "pointer" }}>
              <input type="checkbox" checked={keepStatus} disabled={!!busy} onChange={(e) => setKeepStatus(e.target.checked)} />
              Keep the status: products that are Active on the source go live here as soon as they are pushed
            </label>
            {prodRes && <div style={{ fontSize: 12.5, marginTop: 6 }}>{prodRes.created} copied · {prodRes.skipped} already here{prodRes.failed ? ` · ${prodRes.failed} failed` : ""}{!pushNow && prodRes.created > 0 && <> · <a href="/shopify-products" style={{ color: "var(--blue)", fontWeight: 700 }}>Open Manage Products to push them</a></>}</div>}
            {pushRes && <div style={{ fontSize: 12.5, marginTop: 4 }}>{pushRes.pushed} of {pushRes.total} pushed to Shopify{pushRes.failed ? ` · ${pushRes.failed} failed` : ""}{pushRes.total === 0 ? " — nothing left to push" : ""}</div>}
            {pushRes && pushRes.errors.length > 0 && <div style={badBox}>{pushRes.errors.join(" · ")}</div>}
            {prodRes && prodRes.noTemplate > 0 && <div style={warnBox}>{prodRes.noTemplate} product{prodRes.noTemplate === 1 ? "" : "s"} had no matching template on this store, so they carry their own custom options. Run step 1 first next time.</div>}
            {prodRes && prodRes.errors.length > 0 && <div style={badBox}>{prodRes.errors.slice(0, 3).map((x) => `${x.title}: ${x.error}`).join(" · ")}</div>}
            {stepErr.prod && <div style={badBox}>Stopped: {stepErr.prod}</div>}
          </div>
          <button onClick={copyProducts} disabled={!!busy || !src || !source || source.products === 0} style={{ ...ghost, opacity: busy || !src || !source || source.products === 0 ? 0.55 : 1 }}>{busy === "prod" ? (phase || "Copying…") : "Copy products"}</button>
        </div>

        {/* 3 · Collections */}
        <div style={stepRow}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: 13, fontWeight: 700 }}>3 · Collections</div>
            <div style={{ fontSize: 12, color: "var(--muted)", lineHeight: 1.5 }}>Created on the Shopify store with the same name, handle, sort order and conditions, and put on Online Store. Automated collections fill themselves as products arrive. For manual collections, products already on this store are added now and copied drafts join when they are pushed. Step 2 runs this for you.</div>
            {!connected && <div style={warnBox}>Connect the Shopify app of this store first.</div>}
            {source && !source.connected && <div style={warnBox}>{source.name} has no Shopify app connected, so its collections cannot be read.</div>}
            {collRes && <div style={{ fontSize: 12.5, marginTop: 6 }}>{collRes.created} created · {collRes.existing} already here{collRes.skipped ? ` · ${collRes.skipped} skipped` : ""}{collRes.failed ? ` · ${collRes.failed} failed` : ""}</div>}
            {collRes && collRes.more && <div style={warnBox}>Not everything fitted in one run. Press Copy collections again to continue.</div>}
            {stepErr.coll && <div style={badBox}>{stepErr.coll}</div>}
          </div>
          <button onClick={copyCollections} disabled={!!busy || !src || !canCollections} style={{ ...ghost, opacity: busy || !src || !canCollections ? 0.55 : 1 }}>{busy === "coll" ? "Copying…" : "Copy collections"}</button>
        </div>
        {collRes && collRes.results.length > 0 && (
          <table style={{ width: "100%", borderCollapse: "collapse", marginTop: 4 }}>
            <thead><tr><th style={th}>Collection</th><th style={th}>Type</th><th style={th}>Result</th><th style={th}>Detail</th></tr></thead>
            <tbody>
              {collRes.results.map((r) => (
                <tr key={r.handle}>
                  <td style={td}><b>{r.title}</b><div style={{ fontSize: 11, color: "var(--muted)" }}>{r.handle}</div></td>
                  <td style={td}>{r.kind === "automated" ? "Automated" : "Manual"}</td>
                  <td style={{ ...td, fontWeight: 700, color: tone(r.status), whiteSpace: "nowrap" }}>{label(r.status)}</td>
                  <td style={{ ...td, color: "var(--muted)" }}>{r.detail}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </>)}
    </div>
  );
}
