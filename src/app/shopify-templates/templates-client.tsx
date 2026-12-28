"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useConfirm } from "@/components/confirm-provider";

type Store = { id: string; name: string };
type Opt = { name: string; values: string[] };
type Vari = { options: Record<string, string>; price: string; compareAtPrice: string | null; sku: string };
type Meta = { namespace: string; key: string; type: string; value: string };
// Personalization — cùng mô hình Etsy: tối đa 5 câu, tối đa 1 câu upload.
type PQType = "text" | "dropdown" | "upload";
type PQ = { type: PQType; label: string; instructions: string; required: boolean; maxChars: number; options: string[]; maxFiles: number };
type Cat = { id: string; name: string } | null;
type Draft = {
  id?: string; storeId: string; name: string; thumbUrl: string;
  options: Opt[]; variants: Vari[];
  collectionIds: string[]; publicationIds: string[];
  status: string; productType: string; vendor: string; themeTemplate: string;
  category: Cat; categoryMetafields: Meta[];
  baseDescription: string; productDetails: string; shippingInfo: string;
  personalization: PQ[];
  // Estimated delivery — số NGÀY LÀM VIỆC. null = widget dùng mặc định.
  shipProcMin: number | null; shipProcMax: number | null;
  shipUsMin: number | null; shipUsMax: number | null;
  shipIntlMin: number | null; shipIntlMax: number | null;
  shipCutoffHour: number | null;
  // Số ngày riêng từng nước: { ca:[6,12], gb:[7,14], au:[8,16], de:[7,14] }. Nước khác → Rest of world.
  // Trong editor cho phép null tạm thời (đang gõ dở); server bỏ nước nào thiếu 1 vế.
  shipCountries: Record<string, [number | null, number | null]>;
};
type Tpl = Draft & { updatedAt?: string };
// v755 · kết quả chép template sang store khác (POST /api/shopify-templates/copy)
type CopyItem = {
  id: string; name: string; ok: boolean; error?: string; newName?: string;
  channels?: { kept: number; total: number; missed: string[]; fallback: boolean };
  collections?: { kept: number; total: number; missed: string[] };
  renamed?: number;
};
type CopyRes = { copied: number; failed: number; store: string; listsUnavailable?: boolean; results: CopyItem[] };
type NamedItem = { id: string; label: string };

const card: React.CSSProperties = { background: "#fff", border: "1px solid var(--line)", borderRadius: 16, boxShadow: "0 1px 2px rgba(16,24,40,.04)" };
const ctl: React.CSSProperties = { border: "1px solid var(--line)", borderRadius: 10, padding: "9px 12px", fontSize: 13.5, font: "inherit", background: "#fff", outline: "none" };
const pill = (bg: string, fg: string): React.CSSProperties => ({ display: "inline-flex", alignItems: "center", gap: 7, border: "none", background: bg, color: fg, borderRadius: 11, padding: "9px 15px", fontSize: 13, fontWeight: 700, cursor: "pointer" });
const ghost: React.CSSProperties = { ...pill("#fff", "var(--ink)"), border: "1px solid var(--line)" };
const lab: React.CSSProperties = { display: "block", fontSize: 12, fontWeight: 700, color: "var(--muted)", marginBottom: 6 };
const SHOP_GREEN = "#5E8E3E";

const priceKey = (o: Record<string, string>) => Object.keys(o).sort().map((k) => `${k}=${o[k]}`).join("|");
function cartesian(options: Opt[]): Record<string, string>[] {
  const clean = options.filter((o) => o.name.trim() && o.values.length);
  if (!clean.length) return [];
  return clean.reduce<Record<string, string>[]>((acc, o) => acc.flatMap((c) => o.values.map((v) => ({ ...c, [o.name]: v }))), [{}]).slice(0, 100);
}
// Số ngày mặc định cho template mới — theo facts supplier: xử lý 1-3, US 4-8, quốc tế 10-30, chốt đơn 14h.
const DEFAULT_SHIP = {
  shipProcMin: 1, shipProcMax: 3, shipUsMin: 4, shipUsMax: 8, shipIntlMin: 10, shipIntlMax: 30, shipCutoffHour: 14,
  shipCountries: { ca: [6, 12], gb: [7, 14], au: [8, 16], de: [7, 14] } as Record<string, [number | null, number | null]>,
};
// 4 nước có ô riêng — phải khớp DELIVERY_COUNTRIES ở API và COUNTRIES trong file liquid của widget.
const SHIP_COUNTRIES: { cc: string; label: string; ph: [string, string] }[] = [
  { cc: "ca", label: "Canada", ph: ["6", "12"] },
  { cc: "gb", label: "United Kingdom", ph: ["7", "14"] },
  { cc: "au", label: "Australia", ph: ["8", "16"] },
  { cc: "de", label: "Germany", ph: ["7", "14"] },
];
// Ô số ngày trong editor: "" → null (bỏ trống = widget tự dùng mặc định của nó).
const numOrNull = (s: string): number | null => { const n = parseInt(s, 10); return isFinite(n) && n >= 0 ? n : null; };
const emptyDraft = (storeId: string): Draft => ({ storeId, name: "", thumbUrl: "", options: [], variants: [], collectionIds: [], publicationIds: [], status: "DRAFT", productType: "", vendor: "", themeTemplate: "", category: null, categoryMetafields: [], baseDescription: "", productDetails: "", shippingInfo: "", personalization: [], ...DEFAULT_SHIP });

const PQ_LABEL: Record<PQType, string> = { text: "Text box", dropdown: "Dropdown", upload: "Photo upload" };
const newPQ = (type: PQType): PQ => ({ type, label: "", instructions: "", required: type !== "text" ? true : false, maxChars: 100, options: [], maxFiles: 1 });
// Mảng câu hỏi từ DB có thể thiếu field (template cũ) → vá đủ trước khi đưa vào editor.
const normPQ = (v: unknown): PQ[] => (Array.isArray(v) ? v : []).map((x) => {
  const q = x as Partial<PQ>;
  const type: PQType = q?.type === "dropdown" ? "dropdown" : q?.type === "upload" ? "upload" : "text";
  return { type, label: String(q?.label ?? ""), instructions: String(q?.instructions ?? ""), required: !!q?.required, maxChars: Number(q?.maxChars) || 100, options: Array.isArray(q?.options) ? q!.options!.map(String) : [], maxFiles: Number(q?.maxFiles) || 1 };
}).slice(0, 5);

export default function ShopifyTemplatesClient({ stores }: { stores: Store[] }) {
  const confirm = useConfirm();
  const [rows, setRows] = useState<Tpl[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ text: string; ok: boolean } | null>(null);
  const [storeFilter, setStoreFilter] = useState(stores[0]?.id ?? "");
  const [draft, setDraft] = useState<Draft | null>(null);
  // picker data theo store trong editor
  const [colls, setColls] = useState<NamedItem[]>([]);
  const [pubs, setPubs] = useState<NamedItem[]>([]);
  const [catQ, setCatQ] = useState(""); const [catHits, setCatHits] = useState<NamedItem[]>([]);
  const [optTexts, setOptTexts] = useState<string[]>([]); // text thô cho ô values (tránh strip dấu phẩy khi gõ)
  const [pqTexts, setPqTexts] = useState<string[]>([]);   // text thô cho ô options của câu personalization
  // "new from product"
  const [prodPick, setProdPick] = useState<{ storeId: string; list: { id: string; title: string }[] } | null>(null);
  // v755 · chép template sang store khác: template đang chọn + store đích + kết quả
  const [copyDlg, setCopyDlg] = useState<{ ids: string[]; names: string[]; fromStore: string } | null>(null);
  const [copyTo, setCopyTo] = useState("");
  const [copyRes, setCopyRes] = useState<CopyRes | null>(null);

  const flash = (text: string, ok = true) => { setMsg({ text, ok }); setTimeout(() => setMsg(null), 5000); };
  const load = useCallback(async () => { setLoading(true); try { const j = await fetch("/api/shopify-templates").then((r) => r.json()); if (j.ok) setRows(j.templates); } catch { /* noop */ } setLoading(false); }, []);
  useEffect(() => { load(); }, [load]);

  const storeName = (id: string) => stores.find((s) => s.id === id)?.name ?? "—";
  const filtered = useMemo(() => rows.filter((r) => !storeFilter || r.storeId === storeFilter), [rows, storeFilter]);

  // Nạp collections + sales channels của store (cho picker trong editor)
  const loadPickers = useCallback(async (storeId: string) => {
    setColls([]); setPubs([]);
    try {
      const j = await fetch(`/api/shopify-products/channels?storeId=${storeId}`).then((r) => r.json());
      if (j.ok) {
        setColls((j.collections ?? []).map((c: { id: string; title: string }) => ({ id: c.id, label: c.title })));
        setPubs((j.publications ?? []).map((p: { id: string; name: string }) => ({ id: p.id, label: p.name })));
      }
    } catch { /* offline */ }
  }, []);

  const openEditor = async (d: Draft) => { setDraft(d); setOptTexts(d.options.map((o) => o.values.join(", "))); setPqTexts(d.personalization.map((q) => q.options.join(", "))); setCatQ(""); setCatHits([]); await loadPickers(d.storeId); };
  const newBlank = () => { if (!storeFilter) return flash("✗ Pick a store first", false); openEditor(emptyDraft(storeFilter)); };
  const editTpl = (t: Tpl) => openEditor({
    ...t, thumbUrl: t.thumbUrl ?? "", category: t.category ?? null,
    baseDescription: t.baseDescription ?? "", productDetails: t.productDetails ?? "", shippingInfo: t.shippingInfo ?? "",
    personalization: normPQ(t.personalization),
    // template cũ chưa có số ngày → để trống, KHÔNG tự điền, tránh ghi số bịa lên listing đang chạy
    shipProcMin: t.shipProcMin ?? null, shipProcMax: t.shipProcMax ?? null,
    shipUsMin: t.shipUsMin ?? null, shipUsMax: t.shipUsMax ?? null,
    shipIntlMin: t.shipIntlMin ?? null, shipIntlMax: t.shipIntlMax ?? null,
    shipCutoffHour: t.shipCutoffHour ?? null,
    shipCountries: (t.shipCountries && typeof t.shipCountries === "object") ? t.shipCountries : {},
  });

  // New from product: nạp danh sách listing của store rồi chọn
  const startFromProduct = async () => {
    if (!storeFilter) return flash("✗ Pick a store first", false);
    setBusy(true);
    try {
      const j = await fetch("/api/shopify-products").then((r) => r.json());
      const list = (j.rows ?? []).filter((r: { storeId: string }) => r.storeId === storeFilter).map((r: { id: string; title: string }) => ({ id: r.id, title: r.title }));
      if (!list.length) flash("✗ No synced Shopify products for this store — Sync in Manage Products first", false);
      else setProdPick({ storeId: storeFilter, list });
    } catch { flash("✗ Network error", false); }
    setBusy(false);
  };
  const pickProduct = async (productId: string) => {
    setBusy(true);
    try {
      const j = await fetch(`/api/shopify-templates/from-product?productId=${productId}`).then((r) => r.json());
      if (!j.ok) { flash("✗ " + (j.error ?? "Fetch failed"), false); setBusy(false); return; }
      const p = j.prefill;
      setProdPick(null);
      if (j.note) flash("⚠ Copied — " + j.note, true);
      setColls((p.collections ?? []).map((c: { id: string; title: string }) => ({ id: c.id, label: c.title })));
      setPubs((p.publications ?? []).map((c: { id: string; name: string }) => ({ id: c.id, label: c.name })));
      const d: Draft = {
        storeId: p.storeId, name: (p.sourceTitle ? p.sourceTitle + " — template" : "New template").slice(0, 100),
        thumbUrl: typeof p.thumbUrl === "string" ? p.thumbUrl : "",
        options: p.options ?? [], variants: p.variants ?? [],
        collectionIds: p.collectionIds ?? [], publicationIds: p.publicationIds ?? [],
        status: "DRAFT", productType: p.productType ?? "", vendor: p.vendor ?? "", themeTemplate: p.themeTemplate ?? "",
        category: p.category ?? null, categoryMetafields: p.categoryMetafields ?? [],
        baseDescription: "", productDetails: "", shippingInfo: "", personalization: [], ...DEFAULT_SHIP,
      };
      setDraft(d); setOptTexts(d.options.map((o) => o.values.join(", "))); setPqTexts([]); setCatQ(""); setCatHits([]);
      // đảm bảo picker có tên collection/kênh từ product kể cả khi chưa nạp full store
      loadPickers(p.storeId);
    } catch { flash("✗ Network error", false); }
    setBusy(false);
  };

  // ---- editor helpers ----
  const setD = (patch: Partial<Draft>) => setDraft((d) => d ? { ...d, ...patch } : d);
  // Ô số ngày theo nước — đọc/ghi vào map shipCountries. Xoá cả 2 ô ⇒ bỏ nước đó ra khỏi map
  // ⇒ widget cho nước đó chạy theo Rest of world.
  const cGet = (cc: string, i: 0 | 1): number | "" => {
    const v = draft?.shipCountries?.[cc];
    return Array.isArray(v) && v[i] != null ? v[i] : "";
  };
  const cSet = (cc: string, i: 0 | 1, val: number | null) => setDraft((d) => {
    if (!d) return d;
    const cur = d.shipCountries?.[cc];
    const next: [number | null, number | null] = Array.isArray(cur) ? [cur[0], cur[1]] : [null, null];
    next[i] = val;
    const map: Record<string, [number | null, number | null]> = { ...(d.shipCountries ?? {}) };
    if (next[0] == null && next[1] == null) delete map[cc];
    else map[cc] = next;
    return { ...d, shipCountries: map };
  });
  // Khi đổi options → dựng lại combos, giữ giá combo còn tồn tại
  const regenVariants = (options: Opt[], prev: Vari[]) => {
    const map = new Map(prev.map((v) => [priceKey(v.options), v]));
    return cartesian(options).map((o) => map.get(priceKey(o)) ?? { options: o, price: "0.00", compareAtPrice: null, sku: "" });
  };
  const setOption = (i: number, patch: Partial<Opt>) => setDraft((d) => {
    if (!d) return d;
    const options = d.options.map((o, k) => k === i ? { ...o, ...patch } : o);
    return { ...d, options, variants: regenVariants(options, d.variants) };
  });
  // Ô values: giữ text thô người gõ (optTexts) để KHÔNG mất dấu phẩy/khoảng trắng khi đang gõ giá trị mới.
  const setOptionValuesText = (i: number, text: string) => {
    setOptTexts((ts) => { const n = [...ts]; n[i] = text; return n; });
    setOption(i, { values: text.split(",").map((x) => x.trim()).filter(Boolean) });
  };
  const setOptionName = (i: number, name: string) => setOption(i, { name });
  const addOption = () => { setDraft((d) => d ? { ...d, options: [...d.options, { name: "", values: [] }] } : d); setOptTexts((ts) => [...ts, ""]); };
  const removeOption = (i: number) => {
    setDraft((d) => {
      if (!d) return d;
      const options = d.options.filter((_, k) => k !== i);
      return { ...d, options, variants: regenVariants(options, d.variants) };
    });
    setOptTexts((ts) => ts.filter((_, k) => k !== i));
  };
  const setVariant = (i: number, patch: Partial<Vari>) => setDraft((d) => d ? { ...d, variants: d.variants.map((v, k) => k === i ? { ...v, ...patch } : v) } : d);

  // ---- personalization (giới hạn Etsy: ≤5 câu, ≤1 câu upload) ----
  const hasUpload = !!draft?.personalization.some((q) => q.type === "upload");
  const setPQ = (i: number, patch: Partial<PQ>) => setDraft((d) => d ? { ...d, personalization: d.personalization.map((q, k) => k === i ? { ...q, ...patch } : q) } : d);
  const addPQ = (type: PQType) => {
    setDraft((d) => (d && d.personalization.length < 5) ? { ...d, personalization: [...d.personalization, newPQ(type)] } : d);
    setPqTexts((ts) => ts.length < 5 ? [...ts, ""] : ts);
  };
  const removePQ = (i: number) => {
    setDraft((d) => d ? { ...d, personalization: d.personalization.filter((_, k) => k !== i) } : d);
    setPqTexts((ts) => ts.filter((_, k) => k !== i));
  };
  const movePQ = (i: number, dir: -1 | 1) => {
    const j = i + dir;
    setDraft((d) => { if (!d || j < 0 || j >= d.personalization.length) return d; const a = [...d.personalization]; [a[i], a[j]] = [a[j], a[i]]; return { ...d, personalization: a }; });
    setPqTexts((ts) => { if (j < 0 || j >= ts.length) return ts; const a = [...ts]; [a[i], a[j]] = [a[j], a[i]]; return a; });
  };
  // Ô options giữ text thô như bên Options, để gõ dấu phẩy không bị nuốt.
  const setPQOptionsText = (i: number, text: string) => {
    setPqTexts((ts) => { const n = [...ts]; n[i] = text; return n; });
    setPQ(i, { options: text.split(",").map((x) => x.trim()).filter(Boolean) });
  };
  const toggleId = (field: "collectionIds" | "publicationIds", id: string) => setDraft((d) => {
    if (!d) return d;
    const set = new Set(d[field]); set.has(id) ? set.delete(id) : set.add(id);
    return { ...d, [field]: Array.from(set) };
  });

  const searchCat = async () => {
    if (!draft || !catQ.trim()) return;
    setBusy(true);
    try { const j = await fetch(`/api/shopify-products/taxonomy?storeId=${draft.storeId}&q=${encodeURIComponent(catQ.trim())}`).then((r) => r.json());
      if (j.ok) setCatHits((j.categories ?? []).map((c: { id: string; name: string }) => ({ id: c.id, label: c.name })));
      else flash("✗ " + (j.error ?? "Search failed"), false);
    } catch { flash("✗ Network error", false); }
    setBusy(false);
  };

  const save = async () => {
    if (!draft) return;
    if (!draft.name.trim()) return flash("✗ Template name required", false);
    // Câu personalization thiếu nhãn / dropdown rỗng sẽ bị server bỏ im lặng → chặn ở đây để anh biết.
    const badPQ = draft.personalization.findIndex((q) => !q.label.trim() || (q.type === "dropdown" && !q.options.length));
    if (badPQ >= 0) return flash(`✗ Personalization #${badPQ + 1}: question text${draft.personalization[badPQ].type === "dropdown" ? " and choices are" : " is"} required`, false);
    setBusy(true);
    try {
      const method = draft.id ? "PATCH" : "POST";
      const j = await fetch("/api/shopify-templates", { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(draft) }).then((r) => r.json());
      if (j.ok) { flash("✓ Saved"); setDraft(null); load(); } else flash("✗ " + (j.error ?? "Save failed"), false);
    } catch { flash("✗ Network error", false); }
    setBusy(false);
  };
  const del = async (t: Tpl) => {
    if (!t.id || !(await confirm({ message: `Delete template "${t.name}"?`, danger: true }))) return;
    setBusy(true);
    try { const j = await fetch("/api/shopify-templates", { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ids: [t.id] }) }).then((r) => r.json());
      if (j.ok) { flash("✓ Deleted"); load(); } else flash("✗ " + (j.error ?? "Delete failed"), false);
    } catch { flash("✗ Network error", false); }
    setBusy(false);
  };

  // v755 · Copy to store: mở hộp chọn store đích. Mặc định chọn store KHÁC store đang xem (việc hay làm
  // nhất là mang template sang store mới); chỉ có 1 store thì là nhân bản trong chính store đó.
  const openCopy = (list: Tpl[]) => {
    const withId = list.filter((t) => !!t.id);
    if (!withId.length) return;
    const from = withId[0].storeId;
    const other = stores.find((st) => st.id !== from);
    setCopyRes(null);
    setCopyTo((other ?? stores[0])?.id ?? "");
    setCopyDlg({ ids: withId.map((t) => String(t.id)), names: withId.map((t) => t.name), fromStore: from });
  };
  const doCopy = async () => {
    if (!copyDlg || !copyTo) return;
    setBusy(true);
    try {
      const j = await fetch("/api/shopify-templates/copy", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ids: copyDlg.ids, storeId: copyTo }) }).then((r) => r.json());
      if (j.ok) { setCopyRes({ copied: j.copied ?? 0, failed: j.failed ?? 0, store: j.store ?? storeName(copyTo), listsUnavailable: !!j.listsUnavailable, results: Array.isArray(j.results) ? j.results : [] }); load(); }
      else flash("✗ " + (j.error ?? "Copy failed"), false);
    } catch { flash("✗ Network error", false); }
    setBusy(false);
  };
  const closeCopy = () => {
    if (busy) return;
    // Chép xong thì chuyển sang store đích để thấy ngay template mới.
    if (copyRes && copyRes.copied > 0 && copyTo) setStoreFilter(copyTo);
    setCopyDlg(null); setCopyRes(null);
  };

  return (
    <div style={{ maxWidth: 1120, margin: "0 auto", padding: "0 4px" }}>
      <div style={{ ...card, padding: "18px 22px", marginBottom: 14, display: "flex", alignItems: "center", gap: 14, background: "linear-gradient(90deg,#F3FBF6,#fff)" }}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/marketplaces/shopify.png" alt="Shopify" width={42} height={42} style={{ width: 42, height: 42, objectFit: "contain", display: "block", flexShrink: 0 }} />
        <div style={{ flex: 1 }}>
          <div style={{ fontSize: 19, fontWeight: 800 }}>Manage Templates · Shopify</div>
          <div style={{ fontSize: 12.5, color: "var(--muted)" }}>{rows.length} templates</div>
        </div>
        <select value={storeFilter} onChange={(e) => setStoreFilter(e.target.value)} style={{ ...ctl }}>
          {stores.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
        <button disabled={busy} onClick={startFromProduct} style={pill(SHOP_GREEN, "#fff")}>+ From Shopify product</button>
        <button disabled={busy} onClick={newBlank} style={ghost}>+ Blank</button>
        {/* v755 · mang cả bộ template của store đang xem sang store khác (store mới mở) */}
        <button disabled={busy || loading || filtered.length === 0} onClick={() => openCopy(filtered)} title="Copy every template shown below to another store" style={{ ...ghost, opacity: filtered.length === 0 ? .5 : 1 }}>Copy all to store</button>
      </div>

      {msg && <div style={{ marginBottom: 12, fontSize: 13, fontWeight: 600, padding: "10px 14px", borderRadius: 12, background: msg.ok ? "#EAF7F0" : "#FDECEC", color: msg.ok ? "#158A57" : "#C0392B", border: `1px solid ${msg.ok ? "#C7EAD8" : "#F5CFCF"}` }}>{msg.text}</div>}

      {loading ? <div style={{ ...card, padding: 40, textAlign: "center", color: "var(--muted)" }}>Loading…</div>
        : filtered.length === 0 ? <div style={{ ...card, padding: 40, textAlign: "center", color: "var(--muted)" }}>No templates yet</div>
        : <div style={{ display: "grid", gap: 10 }}>
            {filtered.map((t) => (
              <div key={t.id} style={{ ...card, padding: "14px 18px", display: "flex", alignItems: "center", gap: 14 }}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                {t.thumbUrl ? <img src={t.thumbUrl} alt="" width={52} height={52} style={{ width: 52, height: 52, objectFit: "cover", borderRadius: 10, border: "1px solid var(--line)", flexShrink: 0, background: "#F5F6F8" }} />
                  : <div style={{ width: 52, height: 52, borderRadius: 10, border: "1px dashed var(--line)", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 18, color: "var(--muted)", flexShrink: 0, background: "#FAFBFC" }}>🖼️</div>}
                <div style={{ flex: 1, minWidth: 0 }}>
                  {/* v293 · click title = mở Edit (đồng bộ cách thao tác với Manage Products) */}
                  <div onClick={() => editTpl(t)} title="Edit template" style={{ fontWeight: 700, fontSize: 14.5, color: "#1D4ED8", cursor: "pointer", display: "inline-block" }}>{t.name}</div>
                  <div style={{ fontSize: 12, color: "var(--muted)", marginTop: 3 }}>
                    {storeName(t.storeId)} · {t.options.map((o) => `${o.name} (${o.values.length})`).join(" × ") || "no options"} · {t.variants.length} variants · {normPQ(t.personalization).length} personalization · {t.collectionIds.length} collections · {t.publicationIds.length} channels · {t.status}
                  </div>
                </div>
                <button disabled={busy} onClick={() => openCopy([t])} title="Copy this template to another store, or duplicate it in this store" style={ghost}>Copy to store</button>
                <button onClick={() => del(t)} style={{ ...ghost, color: "var(--red)", borderColor: "#F3C9C9" }}>Delete</button>
              </div>
            ))}
          </div>}

      {/* v755 · COPY TO STORE */}
      {copyDlg && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(10,14,20,.45)", zIndex: 2900, display: "flex", alignItems: "center", justifyContent: "center", padding: 20 }} onClick={closeCopy}>
          <div style={{ ...card, width: 560, maxWidth: "96vw", maxHeight: "86vh", overflowY: "auto", padding: 22 }} onClick={(e) => e.stopPropagation()}>
            <b style={{ fontSize: 16 }}>{copyDlg.ids.length === 1 ? "Copy template" : `Copy ${copyDlg.ids.length} templates`}</b>
            <div style={{ fontSize: 12.5, color: "var(--muted)", marginTop: 4 }}>
              From {storeName(copyDlg.fromStore)} · {copyDlg.names.slice(0, 4).join(", ")}{copyDlg.names.length > 4 ? ` +${copyDlg.names.length - 4} more` : ""}
            </div>

            {!copyRes ? (<>
              <div style={{ height: 16 }} />
              <label style={lab}>Copy to store</label>
              <select value={copyTo} onChange={(e) => setCopyTo(e.target.value)} disabled={busy} style={{ ...ctl, width: "100%" }}>
                {stores.map((st) => <option key={st.id} value={st.id}>{st.name}{st.id === copyDlg.fromStore ? " (same store — duplicate)" : ""}</option>)}
              </select>
              <div style={{ fontSize: 12.5, color: "var(--muted)", lineHeight: 1.55, marginTop: 12 }}>
                Copied as is: options, variants, prices, SKUs, product type, category, the three text blocks, custom options and delivery times.
                {copyTo !== copyDlg.fromStore && <> Sales channels and collections are matched by name in the destination store, and the source store name inside the text is replaced with the destination store name.</>}
              </div>
              <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 18 }}>
                <button onClick={closeCopy} disabled={busy} style={ghost}>Cancel</button>
                <button onClick={doCopy} disabled={busy || !copyTo} style={{ ...pill(SHOP_GREEN, "#fff"), opacity: busy || !copyTo ? .6 : 1 }}>{busy ? "Copying…" : "Copy"}</button>
              </div>
            </>) : (<>
              <div style={{ marginTop: 14, fontSize: 13.5, fontWeight: 700, color: copyRes.failed ? "#B7791F" : "#158A57" }}>
                Copied {copyRes.copied} of {copyRes.results.length} to {copyRes.store}
              </div>
              <div style={{ display: "grid", gap: 6, marginTop: 10 }}>
                {copyRes.results.map((r) => (
                  <div key={r.id} style={{ border: "1px solid var(--line)", borderRadius: 10, padding: "9px 12px", fontSize: 12.5 }}>
                    <div style={{ fontWeight: 700, fontSize: 13 }}>{r.newName || r.name || r.id}</div>
                    {!r.ok ? <div style={{ color: "#C0392B", marginTop: 2 }}>Not copied: {r.error ?? "failed"}</div> : (
                      <div style={{ color: "var(--muted)", marginTop: 2, lineHeight: 1.5 }}>
                        Sales channels {r.channels?.kept ?? 0}/{r.channels?.total ?? 0}{r.channels?.fallback ? " (set to Online Store)" : ""}
                        {" · "}Collections {r.collections?.kept ?? 0}/{r.collections?.total ?? 0}
                        {(r.renamed ?? 0) > 0 ? ` · store name replaced ${r.renamed}×` : ""}
                        {(r.channels?.missed ?? []).length > 0 && <div>Channels not in this store: {(r.channels?.missed ?? []).join(", ")}</div>}
                        {(r.collections?.missed ?? []).length > 0 && <div>Collections not in this store: {(r.collections?.missed ?? []).join(", ")}</div>}
                      </div>
                    )}
                  </div>
                ))}
              </div>
              {(copyRes.listsUnavailable || copyRes.results.some((r) => r.ok && (r.channels?.kept ?? 0) === 0)) && (
                <div style={{ marginTop: 12, fontSize: 12.5, lineHeight: 1.5, padding: "9px 12px", borderRadius: 10, background: "#FEF6E7", color: "#8A5A0B", border: "1px solid #F5E0B5" }}>
                  {copyRes.listsUnavailable
                    ? "Sales channels and collections could not be read from the destination store (Shopify API not connected). Open each template and pick them."
                    : "Some templates have no sales channel. Open them and tick Online Store, otherwise listings pushed with them will not show on the storefront."}
                </div>
              )}
              <div style={{ fontSize: 12.5, color: "var(--muted)", lineHeight: 1.5, marginTop: 12 }}>Check prices and the text blocks before using these templates on {copyRes.store}.</div>
              <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 16 }}>
                <button onClick={closeCopy} style={pill(SHOP_GREEN, "#fff")}>Done</button>
              </div>
            </>)}
          </div>
        </div>
      )}

      {/* PRODUCT PICKER */}
      {prodPick && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(10,14,20,.45)", zIndex: 2900, display: "flex", alignItems: "center", justifyContent: "center", padding: 20 }} onClick={() => !busy && setProdPick(null)}>
          <div style={{ ...card, width: 520, maxWidth: "96vw", maxHeight: "86vh", overflowY: "auto", padding: 22 }} onClick={(e) => e.stopPropagation()}>
            <b style={{ fontSize: 16 }}>Pick a Shopify listing to copy from</b>
            <div style={{ height: 14 }} />
            <div style={{ display: "grid", gap: 4, maxHeight: 420, overflowY: "auto" }}>
              {prodPick.list.map((p) => (
                <button key={p.id} disabled={busy} onClick={() => pickProduct(p.id)} style={{ textAlign: "left", padding: "10px 12px", border: "1px solid var(--line)", borderRadius: 10, background: "#fff", cursor: "pointer", fontSize: 13.5 }}>{p.title}</button>
              ))}
            </div>
            <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 16 }}><button onClick={() => setProdPick(null)} style={ghost}>Cancel</button></div>
          </div>
        </div>
      )}

      {/* EDITOR */}
      {draft && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(10,14,20,.5)", zIndex: 3000, display: "flex", alignItems: "flex-start", justifyContent: "center", padding: "26px 16px", overflowY: "auto" }} onClick={() => !busy && setDraft(null)}>
          <div style={{ ...card, width: 760, maxWidth: "98vw", padding: 24 }} onClick={(e) => e.stopPropagation()}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 16 }}>
              <b style={{ fontSize: 17 }}>{draft.id ? "Edit template" : "New template"}</b>
              <button onClick={() => setDraft(null)} style={{ background: "none", border: "none", fontSize: 20, cursor: "pointer", color: "var(--muted)" }}>✕</button>
            </div>

            {/* Thumbnail — ảnh mẫu để nhận diện template trong danh sách. Dán URL ảnh (Shopify CDN / R2 /
                link nhà in). Tự điền khi tạo From Shopify product. */}
            <div style={{ display: "flex", gap: 14, alignItems: "flex-start", marginBottom: 16 }}>
              <div style={{ flexShrink: 0 }}>
                <label style={lab}>Thumbnail</label>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                {draft.thumbUrl ? <img src={draft.thumbUrl} alt="" width={72} height={72} style={{ width: 72, height: 72, objectFit: "cover", borderRadius: 10, border: "1px solid var(--line)", display: "block", background: "#F5F6F8" }} />
                  : <div style={{ width: 72, height: 72, borderRadius: 10, border: "1px dashed var(--line)", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 22, color: "var(--muted)", background: "#FAFBFC" }}>🖼️</div>}
              </div>
              <div style={{ flex: 1 }}>
                <label style={lab}>Thumbnail image URL</label>
                <input value={draft.thumbUrl} onChange={(e) => setD({ thumbUrl: e.target.value })} placeholder="https://…  (dán link ảnh mẫu — Shopify CDN, R2, hoặc link nhà in)" style={{ ...ctl, width: "100%" }} />
                <div style={{ fontSize: 11.5, color: "var(--muted)", marginTop: 5 }}>Tạo từ &quot;+ From Shopify product&quot; thì ô này tự điền ảnh listing. Template Blank thì dán URL ảnh vào đây.</div>
              </div>
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 14, marginBottom: 16 }}>
              <div><label style={lab}>Template name</label><input value={draft.name} onChange={(e) => setD({ name: e.target.value })} style={{ ...ctl, width: "100%" }} /></div>
              <div><label style={lab}>Store</label><input value={storeName(draft.storeId)} disabled style={{ ...ctl, width: "100%", background: "#F5F6F8" }} /></div>
              <div><label style={lab}>Status</label><select value={draft.status} onChange={(e) => setD({ status: e.target.value })} style={{ ...ctl, width: "100%" }}><option value="DRAFT">Draft</option><option value="ACTIVE">Active</option><option value="ARCHIVED">Archived</option></select></div>
              <div><label style={lab}>Type</label><input value={draft.productType} onChange={(e) => setD({ productType: e.target.value })} placeholder="Personalized" style={{ ...ctl, width: "100%" }} /></div>
              <div><label style={lab}>Vendor</label><input value={draft.vendor} onChange={(e) => setD({ vendor: e.target.value })} style={{ ...ctl, width: "100%" }} /></div>
              <div><label style={lab}>Theme template (suffix)</label><input value={draft.themeTemplate} onChange={(e) => setD({ themeTemplate: e.target.value })} placeholder="(Default product)" style={{ ...ctl, width: "100%" }} /></div>
            </div>

            {/* AI CONTENT — nguồn sự thật cho AI Optimize + 3 tab mô tả */}
            <div style={{ border: "1px solid #DCE9F5", background: "#F7FBFF", borderRadius: 12, padding: "14px 16px", marginBottom: 16 }}>
              <div style={{ fontSize: 13, fontWeight: 800, marginBottom: 10 }}>AI content · description tabs</div>
              <label style={lab}>Product info</label>
              <textarea value={draft.baseDescription} onChange={(e) => setD({ baseDescription: e.target.value })} placeholder={"Personalized hardcover children's book. The child's name appears on the cover and is woven through the story. 24 illustrated pages, premium thick paper, glossy or matte finish. Printed in the USA, made to order. For kids ages 0-8."} style={{ ...ctl, width: "100%", minHeight: 76, resize: "vertical" }} />
              <label style={{ ...lab, marginTop: 10 }}>Product Details</label>
              <textarea value={draft.productDetails} onChange={(e) => setD({ productDetails: e.target.value })} placeholder={"Material: Premium hardcover\nPages: 24 fully illustrated pages\nSizes: 11\"x8.5\" or 8\"x8\"\nPaper: Glossy or Matte\nPersonalization: Child's name on the cover and throughout the story\n30-day money-back guarantee"} style={{ ...ctl, width: "100%", minHeight: 96, resize: "vertical" }} />
              <label style={{ ...lab, marginTop: 10 }}>Shipping info</label>
              <textarea value={draft.shippingInfo} onChange={(e) => setD({ shippingInfo: e.target.value })} placeholder={"Processing Time: All orders are processed within 1-3 business days.\nShipping Time: 3-5 business days (US).\nShipping Cost: Free 3-day shipping on all US orders.\nTracking: You'll receive a tracking number by email once your order ships."} style={{ ...ctl, width: "100%", minHeight: 96, resize: "vertical" }} />
            </div>

            {/* ── ESTIMATED DELIVERY ── số ngày làm việc cho widget trên trang sản phẩm.
                4 nước có ô riêng (CA/GB/AU/DE) + Rest of world; nước không điền → chạy theo Rest of world.
                "🔄 Update Template" trong Manage Products đẩy mấy số này lên listing (metafield fusion.delivery). */}
            <div style={{ border: "1px solid #E3DCF5", background: "#FAF8FF", borderRadius: 12, padding: "14px 16px", marginBottom: 16 }}>
              <div style={{ fontSize: 13, fontWeight: 800, marginBottom: 10 }}>🚚 Estimated delivery · business days</div>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 10 }}>
                <div>
                  <label style={lab}>Processing</label>
                  <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                    <input type="number" min={0} max={180} value={draft.shipProcMin ?? ""} onChange={(e) => setD({ shipProcMin: numOrNull(e.target.value) })} placeholder="1" style={{ ...ctl, width: "100%", padding: "8px 10px" }} />
                    <span style={{ color: "var(--muted)" }}>–</span>
                    <input type="number" min={0} max={180} value={draft.shipProcMax ?? ""} onChange={(e) => setD({ shipProcMax: numOrNull(e.target.value) })} placeholder="3" style={{ ...ctl, width: "100%", padding: "8px 10px" }} />
                  </div>
                </div>
                <div>
                  <label style={lab}>United States</label>
                  <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                    <input type="number" min={0} max={180} value={draft.shipUsMin ?? ""} onChange={(e) => setD({ shipUsMin: numOrNull(e.target.value) })} placeholder="4" style={{ ...ctl, width: "100%", padding: "8px 10px" }} />
                    <span style={{ color: "var(--muted)" }}>–</span>
                    <input type="number" min={0} max={180} value={draft.shipUsMax ?? ""} onChange={(e) => setD({ shipUsMax: numOrNull(e.target.value) })} placeholder="8" style={{ ...ctl, width: "100%", padding: "8px 10px" }} />
                  </div>
                </div>
                {SHIP_COUNTRIES.map((c) => (
                  <div key={c.cc}>
                    <label style={lab}>{c.label}</label>
                    <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                      <input type="number" min={0} max={180} value={cGet(c.cc, 0)} onChange={(e) => cSet(c.cc, 0, numOrNull(e.target.value))} placeholder={c.ph[0]} style={{ ...ctl, width: "100%", padding: "8px 10px" }} />
                      <span style={{ color: "var(--muted)" }}>–</span>
                      <input type="number" min={0} max={180} value={cGet(c.cc, 1)} onChange={(e) => cSet(c.cc, 1, numOrNull(e.target.value))} placeholder={c.ph[1]} style={{ ...ctl, width: "100%", padding: "8px 10px" }} />
                    </div>
                  </div>
                ))}
                <div>
                  <label style={lab}>Rest of world</label>
                  <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                    <input type="number" min={0} max={180} value={draft.shipIntlMin ?? ""} onChange={(e) => setD({ shipIntlMin: numOrNull(e.target.value) })} placeholder="10" style={{ ...ctl, width: "100%", padding: "8px 10px" }} />
                    <span style={{ color: "var(--muted)" }}>–</span>
                    <input type="number" min={0} max={180} value={draft.shipIntlMax ?? ""} onChange={(e) => setD({ shipIntlMax: numOrNull(e.target.value) })} placeholder="30" style={{ ...ctl, width: "100%", padding: "8px 10px" }} />
                  </div>
                </div>
                <div>
                  <label style={lab}>Cut-off hour</label>
                  <input type="number" min={0} max={23} value={draft.shipCutoffHour ?? ""} onChange={(e) => setD({ shipCutoffHour: numOrNull(e.target.value) })} placeholder="14" style={{ ...ctl, width: "100%", padding: "8px 10px" }} />
                </div>
              </div>
              {/* Xem trước ngay tại đây — khỏi phải deploy rồi mở web mới biết ra ngày nào */}
              <div style={{ marginTop: 10, fontSize: 12.5, color: "#4C3A87", background: "#fff", border: "1px solid #E3DCF5", borderRadius: 9, padding: "8px 12px" }}>
                {(() => {
                  const bd = (from: Date, n: number) => { const d = new Date(from); let left = n; while (left > 0) { d.setDate(d.getDate() + 1); if (d.getDay() !== 0 && d.getDay() !== 6) left--; } return d; };
                  const f = (d: Date) => d.toLocaleDateString("en-US", { month: "short", day: "2-digit" });
                  const pMin = draft.shipProcMin ?? 1, pMax = draft.shipProcMax ?? 3, uMin = draft.shipUsMin ?? 4, uMax = draft.shipUsMax ?? 8;
                  const now = new Date();
                  const start = (draft.shipCutoffHour != null && now.getHours() >= draft.shipCutoffHour) ? bd(now, 1) : now;
                  return <>US · ships <b>{f(bd(start, pMin))} – {f(bd(start, pMax))}</b> · arrives <b>{f(bd(start, pMin + uMin))} – {f(bd(start, pMax + uMax))}</b></>;
                })()}
              </div>
            </div>

            {/* OPTIONS */}
            <div style={{ ...lab, fontSize: 13, color: "var(--ink)", marginBottom: 8 }}>Options</div>
            {draft.options.map((o, i) => (
              <div key={i} style={{ display: "flex", gap: 8, marginBottom: 8 }}>
                <input value={o.name} onChange={(e) => setOptionName(i, e.target.value)} placeholder="Option name (e.g. Size)" style={{ ...ctl, width: 180 }} />
                <input value={optTexts[i] ?? o.values.join(", ")} onChange={(e) => setOptionValuesText(i, e.target.value)} placeholder="Values, comma-separated (e.g. 8x8, 10x10, 12x12)" style={{ ...ctl, flex: 1 }} />
                <button onClick={() => removeOption(i)} style={{ ...ghost, color: "var(--red)", padding: "8px 12px" }}>×</button>
              </div>
            ))}
            {draft.options.length < 3 && <button onClick={addOption} style={{ ...ghost, fontSize: 12.5, marginBottom: 14 }}>+ Add option</button>}

            {/* VARIANTS GRID */}
            {draft.variants.length > 0 && (
              <div style={{ marginTop: 10, marginBottom: 16 }}>
                <div style={{ ...lab, fontSize: 13, color: "var(--ink)", marginBottom: 8 }}>Variants ({draft.variants.length})</div>
                <div style={{ border: "1px solid var(--line)", borderRadius: 12, overflow: "hidden", maxHeight: 320, overflowY: "auto" }}>
                  <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12.5 }}>
                    <thead><tr style={{ background: "#F7F8FA", textAlign: "left" }}>
                      {draft.options.filter((o) => o.name).map((o) => <th key={o.name} style={{ padding: "8px 10px" }}>{o.name}</th>)}
                      <th style={{ padding: "8px 10px", width: 100 }}>Price</th><th style={{ padding: "8px 10px", width: 110 }}>Compare-at</th><th style={{ padding: "8px 10px", width: 130 }}>SKU</th>
                    </tr></thead>
                    <tbody>
                      {draft.variants.map((v, i) => (
                        <tr key={i} style={{ borderTop: "1px solid var(--line)" }}>
                          {draft.options.filter((o) => o.name).map((o) => <td key={o.name} style={{ padding: "6px 10px" }}>{v.options[o.name] ?? "—"}</td>)}
                          <td style={{ padding: "4px 8px" }}><input type="number" step="0.01" min="0" value={v.price} onChange={(e) => setVariant(i, { price: e.target.value })} style={{ ...ctl, width: 84, padding: "6px 8px", textAlign: "right" }} /></td>
                          <td style={{ padding: "4px 8px" }}><input type="number" step="0.01" min="0" value={v.compareAtPrice ?? ""} onChange={(e) => setVariant(i, { compareAtPrice: e.target.value || null })} placeholder="—" style={{ ...ctl, width: 94, padding: "6px 8px", textAlign: "right" }} /></td>
                          <td style={{ padding: "4px 8px" }}><input value={v.sku} onChange={(e) => setVariant(i, { sku: e.target.value })} style={{ ...ctl, width: 120, padding: "6px 8px" }} /></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {/* ── PERSONALIZATION ── ô khách tự điền trên trang sản phẩm.
                Giống Etsy: tối đa 5 câu, tối đa 1 câu upload. Bấm "Push personalization"
                trong Manage Products để đẩy lên listing (metafield fusion.options). */}
            <div style={{ border: "1px solid #F0DCC6", background: "#FFFBF5", borderRadius: 12, padding: "14px 16px", marginBottom: 16 }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 10 }}>
                <div style={{ fontSize: 13, fontWeight: 800 }}>✏️ Personalization · buyer inputs</div>
                <div style={{ fontSize: 12, color: "var(--muted)" }}>{draft.personalization.length}/5</div>
              </div>

              {draft.personalization.map((q, i) => (
                <div key={i} style={{ border: "1px solid var(--line)", background: "#fff", borderRadius: 10, padding: "10px 12px", marginBottom: 8 }}>
                  <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                    <select
                      value={q.type}
                      onChange={(e) => {
                        const t = e.target.value as PQType;
                        if (t === "upload" && q.type !== "upload" && hasUpload) return;   // Etsy chỉ cho 1 câu upload
                        setPQ(i, { type: t, options: [], instructions: t === "dropdown" ? "" : q.instructions });
                        setPqTexts((ts) => { const n = [...ts]; n[i] = ""; return n; });
                      }}
                      style={{ ...ctl, width: 140, padding: "8px 10px" }}
                    >
                      <option value="text">{PQ_LABEL.text}</option>
                      <option value="dropdown">{PQ_LABEL.dropdown}</option>
                      <option value="upload" disabled={hasUpload && q.type !== "upload"}>{PQ_LABEL.upload}</option>
                    </select>
                    <input value={q.label} maxLength={45} onChange={(e) => setPQ(i, { label: e.target.value })} placeholder="Question shown to the buyer (e.g. Name for Dedication)" style={{ ...ctl, flex: 1, padding: "8px 10px" }} />
                    <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 12.5, whiteSpace: "nowrap", cursor: "pointer" }}>
                      <input type="checkbox" checked={q.required} onChange={(e) => setPQ(i, { required: e.target.checked })} />Required
                    </label>
                    <button onClick={() => movePQ(i, -1)} disabled={i === 0} style={{ ...ghost, padding: "7px 9px", opacity: i === 0 ? .35 : 1 }}>↑</button>
                    <button onClick={() => movePQ(i, 1)} disabled={i === draft.personalization.length - 1} style={{ ...ghost, padding: "7px 9px", opacity: i === draft.personalization.length - 1 ? .35 : 1 }}>↓</button>
                    <button onClick={() => removePQ(i)} style={{ ...ghost, color: "var(--red)", padding: "7px 10px" }}>×</button>
                  </div>

                  {q.type === "text" && (
                    <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
                      <input value={q.instructions} maxLength={120} onChange={(e) => setPQ(i, { instructions: e.target.value })} placeholder="Hint under the field (optional)" style={{ ...ctl, flex: 1, padding: "8px 10px" }} />
                      <input type="number" min={1} max={1024} value={q.maxChars} onChange={(e) => setPQ(i, { maxChars: Math.min(Math.max(parseInt(e.target.value, 10) || 1, 1), 1024) })} style={{ ...ctl, width: 100, padding: "8px 10px" }} />
                      <span style={{ fontSize: 12, color: "var(--muted)", alignSelf: "center", whiteSpace: "nowrap" }}>max chars</span>
                    </div>
                  )}

                  {q.type === "dropdown" && (
                    <div style={{ marginTop: 8 }}>
                      <input value={pqTexts[i] ?? q.options.join(", ")} onChange={(e) => setPQOptionsText(i, e.target.value)} placeholder="Choices, comma-separated (e.g. Girl-themed, Boy-themed)" style={{ ...ctl, width: "100%", padding: "8px 10px" }} />
                    </div>
                  )}

                  {q.type === "upload" && (
                    <div style={{ display: "grid", gap: 8, marginTop: 8 }}>
                      <input value={q.instructions} maxLength={120} onChange={(e) => setPQ(i, { instructions: e.target.value })} placeholder="Hint under the field (optional)" style={{ ...ctl, width: "100%", padding: "8px 10px" }} />
                      <div style={{ display: "flex", gap: 8 }}>
                        <input value={pqTexts[i] ?? q.options.join(", ")} onChange={(e) => setPQOptionsText(i, e.target.value)} placeholder="Photo labels, comma-separated — leave empty for unlabeled" style={{ ...ctl, flex: 1, padding: "8px 10px" }} />
                        <input type="number" min={1} max={10} disabled={q.options.length > 0} value={q.options.length > 0 ? q.options.length : q.maxFiles} onChange={(e) => setPQ(i, { maxFiles: Math.min(Math.max(parseInt(e.target.value, 10) || 1, 1), 10) })} style={{ ...ctl, width: 90, padding: "8px 10px", background: q.options.length > 0 ? "#F5F6F8" : "#fff" }} />
                        <span style={{ fontSize: 12, color: "var(--muted)", alignSelf: "center", whiteSpace: "nowrap" }}>photos</span>
                      </div>
                    </div>
                  )}
                </div>
              ))}

              {draft.personalization.length < 5 && (
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  <button onClick={() => addPQ("text")} style={{ ...ghost, fontSize: 12.5 }}>+ Text box</button>
                  <button onClick={() => addPQ("dropdown")} style={{ ...ghost, fontSize: 12.5 }}>+ Dropdown</button>
                  <button onClick={() => addPQ("upload")} disabled={hasUpload} style={{ ...ghost, fontSize: 12.5, opacity: hasUpload ? .4 : 1 }}>+ Photo upload</button>
                </div>
              )}
            </div>

            {/* CATEGORY */}
            <div style={{ ...lab, fontSize: 13, color: "var(--ink)", marginBottom: 8 }}>Category</div>
            <div style={{ display: "flex", gap: 8, alignItems: "center", marginBottom: 8 }}>
              <div style={{ flex: 1, fontSize: 13.5, padding: "8px 12px", border: "1px solid var(--line)", borderRadius: 10, background: draft.category ? "#F3FBF6" : "#fff" }}>{draft.category?.name || "— none —"}</div>
              {draft.category && <button onClick={() => setD({ category: null })} style={{ ...ghost, padding: "8px 12px" }}>Clear</button>}
            </div>
            <div style={{ display: "flex", gap: 8, marginBottom: 6 }}>
              <input value={catQ} onChange={(e) => setCatQ(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); searchCat(); } }} placeholder="Search category (e.g. book)…" style={{ ...ctl, flex: 1 }} />
              <button disabled={busy} onClick={searchCat} style={ghost}>Search</button>
            </div>
            {catHits.length > 0 && (
              <div style={{ display: "grid", gap: 3, marginBottom: 12, maxHeight: 160, overflowY: "auto" }}>
                {catHits.map((c) => <button key={c.id} onClick={() => { setD({ category: { id: c.id, name: c.label } }); setCatHits([]); setCatQ(""); }} style={{ textAlign: "left", padding: "8px 10px", border: "1px solid var(--line)", borderRadius: 8, background: "#fff", cursor: "pointer", fontSize: 12.5 }}>{c.label}</button>)}
              </div>
            )}

            {/* CATEGORY METAFIELDS (copied from source product) */}
            {draft.categoryMetafields.length > 0 && (
              <div style={{ marginBottom: 14 }}>
                <div style={{ ...lab, fontSize: 13, color: "var(--ink)", marginBottom: 8 }}>Category metafields (copied from source listing)</div>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                  {draft.categoryMetafields.map((m, i) => (
                    <span key={i} style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12, background: "#F1F5F9", borderRadius: 999, padding: "4px 10px" }}>
                      <b>{m.key}</b>: {m.value.length > 30 ? m.value.slice(0, 30) + "…" : m.value}
                      <button onClick={() => setD({ categoryMetafields: draft.categoryMetafields.filter((_, k) => k !== i) })} style={{ border: "none", background: "none", cursor: "pointer", color: "var(--muted)", fontSize: 13 }}>×</button>
                    </span>
                  ))}
                </div>
              </div>
            )}

            {/* COLLECTIONS + CHANNELS */}
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16, marginBottom: 18 }}>
              <div>
                <div style={{ ...lab, fontSize: 13, color: "var(--ink)" }}>Collections</div>
                {colls.length === 0 ? <div style={{ fontSize: 12, color: "var(--muted)" }}>No manual collections.</div>
                  : <div style={{ display: "grid", gap: 3, maxHeight: 160, overflowY: "auto" }}>{colls.map((c) => (
                      <label key={c.id} style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13, padding: "5px 6px", cursor: "pointer" }}>
                        <input type="checkbox" checked={draft.collectionIds.includes(c.id)} onChange={() => toggleId("collectionIds", c.id)} />{c.label}</label>
                    ))}</div>}
              </div>
              <div>
                <div style={{ ...lab, fontSize: 13, color: "var(--ink)" }}>Sales channels</div>
                {pubs.length === 0 ? <div style={{ fontSize: 12, color: "var(--muted)" }}>None available.</div>
                  : <div style={{ display: "grid", gap: 3, maxHeight: 160, overflowY: "auto" }}>{pubs.map((c) => (
                      <label key={c.id} style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13, padding: "5px 6px", cursor: "pointer" }}>
                        <input type="checkbox" checked={draft.publicationIds.includes(c.id)} onChange={() => toggleId("publicationIds", c.id)} />{c.label}</label>
                    ))}</div>}
              </div>
            </div>

            <div style={{ display: "flex", justifyContent: "flex-end", gap: 10 }}>
              <button onClick={() => setDraft(null)} style={ghost}>Cancel</button>
              <button disabled={busy} onClick={save} style={{ ...pill(SHOP_GREEN, "#fff"), opacity: busy ? .6 : 1 }}>{busy ? "Saving…" : "Save template"}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
