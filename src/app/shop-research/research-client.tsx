"use client";
import { useCallback, useEffect, useMemo, useState } from "react";

/**
 * v741 · SHOP RESEARCH — nhập link/tên shop Etsy → toàn bộ listing + số liệu theo ngày.
 * Giao diện dùng đúng bộ class của FUSION (page-head / card / filters / field / pipe-card / btn):
 * gọn, không trang trí — mọi thứ trên màn hình đều là số để ra quyết định.
 * Lưu ý nghiệp vụ: Etsy không công bố sale từng listing → "Est. sold" = tồn kho giảm giữa 2 lần chụp.
 */

type Shop = {
  id: string; name: string; url: string | null; icon_url: string | null;
  sold_count: number | null; favorers: number | null; active_count: number | null;
  review_avg: string | null; review_count: number | null; opened_at: string | null;
  last_snap_at: string | null; last_error: string | null;
  day?: string | null; prev_day?: string | null; sold_today?: number | null; sold_prev?: number | null;
};
type Listing = {
  id: string; title: string; url: string; img: string | null; price: number | null; currency: string | null;
  tags: string[]; listedAt: string | null; favs: number; views: number; qty: number | null;
  dFav: number | null; dViews: number | null; sold1: number | null;
  wFav: number | null; wViews: number | null; sold7: number | null;
};
type Detail = { shop: Shop; series: { day: string; sold_count: number | null }[]; listings: Listing[]; days: { d0: string | null; d1: string | null; d7: string | null }; isAdmin: boolean };

const n = (v: number | null | undefined) => (v == null ? "—" : v.toLocaleString());
const ageDays = (iso: string | null) => (iso ? Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 86400000)) : null);
const ymd = (iso: string | null) => (iso ? new Date(iso).toISOString().slice(0, 10) : "—");
const PAGE = 50;

// Chênh lệch: xanh khi tăng, mờ khi 0, "—" khi chưa đủ 2 lần chụp.
function Delta({ v }: { v: number | null }) {
  if (v == null) return <span style={{ color: "var(--faint)" }}>—</span>;
  if (v === 0) return <span style={{ color: "var(--faint)" }}>0</span>;
  return <span style={{ color: v > 0 ? "var(--green)" : "var(--red)", fontWeight: 700 }}>{v > 0 ? "+" : ""}{v.toLocaleString()}</span>;
}

const th: React.CSSProperties = { padding: "8px 10px", fontSize: 11, fontWeight: 700, color: "var(--muted)", textTransform: "uppercase", letterSpacing: ".04em", textAlign: "right", whiteSpace: "nowrap", borderBottom: "1px solid var(--line)" };
const td: React.CSSProperties = { padding: "8px 10px", fontSize: 13, textAlign: "right", whiteSpace: "nowrap", borderBottom: "1px solid var(--line)", verticalAlign: "middle" };

export default function ResearchClient() {
  const [shops, setShops] = useState<Shop[]>([]);
  const [sel, setSel] = useState("");
  const [detail, setDetail] = useState<Detail | null>(null);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState("");       // "add" | "refresh" | "load" | ""
  const [err, setErr] = useState("");
  const [q, setQ] = useState("");
  const [sort, setSort] = useState("hot");
  const [within, setWithin] = useState("");
  const [page, setPage] = useState(1);

  const loadShops = useCallback(async (pick?: string) => {
    const j = await fetch("/api/research/shops").then((r) => r.json()).catch(() => null);
    if (j?.ok) { setShops(j.shops); setSel((cur) => pick ?? (cur || j.shops[0]?.id || "")); }
    else if (j?.error) setErr(j.error);
  }, []);
  useEffect(() => { loadShops(); }, [loadShops]);

  const loadDetail = useCallback(async (id: string) => {
    if (!id) { setDetail(null); return; }
    setBusy("load");
    const j = await fetch(`/api/research/shops/${id}`).then((r) => r.json()).catch(() => null);
    if (j?.ok) setDetail(j); else setErr(j?.error ?? "Load failed");
    setBusy("");
  }, []);
  useEffect(() => { setPage(1); loadDetail(sel); }, [sel, loadDetail]);

  // Số liệu cũ hơn 20 giờ (cron chưa kịp chạy) → tự cập nhật 1 lần khi mở shop, không cần bấm.
  const [autoDone, setAutoDone] = useState<Record<string, boolean>>({});
  useEffect(() => {
    const sh = detail?.shop;
    if (!sh || busy || autoDone[sh.id]) return;
    const stale = !sh.last_snap_at || Date.now() - new Date(sh.last_snap_at).getTime() > 20 * 3600 * 1000;
    if (!stale) return;
    setAutoDone((m) => ({ ...m, [sh.id]: true }));
    (async () => {
      setBusy("refresh");
      await fetch(`/api/research/shops/${sh.id}`, { method: "POST" }).catch(() => null);
      setBusy("");
      await loadShops(sh.id); await loadDetail(sh.id);
    })();
  }, [detail, busy, autoDone, loadShops, loadDetail]);

  const add = async () => {
    if (!input.trim() || busy) return;
    setBusy("add"); setErr("");
    const j = await fetch("/api/research/shops", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ input }) }).then((r) => r.json()).catch(() => null);
    setBusy("");
    if (j?.ok) { setInput(""); if (j.snap && j.snap.ok === false) setErr(String(j.snap.error ?? "")); await loadShops(j.id); if (j.id === sel) loadDetail(j.id); }
    else setErr(j?.error ?? "Failed");
  };
  const refresh = async () => {
    if (!sel || busy) return;
    setBusy("refresh"); setErr("");
    const j = await fetch(`/api/research/shops/${sel}`, { method: "POST" }).then((r) => r.json()).catch(() => null);
    setBusy("");
    if (j && j.ok === false) setErr(String(j.error ?? "Refresh failed"));
    await loadShops(sel); await loadDetail(sel);
  };
  const remove = async () => {
    if (!sel || !detail || !window.confirm(`Remove ${detail.shop.name} and its data?`)) return;
    await fetch(`/api/research/shops/${sel}`, { method: "DELETE" });
    setSel(""); setDetail(null); await loadShops("");
  };

  const hasPrev = !!detail?.days.d1;
  // Điểm "đang bán tốt": có số so sánh → bán ước tính nặng nhất, rồi favorite/views tăng.
  // Chưa đủ 2 lần chụp → tốc độ favorite mỗi ngày kể từ lúc đăng.
  const score = useCallback((l: Listing) => {
    if (hasPrev) return (l.sold7 ?? l.sold1 ?? 0) * 6 + (l.sold1 ?? 0) * 6 + (l.wFav ?? l.dFav ?? 0) * 2 + (l.wViews ?? l.dViews ?? 0) / 25;
    const a = ageDays(l.listedAt);
    return l.favs / Math.max(7, a ?? 365);
  }, [hasPrev]);

  const rows = useMemo(() => {
    let r = detail?.listings ?? [];
    const k = q.trim().toLowerCase();
    if (k) r = r.filter((l) => l.title.toLowerCase().indexOf(k) >= 0 || l.tags.some((t) => t.toLowerCase().indexOf(k) >= 0));
    if (within) { const lim = Number(within); r = r.filter((l) => { const a = ageDays(l.listedAt); return a != null && a <= lim; }); }
    const by: Record<string, (a: Listing, b: Listing) => number> = {
      hot: (a, b) => score(b) - score(a),
      sold: (a, b) => (b.sold7 ?? b.sold1 ?? 0) - (a.sold7 ?? a.sold1 ?? 0),
      dfav: (a, b) => (b.dFav ?? 0) - (a.dFav ?? 0),
      favs: (a, b) => b.favs - a.favs,
      dviews: (a, b) => (b.dViews ?? 0) - (a.dViews ?? 0),
      new: (a, b) => (b.listedAt ?? "").localeCompare(a.listedAt ?? ""),
      old: (a, b) => (a.listedAt ?? "9").localeCompare(b.listedAt ?? "9"),
      price: (a, b) => (b.price ?? 0) - (a.price ?? 0),
    };
    return r.slice().sort(by[sort] ?? by.hot);
  }, [detail, q, within, sort, score]);

  const topTags = useMemo(() => {
    const c: Record<string, number> = {};
    for (const l of detail?.listings ?? []) for (const t of l.tags) c[t] = (c[t] ?? 0) + 1;
    return Object.keys(c).map((t) => ({ t, c: c[t] })).sort((a, b) => b.c - a.c).slice(0, 14);
  }, [detail]);

  const s = detail?.shop;
  const ser = detail?.series ?? [];
  const soldDelta = ser.length >= 2 && ser[0].sold_count != null && ser[1].sold_count != null ? ser[0].sold_count - ser[1].sold_count : null;
  const pages = Math.max(1, Math.ceil(rows.length / PAGE));
  const view = rows.slice((page - 1) * PAGE, page * PAGE);

  return (
    <div>
      <div className="page-head">
        <div className="page-actions">
          {sel && <button className="btn" onClick={refresh} disabled={!!busy}>{busy === "refresh" ? "Updating…" : "Update now"}</button>}
          {sel && detail?.isAdmin && <button className="btn" onClick={remove} disabled={!!busy}>Remove shop</button>}
        </div>
      </div>

      <div className="card" style={{ padding: "16px 18px", marginBottom: 14 }}>
        <div className="filters">
          <div className="field" style={{ gridColumn: "span 2" }}>
            <label>Add Etsy shop</label>
            <input placeholder="Shop link, listing link or shop name" value={input}
              onChange={(e) => setInput(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") add(); }} />
          </div>
          <div className="field" style={{ alignSelf: "end" }}>
            <button className="btn btn-primary" onClick={add} disabled={!!busy || !input.trim()}>{busy === "add" ? "Fetching…" : "Fetch shop"}</button>
          </div>
          <div className="field">
            <label>Tracked shop</label>
            <select value={sel} onChange={(e) => setSel(e.target.value)}>
              {!shops.length && <option value="">No shop yet</option>}
              {shops.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
            </select>
          </div>
        </div>
        {err && <div style={{ color: "var(--red)", fontSize: 12.5, marginTop: 10 }}>{err}</div>}
      </div>

      {!sel && <div className="panel empty">Add a shop to start. Listings are fetched now and re-checked every day to show what is moving.</div>}

      {s && (
        <>
          <div className="dash-row">
            <div className="pipe-card" style={{ borderTopColor: "#1F5FAF" }}>
              <div className="pipe-l">{s.name} · total sales</div>
              <div className="pipe-v">{n(s.sold_count)} {soldDelta != null && <span className="pipe-delta" style={{ color: soldDelta > 0 ? "var(--green)" : "var(--faint)" }}>{soldDelta > 0 ? "+" : ""}{soldDelta.toLocaleString()}</span>}</div>
              <div className="pipe-sub">{soldDelta != null ? `sold between ${ser[1].day} and ${ser[0].day}` : "daily sales appear after the 2nd snapshot"}</div>
            </div>
            <div className="pipe-card" style={{ borderTopColor: "#5A6272" }}>
              <div className="pipe-l">Active listings</div>
              <div className="pipe-v">{n(detail?.listings.length ?? s.active_count)}</div>
              <div className="pipe-sub">{s.opened_at ? `shop opened ${ymd(s.opened_at)}` : " "}</div>
            </div>
            <div className="pipe-card" style={{ borderTopColor: "#B7791F" }}>
              <div className="pipe-l">Shop favorites · rating</div>
              <div className="pipe-v">{n(s.favorers)} <span className="pipe-q">{s.review_avg ? `(${Number(s.review_avg).toFixed(2)} · ${n(s.review_count)} reviews)` : ""}</span></div>
              <div className="pipe-sub">{s.last_snap_at ? `updated ${new Date(s.last_snap_at).toLocaleString()}` : "not fetched yet"}{s.last_error ? ` · ${s.last_error}` : ""}</div>
            </div>
          </div>

          <div className="card" style={{ padding: "16px 18px", marginBottom: 14 }}>
            <div className="filters">
              <div className="field" style={{ gridColumn: "span 2" }}>
                <label>Search</label>
                <input placeholder="Title or tag…" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} />
              </div>
              <div className="field">
                <label>Sort by</label>
                <select value={sort} onChange={(e) => { setSort(e.target.value); setPage(1); }}>
                  <option value="hot">Selling now (best estimate)</option>
                  <option value="sold">Est. sold</option>
                  <option value="dfav">Favorites gained</option>
                  <option value="dviews">Views gained</option>
                  <option value="favs">Total favorites</option>
                  <option value="new">Newest listed</option>
                  <option value="old">Oldest listed</option>
                  <option value="price">Price</option>
                </select>
              </div>
              <div className="field">
                <label>Listed within</label>
                <select value={within} onChange={(e) => { setWithin(e.target.value); setPage(1); }}>
                  <option value="">Any time</option>
                  <option value="30">30 days</option>
                  <option value="90">90 days</option>
                  <option value="365">1 year</option>
                </select>
              </div>
            </div>
            {topTags.length > 0 && (
              <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 12 }}>
                {topTags.map((x) => (
                  <button key={x.t} onClick={() => { setQ(x.t); setPage(1); }}
                    style={{ fontSize: 12, border: "1px solid var(--line)", background: q === x.t ? "var(--blue-50, #EEF4FF)" : "#fff", borderRadius: 999, padding: "3px 10px", cursor: "pointer", color: "var(--ink)" }}>
                    {x.t} <span style={{ color: "var(--muted)" }}>{x.c}</span>
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="card" style={{ padding: 0, overflowX: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse" }}>
              <thead>
                <tr>
                  <th style={{ ...th, textAlign: "left", width: 44 }}>#</th>
                  <th style={{ ...th, textAlign: "left" }}>Listing</th>
                  <th style={th}>Price</th>
                  <th style={th}>Listed</th>
                  <th style={th}>Favorites</th>
                  <th style={th} title={detail?.days.d1 ? `vs ${detail.days.d1}` : "needs 2 snapshots"}>Fav +day</th>
                  <th style={th} title={detail?.days.d7 ? `vs ${detail.days.d7}` : ""}>Fav +7d</th>
                  <th style={th}>Views +day</th>
                  <th style={th} title="Stock drop between snapshots — an estimate, Etsy does not publish per-listing sales">Est. sold day</th>
                  <th style={th} title="Stock drop over the last week">Est. sold 7d</th>
                </tr>
              </thead>
              <tbody>
                {view.map((l, i) => {
                  const a = ageDays(l.listedAt);
                  return (
                    <tr key={l.id}>
                      <td style={{ ...td, textAlign: "left", color: "var(--muted)" }}>{(page - 1) * PAGE + i + 1}</td>
                      <td style={{ ...td, textAlign: "left", whiteSpace: "normal", minWidth: 320 }}>
                        <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
                          {l.img
                            // eslint-disable-next-line @next/next/no-img-element
                            ? <img src={l.img} alt="" loading="lazy" style={{ width: 48, height: 48, borderRadius: 8, objectFit: "cover", flexShrink: 0, border: "1px solid var(--line)" }} />
                            : <span style={{ width: 48, height: 48, borderRadius: 8, background: "var(--line)", flexShrink: 0 }} />}
                          <div style={{ minWidth: 0 }}>
                            <a href={l.url} target="_blank" rel="noreferrer" style={{ fontWeight: 600, color: "var(--ink)", display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical" as const, overflow: "hidden", lineHeight: 1.35 }}>{l.title}</a>
                            <div style={{ fontSize: 11.5, color: "var(--muted)", marginTop: 2, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", maxWidth: 520 }}>{l.tags.slice(0, 6).join(" · ")}</div>
                          </div>
                        </div>
                      </td>
                      <td style={td}>{l.price != null ? `${l.currency === "USD" || !l.currency ? "$" : ""}${l.price.toFixed(2)}${l.currency && l.currency !== "USD" ? " " + l.currency : ""}` : "—"}</td>
                      <td style={td}>{ymd(l.listedAt)}<div style={{ fontSize: 11, color: "var(--muted)" }}>{a != null ? `${a}d` : ""}</div></td>
                      <td style={{ ...td, fontWeight: 700 }}>{n(l.favs)}</td>
                      <td style={td}><Delta v={l.dFav} /></td>
                      <td style={td}><Delta v={l.wFav} /></td>
                      <td style={td}><Delta v={l.dViews} /></td>
                      <td style={td}><Delta v={l.sold1} /></td>
                      <td style={td}><Delta v={l.sold7} /></td>
                    </tr>
                  );
                })}
                {!view.length && <tr><td colSpan={10} style={{ ...td, textAlign: "center", color: "var(--muted)", padding: 28 }}>{busy === "load" ? "Loading…" : "No listings match."}</td></tr>}
              </tbody>
            </table>
          </div>

          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginTop: 12, fontSize: 12.5, color: "var(--muted)" }}>
            <span>{rows.length.toLocaleString()} listings{!hasPrev ? " · day-over-day columns fill in after tomorrow's snapshot; ranking uses favorites per day for now" : ` · comparing ${detail?.days.d0} with ${detail?.days.d1}`}</span>
            <span style={{ display: "flex", gap: 6, alignItems: "center" }}>
              <button className="btn" disabled={page <= 1} onClick={() => setPage(page - 1)}>‹</button>
              {page} / {pages}
              <button className="btn" disabled={page >= pages} onClick={() => setPage(page + 1)}>›</button>
            </span>
          </div>
        </>
      )}
    </div>
  );
}
