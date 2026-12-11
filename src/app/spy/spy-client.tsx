"use client";
import { useCallback, useEffect, useMemo, useState } from "react";

/**
 * v742 · SPY — trang riêng chuyên theo dõi & phân tích shop đối thủ (Etsy).
 *   Màn 1 · BẢNG ĐỐI THỦ: mọi shop đang theo dõi trên 1 bảng — sale/ngày, sale 7 ngày, doanh thu ước tính,
 *           số listing mới ra → nhìn là biết shop nào đang lên, shop nào đang đẩy hàng mới.
 *   Màn 2 · PHÂN TÍCH 1 SHOP: sale từng ngày, rồi 4 góc nhìn — Best sellers · New listings · All · Tags.
 * Giao diện dùng đúng bộ class của FUSION (page-head / card / filters / field / pipe-card / btn),
 * không trang trí: mọi thứ trên màn hình đều là số để ra quyết định.
 * Nghiệp vụ: Etsy chỉ công bố tổng sale CẢ SHOP. Sale từng listing là ƯỚC TÍNH = tồn kho giảm giữa 2 lần chụp.
 */

type Shop = {
  id: string; name: string; url: string | null; icon_url: string | null;
  sold_count: number | null; favorers: number | null; active_count: number | null;
  review_avg: string | null; review_count: number | null; opened_at: string | null;
  last_snap_at: string | null; last_error: string | null;
  day?: string | null; prev_day?: string | null; week_day?: string | null;
  sold_today?: number | null; sold_prev?: number | null; sold_week?: number | null;
  listings?: number | null; new7?: number | null; new30?: number | null; avg_price?: string | null;
};
type Listing = {
  id: string; title: string; url: string; img: string | null; price: number | null; currency: string | null;
  tags: string[]; listedAt: string | null; favs: number; views: number; qty: number | null;
  dFav: number | null; dViews: number | null; sold1: number | null;
  wFav: number | null; wViews: number | null; sold7: number | null;
};
type Detail = { shop: Shop; series: { day: string; sold_count: number | null }[]; listings: Listing[]; days: { d0: string | null; d1: string | null; d7: string | null }; isAdmin: boolean };

const n = (v: number | null | undefined) => (v == null ? "—" : v.toLocaleString());
const usd = (v: number | null | undefined) => (v == null ? "—" : "$" + Math.round(v).toLocaleString());
const ageDays = (iso: string | null) => (iso ? Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 86400000)) : null);
const ymd = (iso: string | null) => (iso ? new Date(iso).toISOString().slice(0, 10) : "—");
const gap = (a: string, b: string) => Math.max(1, Math.round((new Date(a).getTime() - new Date(b).getTime()) / 86400000));
const PAGE = 50;

// Số đo tốc độ bán của 1 shop từ các mốc chụp: +ngày, 7 ngày, trung bình/ngày, doanh thu ước tính/ngày.
function pace(x: { sold_today?: number | null; sold_prev?: number | null; sold_week?: number | null; day?: string | null; prev_day?: string | null; week_day?: string | null; avg_price?: string | null }) {
  const dDay = x.sold_today != null && x.sold_prev != null ? x.sold_today - x.sold_prev : null;
  const d7 = x.sold_today != null && x.sold_week != null ? x.sold_today - x.sold_week : null;
  const span = x.day && x.week_day ? gap(x.day, x.week_day) : null;
  const perDay = d7 != null && span ? d7 / span : (dDay != null && x.day && x.prev_day ? dDay / gap(x.day, x.prev_day) : null);
  const rev = perDay != null && x.avg_price ? perDay * Number(x.avg_price) : null;
  return { dDay, d7, span, perDay, rev };
}

// Chênh lệch: xanh khi tăng, mờ khi 0, "—" khi chưa đủ 2 lần chụp.
function Delta({ v }: { v: number | null }) {
  if (v == null) return <span style={{ color: "var(--faint)" }}>—</span>;
  if (v === 0) return <span style={{ color: "var(--faint)" }}>0</span>;
  return <span style={{ color: v > 0 ? "var(--green)" : "var(--red)", fontWeight: 700 }}>{v > 0 ? "+" : ""}{v.toLocaleString()}</span>;
}

const th: React.CSSProperties = { padding: "8px 10px", fontSize: 11, fontWeight: 700, color: "var(--muted)", textTransform: "uppercase", letterSpacing: ".04em", textAlign: "right", whiteSpace: "nowrap", borderBottom: "1px solid var(--line)" };
const td: React.CSSProperties = { padding: "8px 10px", fontSize: 13, textAlign: "right", whiteSpace: "nowrap", borderBottom: "1px solid var(--line)", verticalAlign: "middle" };
const thL: React.CSSProperties = { ...th, textAlign: "left" };
const tdL: React.CSSProperties = { ...td, textAlign: "left" };

type Tab = "best" | "new" | "all" | "tags";

export default function SpyClient() {
  const [shops, setShops] = useState<Shop[]>([]);
  const [sel, setSel] = useState("");
  const [detail, setDetail] = useState<Detail | null>(null);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState("");       // "add" | "refresh" | "load" | ""
  const [err, setErr] = useState("");
  const [tab, setTab] = useState<Tab>("best");
  const [q, setQ] = useState("");
  const [sort, setSort] = useState("hot");
  const [within, setWithin] = useState("");
  const [page, setPage] = useState(1);

  const loadShops = useCallback(async () => {
    const j = await fetch("/api/research/shops").then((r) => r.json()).catch(() => null);
    if (j?.ok) setShops(j.shops); else if (j?.error) setErr(j.error);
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

  const open = (id: string) => { setTab("best"); setSort("hot"); setWithin(""); setQ(""); setSel(id); };
  const pickTab = (t: Tab) => {
    setTab(t); setPage(1);
    if (t === "best") { setSort("hot"); setWithin(""); }
    if (t === "new") { setSort("new"); setWithin("30"); }
  };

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
      await loadShops(); await loadDetail(sh.id);
    })();
  }, [detail, busy, autoDone, loadShops, loadDetail]);

  const add = async () => {
    if (!input.trim() || busy) return;
    setBusy("add"); setErr("");
    const j = await fetch("/api/research/shops", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ input }) }).then((r) => r.json()).catch(() => null);
    setBusy("");
    if (j?.ok) { setInput(""); if (j.snap && j.snap.ok === false) setErr(String(j.snap.error ?? "")); await loadShops(); open(j.id); if (j.id === sel) loadDetail(j.id); }
    else setErr(j?.error ?? "Failed");
  };
  const refresh = async () => {
    if (!sel || busy) return;
    setBusy("refresh"); setErr("");
    const j = await fetch(`/api/research/shops/${sel}`, { method: "POST" }).then((r) => r.json()).catch(() => null);
    setBusy("");
    if (j && j.ok === false) setErr(String(j.error ?? "Refresh failed"));
    await loadShops(); await loadDetail(sel);
  };
  const remove = async () => {
    if (!sel || !detail || !window.confirm(`Remove ${detail.shop.name} and its data?`)) return;
    await fetch(`/api/research/shops/${sel}`, { method: "DELETE" });
    setSel(""); setDetail(null); await loadShops();
  };

  // ---------- Màn 1: bảng đối thủ ----------
  const board = useMemo(() => shops.map((x) => ({ x, p: pace(x) }))
    .sort((a, b) => (b.p.perDay ?? -1) - (a.p.perDay ?? -1) || (b.x.sold_count ?? 0) - (a.x.sold_count ?? 0)), [shops]);

  // ---------- Màn 2: phân tích 1 shop ----------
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

  // Tag nào của shop đang ăn khách: gom favorite / đà tăng / bán ước tính theo từng tag.
  const tagRows = useMemo(() => {
    const m: Record<string, { t: string; c: number; favs: number; wFav: number; sold: number; price: number; pc: number }> = {};
    for (const l of detail?.listings ?? []) for (const t of l.tags) {
      const e = m[t] ?? (m[t] = { t, c: 0, favs: 0, wFav: 0, sold: 0, price: 0, pc: 0 });
      e.c++; e.favs += l.favs; e.wFav += l.wFav ?? l.dFav ?? 0; e.sold += l.sold7 ?? l.sold1 ?? 0;
      if (l.price != null) { e.price += l.price; e.pc++; }
    }
    return Object.keys(m).map((k) => m[k]).sort((a, b) => b.sold - a.sold || b.wFav - a.wFav || b.favs - a.favs);
  }, [detail]);

  const s = detail?.shop;
  const ser = detail?.series ?? [];
  // Sale từng ngày = hiệu 2 mốc chụp liên tiếp (series đang xếp mới → cũ).
  const daily = useMemo(() => {
    const out: { day: string; v: number }[] = [];
    for (let i = ser.length - 1; i >= 1; i--) {
      const a = ser[i - 1], b = ser[i];
      if (a.sold_count != null && b.sold_count != null) out.push({ day: a.day, v: Math.max(0, a.sold_count - b.sold_count) });
    }
    return out;
  }, [ser]);
  const week = useMemo(() => {
    if (ser.length < 2 || ser[0].sold_count == null) return null;
    let w = null as { day: string; sold_count: number | null } | null;
    for (let i = 1; i < ser.length; i++) if (gap(ser[0].day, ser[i].day) <= 7 && ser[i].sold_count != null) w = ser[i];
    return w ? { d7: ser[0].sold_count - (w.sold_count ?? 0), span: gap(ser[0].day, w.day) } : null;
  }, [ser]);
  const soldDelta = daily.length ? daily[daily.length - 1].v : null;
  const prices = (detail?.listings ?? []).filter((l) => l.price != null && l.price > 0).map((l) => l.price as number);
  const avgPrice = prices.length ? prices.reduce((a, b) => a + b, 0) / prices.length : null;
  const perDay = week ? week.d7 / week.span : null;
  const new7 = (detail?.listings ?? []).filter((l) => { const a = ageDays(l.listedAt); return a != null && a <= 7; }).length;
  const new30 = (detail?.listings ?? []).filter((l) => { const a = ageDays(l.listedAt); return a != null && a <= 30; }).length;
  const maxDaily = Math.max(1, ...daily.map((d) => d.v));
  const pages = Math.max(1, Math.ceil(rows.length / PAGE));
  const view = rows.slice((page - 1) * PAGE, page * PAGE);

  return (
    <div>
      <div className="page-head">
        <div className="page-actions">
          {sel && <button className="btn" onClick={() => { setSel(""); setDetail(null); }}>‹ All shops</button>}
          {sel && <button className="btn" onClick={refresh} disabled={!!busy}>{busy === "refresh" ? "Updating…" : "Update now"}</button>}
          {sel && detail?.isAdmin && <button className="btn" onClick={remove} disabled={!!busy}>Remove shop</button>}
        </div>
      </div>

      <div className="card" style={{ padding: "16px 18px", marginBottom: 14 }}>
        <div className="filters">
          <div className="field" style={{ gridColumn: "span 3" }}>
            <label>Track a competitor shop (Etsy)</label>
            <input placeholder="Shop link, listing link or shop name" value={input}
              onChange={(e) => setInput(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") add(); }} />
          </div>
          <div className="field" style={{ alignSelf: "end" }}>
            <button className="btn btn-primary" onClick={add} disabled={!!busy || !input.trim()}>{busy === "add" ? "Fetching…" : "Track shop"}</button>
          </div>
        </div>
        {err && <div style={{ color: "var(--red)", fontSize: 12.5, marginTop: 10 }}>{err}</div>}
      </div>

      {/* ===== Màn 1 · BẢNG ĐỐI THỦ ===== */}
      {!sel && (
        shops.length === 0
          ? <div className="panel empty">No competitor tracked yet. Add a shop above — its listings are fetched now and re-checked every day.</div>
          : (
            <div className="card" style={{ padding: 0, overflowX: "auto" }}>
              <table style={{ width: "100%", borderCollapse: "collapse" }}>
                <thead>
                  <tr>
                    <th style={{ ...thL, width: 40 }}>#</th>
                    <th style={thL}>Shop</th>
                    <th style={th}>Total sales</th>
                    <th style={th} title="Since the previous snapshot">Sales +day</th>
                    <th style={th} title="Since the oldest snapshot within 7 days">Sales 7d</th>
                    <th style={th}>Avg / day</th>
                    <th style={th} title="Avg sales per day × average listing price — a rough estimate">Est. rev / day</th>
                    <th style={th}>Listings</th>
                    <th style={th}>New 7d</th>
                    <th style={th}>New 30d</th>
                    <th style={th}>Updated</th>
                  </tr>
                </thead>
                <tbody>
                  {board.map(({ x, p }, i) => (
                    <tr key={x.id} onClick={() => open(x.id)} style={{ cursor: "pointer" }}>
                      <td style={{ ...tdL, color: "var(--muted)" }}>{i + 1}</td>
                      <td style={tdL}>
                        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                          {x.icon_url
                            // eslint-disable-next-line @next/next/no-img-element
                            ? <img src={x.icon_url} alt="" style={{ width: 32, height: 32, borderRadius: 8, objectFit: "cover", border: "1px solid var(--line)" }} />
                            : <span style={{ width: 32, height: 32, borderRadius: 8, background: "var(--line)" }} />}
                          <div>
                            <div style={{ fontWeight: 700 }}>{x.name}</div>
                            <div style={{ fontSize: 11.5, color: "var(--muted)" }}>{x.opened_at ? `since ${new Date(x.opened_at).getFullYear()}` : ""}{x.review_avg ? ` · ${Number(x.review_avg).toFixed(1)} rating` : ""}{x.last_error ? ` · ${x.last_error}` : ""}</div>
                          </div>
                        </div>
                      </td>
                      <td style={{ ...td, fontWeight: 700 }}>{n(x.sold_count)}</td>
                      <td style={td}><Delta v={p.dDay} /></td>
                      <td style={td}><Delta v={p.d7} /></td>
                      <td style={td}>{p.perDay != null ? p.perDay.toFixed(1) : "—"}</td>
                      <td style={td}>{p.rev != null ? "~" + usd(p.rev) : "—"}</td>
                      <td style={td}>{n(x.listings)}</td>
                      <td style={td}><Delta v={x.new7 ?? null} /></td>
                      <td style={td}><Delta v={x.new30 ?? null} /></td>
                      <td style={{ ...td, color: "var(--muted)", fontSize: 12 }}>{x.last_snap_at ? new Date(x.last_snap_at).toLocaleDateString() : "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
      )}

      {/* ===== Màn 2 · PHÂN TÍCH 1 SHOP ===== */}
      {sel && s && (
        <>
          <div className="dash-row">
            <div className="pipe-card" style={{ borderTopColor: "#1F5FAF" }}>
              <div className="pipe-l">{s.name} · total sales</div>
              <div className="pipe-v">{n(s.sold_count)} {soldDelta != null && <span className="pipe-delta" style={{ color: soldDelta > 0 ? "var(--green)" : "var(--faint)" }}>{soldDelta > 0 ? "+" : ""}{soldDelta.toLocaleString()}</span>}</div>
              <div className="pipe-sub">{soldDelta != null ? `sold between ${ser[1].day} and ${ser[0].day}` : "daily sales appear after the 2nd snapshot"}</div>
            </div>
            <div className="pipe-card" style={{ borderTopColor: "#2E9E6B" }}>
              <div className="pipe-l">Last 7 days</div>
              <div className="pipe-v">{week ? n(week.d7) : "—"} <span className="pipe-q">{perDay != null ? `(avg ${perDay.toFixed(1)} / day)` : ""}</span></div>
              <div className="pipe-sub">{perDay != null && avgPrice != null ? `est. revenue ~${usd(perDay * avgPrice)} / day at avg price $${avgPrice.toFixed(2)}` : "needs a few days of snapshots"}</div>
            </div>
            <div className="pipe-card" style={{ borderTopColor: "#B7791F" }}>
              <div className="pipe-l">Listings</div>
              <div className="pipe-v">{n(detail?.listings.length ?? s.active_count)} <span className="pipe-q">(+{new7} in 7d · +{new30} in 30d)</span></div>
              <div className="pipe-sub">{n(s.favorers)} shop favorites{s.review_avg ? ` · ${Number(s.review_avg).toFixed(2)} rating (${n(s.review_count)})` : ""}{s.last_error ? ` · ${s.last_error}` : ""}</div>
            </div>
          </div>

          {daily.length > 0 && (
            <div className="card" style={{ padding: "16px 18px", marginBottom: 14 }}>
              <div style={{ fontWeight: 700, fontSize: 13.5, marginBottom: 10 }}>Shop sales per day</div>
              <div style={{ display: "flex", alignItems: "flex-end", gap: 8, height: 110 }}>
                {daily.map((d) => (
                  <div key={d.day} style={{ flex: "1 1 0", maxWidth: 56, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "flex-end", height: "100%" }}>
                    <div style={{ fontSize: 11, fontWeight: 700, marginBottom: 3 }}>{d.v}</div>
                    <div style={{ width: "100%", height: Math.max(3, (d.v / maxDaily) * 70), background: "#1F5FAF", borderRadius: 5 }} />
                    <div style={{ fontSize: 10.5, color: "var(--muted)", marginTop: 4 }}>{d.day.slice(5)}</div>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="card" style={{ padding: "16px 18px", marginBottom: 14 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap", marginBottom: tab === "tags" ? 0 : 12 }}>
              <div style={{ display: "flex", border: "1px solid var(--line)", borderRadius: 10, overflow: "hidden" }}>
                {([["best", "Best sellers"], ["new", "New listings"], ["all", "All listings"], ["tags", "Tags"]] as [Tab, string][]).map(([k, label]) => (
                  <button key={k} onClick={() => pickTab(k)} style={{
                    padding: "6px 14px", fontSize: 12.5, border: "none", cursor: "pointer",
                    background: tab === k ? "var(--blue-soft)" : "#fff", color: tab === k ? "var(--blue)" : "var(--muted)", fontWeight: 600,
                  }}>{label}</button>
                ))}
              </div>
              <span style={{ fontSize: 12, color: "var(--muted)" }}>
                {tab === "tags" ? `${tagRows.length} tags` : `${rows.length.toLocaleString()} listings`}
                {tab !== "tags" && (!hasPrev ? " · day-over-day fills in after the next snapshot; ranked by favorites per day for now" : ` · ${detail?.days.d0} vs ${detail?.days.d1}`)}
              </span>
            </div>
            {tab !== "tags" && (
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
                    <option value="7">7 days</option>
                    <option value="30">30 days</option>
                    <option value="90">90 days</option>
                    <option value="365">1 year</option>
                  </select>
                </div>
              </div>
            )}
          </div>

          {tab === "tags" ? (
            <div className="card" style={{ padding: 0, overflowX: "auto" }}>
              <table style={{ width: "100%", borderCollapse: "collapse" }}>
                <thead>
                  <tr>
                    <th style={thL}>Tag</th>
                    <th style={th}>Listings</th>
                    <th style={th}>Favorites</th>
                    <th style={th}>Fav gained</th>
                    <th style={th} title="Stock drop across listings carrying this tag — an estimate">Est. sold</th>
                    <th style={th}>Avg price</th>
                  </tr>
                </thead>
                <tbody>
                  {tagRows.slice(0, 80).map((t) => (
                    <tr key={t.t} onClick={() => { setQ(t.t); setTab("all"); setSort("hot"); setWithin(""); setPage(1); }} style={{ cursor: "pointer" }}>
                      <td style={{ ...tdL, fontWeight: 600 }}>{t.t}</td>
                      <td style={td}>{t.c}</td>
                      <td style={td}>{t.favs.toLocaleString()}</td>
                      <td style={td}><Delta v={hasPrev ? t.wFav : null} /></td>
                      <td style={td}><Delta v={hasPrev ? t.sold : null} /></td>
                      <td style={td}>{t.pc ? "$" + (t.price / t.pc).toFixed(2) : "—"}</td>
                    </tr>
                  ))}
                  {!tagRows.length && <tr><td colSpan={6} style={{ ...td, textAlign: "center", color: "var(--muted)", padding: 28 }}>No tags.</td></tr>}
                </tbody>
              </table>
            </div>
          ) : (
            <>
              <div className="card" style={{ padding: 0, overflowX: "auto" }}>
                <table style={{ width: "100%", borderCollapse: "collapse" }}>
                  <thead>
                    <tr>
                      <th style={{ ...thL, width: 44 }}>#</th>
                      <th style={thL}>Listing</th>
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
                          <td style={{ ...tdL, color: "var(--muted)" }}>{(page - 1) * PAGE + i + 1}</td>
                          <td style={{ ...tdL, whiteSpace: "normal", minWidth: 320 }}>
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
              <div style={{ display: "flex", justifyContent: "flex-end", alignItems: "center", gap: 6, marginTop: 12, fontSize: 12.5, color: "var(--muted)" }}>
                <button className="btn" disabled={page <= 1} onClick={() => setPage(page - 1)}>‹</button>
                {page} / {pages}
                <button className="btn" disabled={page >= pages} onClick={() => setPage(page + 1)}>›</button>
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}
