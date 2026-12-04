"use client";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import DateRangePicker, { RangeValue } from "@/components/date-range";
import { useLang } from "@/components/lang-provider";
import TeamReport from "@/components/team-report";
import SellerReport from "@/components/seller-report";
import DesignerReport from "@/components/designer-report";

const money = (n: number) => "$" + (Math.round(n * 100) / 100).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });

type Pipe = { c: number; q: number };
// v687 · "By channel" — mỗi sàn: Orders · Revenue · New listings · Fulfilled · Shops trong range.
type Chan = { platform: string; orders: number; revenue: number; fulfilled: number; newListings: number | null; shops: number; shopsLive?: number };
const CH_NAME: Record<string, string> = { tiktok: "TikTok Shop", etsy: "Etsy", shopify: "Shopify", woocommerce: "WooCommerce", shopbase: "ShopBase", amazon: "Amazon" };
const CH_COLOR: Record<string, string> = { tiktok: "#14213D", etsy: "#C77B3B", shopify: "#2FA36B", woocommerce: "#7C3AED", shopbase: "#3E7BD6", amazon: "#E0913C" };
type Kpi = { orders: number; revenue: number; prevOrders: number | null; prevRevenue: number | null; items: number; prevLabel: string; pendingNew: number; issues: number; designs: number; profit: number; profitRevenue: number; profitFee: number; profitFeeEst?: number; profitCost: number;
  pipeline: { order: { c: number; q: number; prev: number | null }; in_production: Pipe; in_transit: Pipe; delivered: Pipe } };

// v696 · Daily Brief — bản tin sự kiện + trending POD cho MỌI role (seller là chính).
type BriefEvent = { name: string; date: string; daysLeft: number; tier: string; phase: "radar" | "design" | "ads" | "lastcall"; angle: string };
type BriefTrend = { title: string; what: string; source?: string; volume?: string; img?: string | null; products: string[]; ideas: string[]; keywords: string[] };
type Brief = { date: string; trends: BriefTrend[]; eventIdeas: { event: string; ideas: string[] }[] } | null;
// v716 · user chốt: 2 khối Google Trends + Daily Brief dùng TIẾNG VIỆT (đội toàn người Việt).
const PHASE_UI: Record<BriefEvent["phase"], { label: string; color: string }> = {
  radar: { label: "Theo dõi", color: "#8A91A0" },
  design: { label: "Lên design + list ngay", color: "#3E7BD6" },
  ads: { label: "Dồn ads ngay", color: "#E0913C" },
  lastcall: { label: "Sát hạn ship", color: "#DB6B5E" },
};
// v716 · icon chủ đề cho event card (fill SVG, chọn theo tên sự kiện)
const EV_ICONS: [RegExp, string][] = [
  [/christmas/i, "M12 3 7 10h3l-4 6h5v3h2v-3h5l-4-6h3L12 3Z"],
  [/valentine|mother|father|love|women|nurse/i, "M12 21C7 16.5 3 13.3 3 9.5 3 7 5 5 7.5 5c1.7 0 3.4 1 4.5 2.6C13.1 6 14.8 5 16.5 5 19 5 21 7 21 9.5c0 3.8-4 7-9 11.5Z"],
  [/graduation|school|teacher/i, "M12 4 2 9l10 5 8-4v5h2V9L12 4ZM6 13.5V16c0 1.7 2.7 3 6 3s6-1.3 6-3v-2.5l-6 3-6-3Z"],
  [/new year/i, "M12 2l2.4 4.9L20 8l-4 3.9.9 5.6L12 14.9 7.1 17.5 8 11.9 4 8l5.6-1.1L12 2Z"],
  [/july|veteran|memorial|patriot/i, "M6 3h2v18H6V3Zm3 1h9l-2.5 3.5L18 11H9V4Z"],
  [/dog|cat|pet/i, "M12 12.5c2.8 0 5 1.9 5 4.2 0 1.8-1.4 3.3-3.2 3.3h-3.6C8.4 20 7 18.5 7 16.7c0-2.3 2.2-4.2 5-4.2ZM7.2 11a1.9 1.9 0 1 1 0-3.8 1.9 1.9 0 0 1 0 3.8Zm9.6 0a1.9 1.9 0 1 1 0-3.8 1.9 1.9 0 0 1 0 3.8ZM9.7 7.6a1.9 1.9 0 1 1 0-3.8 1.9 1.9 0 0 1 0 3.8Zm4.6 0a1.9 1.9 0 1 1 0-3.8 1.9 1.9 0 0 1 0 3.8Z"],
  [/halloween/i, "M16.5 3a8.5 8.5 0 1 0 4.4 10.5A7 7 0 0 1 16.5 3Z"],
  [/thanksgiving|easter|spring/i, "M12 3C8 7 5 9.5 5 13.5A7 7 0 0 0 19 13.5C19 9.5 16 7 12 3Z"],
];
const evIcon = (name: string) => (EV_ICONS.find(([r]) => r.test(name))?.[1]) ?? "M7 2h2v3H7V2Zm8 0h2v3h-2V2ZM4 6h16v3H4V6Zm0 10h16v4H4v-4Zm0-6h16v5H4v-5Z";

// v698 · Team Leaderboard — xếp hạng toàn công ty 3 bộ phận, ai cũng thấy mình đứng đâu.
// v699 · bỏ emoji (user chốt: icon đơn giản, chuyên nghiệp) — top 3 là huy hiệu tròn vàng/bạc/đồng,
//        có avatar user (users.avatar_key, thiếu thì vòng tròn 2 chữ cái tên).
type LbRow = { id: string; name: string; avatar: string | null; orders: number; items: number; designs: number; videos: number; sales: number; revenue: number };
type Lb = { showMoney: boolean; showStats?: boolean; me: string; sellers: LbRow[]; designers: LbRow[]; creators: LbRow[] };
const RANK_BG = ["#D4A039", "#9AA3AF", "#BC7E50"]; // vàng · bạc · đồng
const AV_BG = ["#3E7BD6", "#2FA36B", "#E0913C", "#7C3AED", "#DB6B5E", "#4F9E93"];
const initialsOf = (name: string) => {
  const w = name.trim().split(/\s+/).filter(Boolean);
  // Tên VN: chữ cái của 2 từ CUỐI (Hồ Phước Triều → PT) — thiếu thì fallback "?"
  return (w.length >= 2 ? w[w.length - 2][0] + w[w.length - 1][0] : w[0]?.slice(0, 2) ?? "?").toUpperCase();
};
const avColor = (name: string) => { let h = 0; for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) | 0; return AV_BG[Math.abs(h) % AV_BG.length]; };
const IconTrophy = () => (
  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ verticalAlign: "-2px", marginRight: 6 }}>
    <path d="M8 21h8M12 17v4M7 4h10v4a5 5 0 0 1-10 0V4Z" /><path d="M7 6H4a2 2 0 0 0 2 4h1M17 6h3a2 2 0 0 1-2 4h-1" />
  </svg>
);
// v711 · icon mũi tên trend (header Google Trends)
const IconTrendUp = () => (
  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><polyline points="3 17 9 11 13 15 21 7" /><polyline points="15 7 21 7 21 13" /></svg>
);
// v701b · HUÂN CHƯƠNG cho top 1-2-3 (user chốt thay vòng tròn số): ruy băng xanh FUSION + đĩa vàng/bạc/đồng.
const IconMedal = ({ n, disc }: { n: number; disc: string }) => (
  <svg width="22" height="27" viewBox="0 0 22 27" style={{ flexShrink: 0 }}>
    <path d="M6.5 14 4 25l7-3.2 7 3.2-2.5-11" fill="#2F6BD8" />
    <path d="M8.6 14.8 7 21.8l4-1.8 4 1.8-1.6-7" fill="#5A95EE" />
    <circle cx="11" cy="9" r="8.2" fill={disc} />
    <circle cx="11" cy="9" r="8.2" fill="none" stroke="rgba(255,255,255,.55)" strokeWidth="1.4" />
    <circle cx="11" cy="9" r="5.6" fill="none" stroke="rgba(0,0,0,.18)" strokeWidth="1" />
    <text x="11" y="12.4" textAnchor="middle" fontSize="9.5" fontWeight="800" fill="#fff">{n}</text>
  </svg>
);

export default function DashboardClient({ canDesigns, canOrders, canVideos, isAdmin }: { canDesigns: boolean; canOrders: boolean; canVideos?: boolean; isAdmin: boolean }) {
  const { t: tr } = useLang();
  const [dr, setDr] = useState<RangeValue>({ range: "30d" });
  const range = dr.range;
  const [kpi, setKpi] = useState<Kpi | null>(null);

  const ready = range !== "custom" || (dr.from && dr.to);
  const f = range === "custom" ? dr.from : undefined;
  const t = range === "custom" ? dr.to : undefined;

  // Seller (non-admin có quyền orders) xem KPI của RIÊNG mình ("Your Report").
  const showSelf = !isAdmin && canOrders;
  useEffect(() => {
    if (!ready || (!isAdmin && !showSelf)) return;
    const p = new URLSearchParams({ range });
    if (!isAdmin) p.set("scope", "self");
    if (f) p.set("from", f); if (t) p.set("to", t);
    fetch(`/api/dashboard?${p}`).then((r) => r.json()).then((j) => { if (j.ok) setKpi(j); });
  }, [range, f, t, ready, isAdmin, showSelf]);

  // v687 · By channel — cùng range với KPI đầu trang. v690 · CHỈ ADMIN (user chốt), role khác ẩn hẳn.
  const [chans, setChans] = useState<Chan[] | null>(null);
  useEffect(() => {
    if (!ready || !isAdmin) return;
    const p = new URLSearchParams({ range });
    if (f) p.set("from", f); if (t) p.set("to", t);
    fetch(`/api/dashboard/channels?${p}`).then((r) => r.json()).then((j) => { if (j.ok) setChans(j.channels); }).catch(() => { /* khối phụ — lỗi thì ẩn */ });
  }, [range, f, t, ready, isAdmin]);

  // v696 · Daily Brief — fetch 1 lần, không ăn theo range. Mọi role xem được.
  const [brief, setBrief] = useState<{ events: BriefEvent[]; brief: Brief } | null>(null);
  const [briefBusy, setBriefBusy] = useState(false);
  const [xp, setXp] = useState<Record<string, boolean>>({}); // v716 · card nào đang xoè chi tiết
  useEffect(() => {
    fetch("/api/dashboard/brief").then((r) => r.json()).then((j) => { if (j.ok) setBrief({ events: j.events ?? [], brief: j.brief ?? null }); }).catch(() => { /* khối phụ */ });
  }, []);
  // v698 · Leaderboard — ăn theo range picker của Dashboard, mọi role đều xem được.
  const [lb, setLb] = useState<Lb | null>(null);
  useEffect(() => {
    if (!ready) return;
    const p = new URLSearchParams({ range });
    if (f) p.set("from", f); if (t) p.set("to", t);
    fetch(`/api/dashboard/leaderboard?${p}`).then((r) => r.json()).then((j) => { if (j.ok) setLb(j); }).catch(() => { /* khối phụ */ });
  }, [range, f, t, ready]);

  // v705 · Google Trends "Trending now" NGUYÊN BẢN — bộ chọn khung giờ RIÊNG (4h/24h/48h/7d, mặc định 24h),
  // seller tự lướt tự chọn trend để bán. Độc lập hoàn toàn với DateRangePicker của Dashboard.
  const [gtHours, setGtHours] = useState<number>(24);
  const [gt, setGt] = useState<{ items: { q: string; traffic: string; news: string[]; img?: string | null; source?: string }[]; fallback?: boolean } | null>(null);
  const [gtBusy, setGtBusy] = useState(false);
  const [gtAt, setGtAt] = useState(""); // giờ cập nhật gần nhất — hiện cạnh tiêu đề
  const loadGt = useCallback((silent = false) => {
    if (!silent) setGtBusy(true);
    fetch(`/api/dashboard/trending?hours=${gtHours}`).then((r) => r.json())
      .then((j) => { if (j.ok) { setGt({ items: j.items ?? [], fallback: j.fallback }); setGtAt(new Date().toTimeString().slice(0, 5)); } })
      .catch(() => { /* khối phụ */ })
      .finally(() => { if (!silent) setGtBusy(false); });
  }, [gtHours]);
  useEffect(() => { loadGt(); }, [loadGt]);
  // v709 · TỰ UPDATE: 10 phút/lần khi đang mở trang (refresh ngầm, không nháy loading) + kéo lại
  // ngay khi quay về tab — treo dashboard cả ngày list vẫn tươi theo Google.
  useEffect(() => {
    const iv = setInterval(() => loadGt(true), 10 * 60 * 1000);
    const onVis = () => { if (document.visibilityState === "visible") loadGt(true); };
    document.addEventListener("visibilitychange", onVis);
    return () => { clearInterval(iv); document.removeEventListener("visibilitychange", onVis); };
  }, [loadGt]);

  const regenBrief = async () => {
    setBriefBusy(true);
    try {
      const j = await fetch("/api/dashboard/brief", { method: "POST" }).then((r) => r.json());
      if (j.ok) setBrief({ events: j.events ?? [], brief: j.brief ?? null });
      else alert(j.error ?? "regenerate failed");
    } finally { setBriefBusy(false); }
  };

  const delta = (cur: number, prev: number | null, label = tr("db.prevPeriod")) => {
    if (prev === null) return <div className="d" style={{ color: "var(--faint)" }}>{tr("db.noPrevData").replace("{label}", String(label))}</div>;
    if (prev === 0) return <div className="d" style={{ color: "var(--faint)" }}>{tr("db.newVs").replace("{label}", String(label))}</div>;
    const d = ((cur - prev) / prev) * 100;
    return (
      <div className="d" style={{ color: d >= 0 ? "var(--green)" : "var(--red)" }}>
        {d >= 0 ? "▲" : "▼"} {Math.abs(d).toFixed(1)}% vs {label}
      </div>
    );
  };

  return (
    <>
      {/* v711 · keyframes cho chấm LIVE + glow card sự kiện sát deadline (gây chú ý cho seller) */}
      <style>{`@keyframes fzPulse{0%,100%{opacity:1;transform:scale(1)}50%{opacity:.3;transform:scale(.7)}}@keyframes fzGlow{0%,100%{box-shadow:0 0 0 0 rgba(219,107,94,0)}50%{box-shadow:0 0 0 5px rgba(219,107,94,.28)}}`}</style>

      {/* Bộ chọn thời gian — 1 dòng mảnh, không chiếm card */}
      <div style={{ display: "flex", justifyContent: "flex-end", marginBottom: 12 }}>
        <DateRangePicker value={dr} onChange={setDr} align="right" />
      </div>


      {/* v698 · TEAM LEADERBOARD — 3 bảng đua: Seller / Designer / Creator. Toàn công ty, mọi role
          thấy thứ hạng + số lượng; cột $ chỉ admin. Dòng của CHÍNH MÌNH tô sáng + chip YOU. */}
      {lb && (lb.sellers.length + lb.designers.length + lb.creators.length > 0) && (
        <div style={{ padding: 18, marginBottom: 14, borderRadius: 18, background: "linear-gradient(135deg,#0E2248 0%,#17315E 55%,#1B3F74 100%)", border: "1px solid #2A4A85", boxShadow: "0 6px 24px rgba(14,34,72,.28)" }}>
          {/* v700 · style "game leaderboard" theo mẫu user gửi, tông xanh navy FUSION */}
          <div style={{ textAlign: "center", marginBottom: 14 }}>
            <span style={{ display: "inline-flex", alignItems: "center", background: "linear-gradient(135deg,#2F6BD8,#5A95EE)", color: "#fff", fontWeight: 800, fontSize: 14, letterSpacing: 2.5, textTransform: "uppercase", borderRadius: 999, padding: "7px 28px", boxShadow: "0 3px 12px rgba(47,107,216,.5)" }}><IconTrophy />Leaderboard</span>
            <div style={{ color: "#9CC2FF", fontSize: 11.5, marginTop: 7 }}>Where do you rank this period?</div>
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(290px, 1fr))", gap: 10 }}>
            {([
              { title: "Sellers", color: "#3FBF86", rows: lb.sellers, prim: (x: LbRow) => x.orders, primLabel: (x: LbRow) => `${x.orders.toLocaleString()} orders`, sub: (x: LbRow) => `${x.items.toLocaleString()} items` },
              { title: "Designers", color: "#A78BFA", rows: lb.designers, prim: (x: LbRow) => x.designs, primLabel: (x: LbRow) => `${x.designs.toLocaleString()} designs`, sub: (x: LbRow) => `${x.sales.toLocaleString()} sales` },
              { title: "Creators", color: "#F0A75A", rows: lb.creators, prim: (x: LbRow) => x.designs + x.videos, primLabel: (x: LbRow) => `${(x.designs + x.videos).toLocaleString()} works`, sub: (x: LbRow) => `${x.videos.toLocaleString()} vids · ${x.sales.toLocaleString()} sales` },
            ] as const).map((board) => {
              if (!board.rows.length) return null;
              const max = Math.max(...board.rows.map(board.prim), 1);
              const myIdx = board.rows.findIndex((x) => x.id === lb.me);
              // v701 · user chốt GỌN: chỉ TOP 3 + dòng YOU kèm hạng thật (ngoài top 3 → hiện dưới dấu ⋯)
              const shown: { row: LbRow; rank: number }[] = board.rows.slice(0, 3).map((row, i) => ({ row, rank: i }));
              const myBeyond = myIdx >= 3 ? { row: board.rows[myIdx], rank: myIdx } : null;
              return (
                <div key={board.title} style={{ border: "1px solid rgba(255,255,255,.10)", borderRadius: 14, padding: "12px 12px", background: "rgba(255,255,255,.05)", borderTop: `3px solid ${board.color}` }}>
                  <div style={{ fontWeight: 800, fontSize: 13, marginBottom: 8, color: board.color, letterSpacing: 0.5 }}>{board.title}</div>
                  {[...shown, ...(myBeyond ? [myBeyond] : [])].map(({ row, rank }) => {
                    const isMe = row.id === lb.me;
                    return (
                      <div key={row.id} style={{ padding: "6px 8px", borderRadius: 12, marginBottom: 4, background: isMe ? "rgba(90,160,255,.22)" : "rgba(255,255,255,.06)", border: isMe ? "1px solid #5AA0FF" : "1px solid rgba(255,255,255,.07)" }}>
                        {myBeyond && rank === myBeyond.rank && <div style={{ textAlign: "center", color: "rgba(255,255,255,.45)", fontSize: 10, lineHeight: "8px" }}>⋯</div>}
                        <div style={{ display: "flex", alignItems: "center", gap: 7 }}>
                          {rank < 3
                            ? <IconMedal n={rank + 1} disc={RANK_BG[rank]} />
                            : <span style={{ width: 21, height: 21, borderRadius: 999, flexShrink: 0, display: "inline-flex", alignItems: "center", justifyContent: "center", fontSize: 10, fontWeight: 800, color: "#9CC2FF", border: "1px solid rgba(255,255,255,.25)" }}>{rank + 1}</span>}
                          {row.avatar
                            // eslint-disable-next-line @next/next/no-img-element
                            ? <img src={row.avatar} alt="" style={{ width: 22, height: 22, borderRadius: 999, objectFit: "cover", flexShrink: 0, border: "1.5px solid rgba(255,255,255,.8)" }} />
                            : <span style={{ width: 22, height: 22, borderRadius: 999, flexShrink: 0, display: "inline-flex", alignItems: "center", justifyContent: "center", fontSize: 9, fontWeight: 800, color: "#fff", background: avColor(row.name || "?"), boxShadow: "0 0 0 1.5px rgba(255,255,255,.55)" }}>{initialsOf(row.name || "?")}</span>}
                          <span style={{ fontWeight: isMe ? 800 : 600, fontSize: 12.5, color: "#fff", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", flex: 1 }}>
                            {row.name || "(No name)"}{isMe && <span style={{ marginLeft: 6, fontSize: 9.5, fontWeight: 800, color: "#fff", background: "#3E7BD6", borderRadius: 999, padding: "1px 6px", verticalAlign: "middle" }}>YOU</span>}
                          </span>
                          {/* v699 · nhân viên chỉ thấy THỨ HẠNG — số liệu (kể cả thanh so sánh) chỉ admin */}
                          {lb.showStats && <span style={{ fontWeight: 800, fontSize: 12.5, color: "#8FD0FF", whiteSpace: "nowrap" }}>{board.primLabel(row)}</span>}
                        </div>
                        {lb.showStats && (
                        <div style={{ display: "flex", alignItems: "center", gap: 7, marginTop: 3 }}>
                          <span style={{ width: 24, flexShrink: 0 }} />
                          <div style={{ flex: 1, height: 5, borderRadius: 999, background: "rgba(255,255,255,.14)", overflow: "hidden" }}>
                            <div style={{ width: `${Math.max(2, Math.round((board.prim(row) / max) * 100))}%`, height: "100%", borderRadius: 999, background: board.color, opacity: isMe ? 1 : 0.8 }} />
                          </div>
                          <span style={{ fontSize: 10.5, color: "rgba(255,255,255,.55)", whiteSpace: "nowrap" }}>{board.sub(row)}{lb.showMoney ? ` · ${money(row.revenue)}` : ""}</span>
                        </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              );
            })}
          </div>
        </div>
      )}

          {/* v707 · GOOGLE TRENDS — panel RIÊNG nằm TRÊN Daily Brief (user chốt 01/12); "Trending now" NGUYÊN BẢN — seller tự chọn lọc; selector giờ riêng */}
          {gt && gt.items.length > 0 && (
            // v710 · nền tông xanh FUSION (bản sáng của navy Leaderboard) — user chốt "đồng điệu cả website"
            <div style={{ padding: 16, marginBottom: 14, borderRadius: 18, background: "linear-gradient(135deg,#EEF5FF 0%,#E2EDFD 100%)", border: "1px solid #CFE0F7", boxShadow: "0 2px 10px rgba(62,123,214,.07)" }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 8, marginBottom: 8 }}>
                <div style={{ fontWeight: 800, fontSize: 14, display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                  <span style={{ display: "inline-flex", width: 22, height: 22, borderRadius: 7, background: "#3E7BD6", color: "#fff", alignItems: "center", justifyContent: "center", flexShrink: 0 }}><IconTrendUp /></span>
                  Google Trends
                  {/* v711 · badge LIVE chấm nhấp nháy — tín hiệu realtime hút mắt seller */}
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 5, fontSize: 10, fontWeight: 800, color: "#1E9E5A", background: "rgba(47,163,107,.13)", border: "1px solid rgba(47,163,107,.4)", borderRadius: 999, padding: "2px 9px" }}>
                    <span style={{ width: 7, height: 7, borderRadius: 999, background: "#2FA36B", animation: "fzPulse 1.6s ease-in-out infinite" }} />LIVE
                  </span>
                  <span style={{ color: "var(--muted)", fontWeight: 500, fontSize: 11.5 }}>Thịnh hành · US{gtAt ? ` · cập nhật ${gtAt}` : ""}{gt.fallback ? " · (khung giờ này đang lỗi — hiển thị ~24h)" : ""}</span>
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
                  {([[4, "4h"], [24, "24h"], [48, "48h"], [168, "7d"]] as [number, string][]).map(([h, l]) => (
                    <button key={h} onClick={() => setGtHours(h)} disabled={gtBusy}
                      style={{ fontSize: 11, fontWeight: 700, padding: "3px 10px", borderRadius: 999, cursor: "pointer", border: "1px solid " + (gtHours === h ? "#3E7BD6" : "var(--line)"), background: gtHours === h ? "#3E7BD6" : "#fff", color: gtHours === h ? "#fff" : "var(--muted)" }}>{l}</button>
                  ))}
                  <a href="https://trends.google.com/trending?geo=US" target="_blank" rel="noreferrer" style={{ fontSize: 11, color: "#3E7BD6", marginLeft: 6, textDecoration: "none", fontWeight: 600 }}>Mở Trends ↗</a>
                </div>
              </div>
              {/* v706 · card như app Thịnh hành: query + volume, TIÊU ĐỀ TIN đầy đủ (2 dòng) + nguồn + ẢNH */}
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(310px, 1fr))", gap: 8, opacity: gtBusy ? 0.5 : 1 }}>
                {gt.items.map((x, i) => (
                  <a key={i} href={`https://trends.google.com/trends/explore?q=${encodeURIComponent(x.q)}&geo=US`} target="_blank" rel="noreferrer"
                    style={{ display: "flex", alignItems: "center", gap: 10, padding: "8px 10px", borderRadius: 10, border: i === 0 ? "1.5px solid #3E7BD6" : "1px solid var(--line)", textDecoration: "none", color: "inherit", background: i === 0 ? "#F2F8FF" : "#fff" }}>
                    <span style={{ fontSize: 11, fontWeight: 700, color: "var(--faint)", width: 18, flexShrink: 0, textAlign: "right" }}>{i + 1}</span>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontSize: 13, fontWeight: 800, textTransform: "capitalize", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        {x.q}{x.traffic && <span style={{ fontSize: 10.5, fontWeight: 700, color: "#2FA36B", marginLeft: 7 }}>{x.traffic} lượt tìm</span>}
                      </div>
                      {x.news[0] && (
                        <div style={{ fontSize: 11.5, color: "var(--muted)", lineHeight: 1.4, marginTop: 2, display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical" as const, overflow: "hidden" }}>{x.news[0]}</div>
                      )}
                      {x.source && <div style={{ fontSize: 10.5, color: "var(--faint)", marginTop: 2 }}>{x.source}</div>}
                    </div>
                    {x.img
                      // eslint-disable-next-line @next/next/no-img-element
                      ? <img src={x.img} alt="" style={{ width: 56, height: 56, borderRadius: 10, objectFit: "cover", flexShrink: 0 }} />
                      : <span style={{ width: 56, height: 56, borderRadius: 10, flexShrink: 0, display: "inline-flex", alignItems: "center", justifyContent: "center", background: "linear-gradient(135deg,#2F6BD8,#5A95EE)", color: "#fff" }}><IconTrendUp /></span>}
                  </a>
                ))}
              </div>
            </div>
          )}

      {/* v696 · DAILY BRIEF — sự kiện quà tặng sắp tới + trend POD kèm Ý TƯỞNG THIẾT KẾ cụ thể.
          Hiện cho MỌI role (seller là đối tượng chính). Events tính trong code (luôn đúng);
          trends do AI sinh 1 lần/ngày qua cron — chưa có thì chỉ hiện events. */}
      {brief && (brief.events.length > 0 || brief.brief) && (
        // v710 · nền cùng tông với khối Google Trends — card con giữ trắng để nổi khối
        <div style={{ padding: 16, marginBottom: 14, borderRadius: 18, background: "linear-gradient(135deg,#EEF5FF 0%,#E2EDFD 100%)", border: "1px solid #CFE0F7", boxShadow: "0 2px 10px rgba(62,123,214,.07)" }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 10 }}>
            <div style={{ fontWeight: 800, fontSize: 14.5, display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              Daily Brief
              {/* v711 · chip đếm sự kiện đang trong CỬA SỔ HÀNH ĐỘNG — kéo mắt seller vào việc phải làm */}
              {(() => { const n = brief.events.filter((e) => e.phase !== "radar").length; return n > 0 ? <span style={{ fontSize: 10, fontWeight: 800, color: "#C9760F", background: "rgba(224,145,60,.14)", border: "1px solid rgba(224,145,60,.45)", borderRadius: 999, padding: "2px 9px" }}>{n} SỰ KIỆN CẦN LÀM NGAY</span> : null; })()}
              <span style={{ color: "var(--muted)", fontWeight: 500, fontSize: 12 }}>· sự kiện quà tặng & trend POD{brief.brief ? ` · ${brief.brief.date}` : ""}</span>
            </div>
            {isAdmin && <button className="btn" style={{ fontSize: 12, padding: "4px 10px" }} disabled={briefBusy} onClick={regenBrief}>{briefBusy ? "Đang tạo…" : "↻ Làm mới trend"}</button>}
          </div>

          {/* v726 · user chốt "thiết kế lại gọn hơn": sự kiện = 1 HÀNG PILL mỏng, bấm pill mới xoè
              card chi tiết (ngày + angle + ý tưởng) ngay bên dưới — 3 card cao thành 1 hàng ~34px */}
          {brief.events.length > 0 && (
            <div style={{ marginBottom: brief.brief ? 12 : 0 }}>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                {brief.events.map((e) => {
                  const ph = PHASE_UI[e.phase] ?? PHASE_UI.radar;
                  const ek = "ev" + e.name, eOpen = !!xp[ek];
                  return (
                    <button key={e.name} onClick={() => setXp((p) => ({ ...p, [ek]: !p[ek] }))}
                      style={{ display: "inline-flex", alignItems: "center", gap: 7, border: eOpen ? `1.5px solid ${ph.color}` : "1px solid var(--line)", background: "#fff", borderRadius: 999, padding: "3px 11px 3px 4px", cursor: "pointer", animation: e.phase === "lastcall" ? "fzGlow 1.8s ease-in-out infinite" : undefined }}>
                      <span style={{ width: 22, height: 22, borderRadius: 999, background: ph.color, display: "inline-flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
                        <svg width="12" height="12" viewBox="0 0 24 24" fill="#fff"><path d={evIcon(e.name)} /></svg>
                      </span>
                      <span style={{ fontWeight: 800, fontSize: 12 }}>{e.name}</span>
                      <span style={{ fontSize: 10.5, color: "var(--muted)" }}>còn <b style={{ color: e.daysLeft <= 10 ? "var(--red)" : "var(--ink)" }}>{e.daysLeft} ngày</b></span>
                      <span style={{ fontSize: 10, color: ph.color, fontWeight: 700 }}>{ph.label}</span>
                    </button>
                  );
                })}
              </div>
              {brief.events.map((e) => {
                if (!xp["ev" + e.name]) return null;
                const ph = PHASE_UI[e.phase] ?? PHASE_UI.radar;
                const ideas = brief.brief?.eventIdeas?.find((x) => x.event.toLowerCase() === e.name.toLowerCase())?.ideas ?? [];
                return (
                  <div key={"d" + e.name} style={{ marginTop: 8, border: "1px solid var(--line)", borderLeft: `3px solid ${ph.color}`, borderRadius: 10, padding: "8px 12px", background: "#fff" }}>
                    <div style={{ fontSize: 11, color: "var(--muted)", marginBottom: 3 }}><b style={{ color: "var(--ink)" }}>{e.name}</b> · {e.date.slice(5)} · còn <b style={{ color: e.daysLeft <= 10 ? "var(--red)" : "var(--ink)" }}>{e.daysLeft} ngày</b> · <span style={{ color: ph.color, fontWeight: 700 }}>{ph.label}</span></div>
                    <div style={{ fontSize: 11.5, lineHeight: 1.5, color: "var(--muted)" }}>{e.angle}</div>
                    {ideas.slice(0, 3).map((i2, k) => <div key={k} style={{ fontSize: 11.5, lineHeight: 1.5, padding: "2px 0 2px 8px", borderLeft: "2px solid var(--line)", marginTop: 3 }}>{i2}</div>)}
                  </div>
                );
              })}
            </div>
          )}

          {/* v726 · trend AI = HÀNG 1 DÒNG gọn (ảnh 34px + tiêu đề + mô tả 1 dòng), bấm cả thẻ để xoè
              đầy đủ mô tả + ý tưởng + sản phẩm + từ khoá — đỡ chiếm giao diện hơn hẳn card cao cũ */}
          {brief.brief ? (
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(330px, 1fr))", gap: 8 }}>
              {brief.brief.trends.map((tt, i) => {
                const tk2 = "tr" + i, tOpen = !!xp[tk2];
                return (
                <div key={i} onClick={() => setXp((p) => ({ ...p, [tk2]: !p[tk2] }))}
                  style={{ border: tOpen ? "1px solid rgba(62,123,214,.55)" : "1px solid var(--line)", borderRadius: 11, padding: "7px 10px", background: "#fff", cursor: "pointer" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 9 }}>
                    {tt.img
                      // eslint-disable-next-line @next/next/no-img-element
                      ? <img src={tt.img} alt="" style={{ width: 34, height: 34, borderRadius: 8, objectFit: "cover", flexShrink: 0 }} />
                      : <span style={{ width: 34, height: 34, borderRadius: 8, flexShrink: 0, display: "inline-flex", alignItems: "center", justifyContent: "center", background: "linear-gradient(135deg,#2F6BD8,#5A95EE)", color: "#fff" }}><IconTrendUp /></span>}
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontWeight: 800, fontSize: 12.5, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        {tt.title}
                        {tt.source === "google" && <span style={{ marginLeft: 6, fontSize: 9, fontWeight: 700, color: "#3E7BD6", border: "1px solid rgba(62,123,214,.45)", borderRadius: 999, padding: "0px 6px", verticalAlign: "middle", whiteSpace: "nowrap" }}>GT{tt.volume ? ` · ${tt.volume}` : ""}</span>}
                      </div>
                      <div style={{ fontSize: 11, color: "var(--muted)", lineHeight: 1.4, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{tt.what}</div>
                    </div>
                    <span style={{ flexShrink: 0, display: "inline-flex", transform: tOpen ? "rotate(90deg)" : "none", transition: "transform .15s" }}>
                      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="#9AA3AF" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M9 6l6 6-6 6" /></svg>
                    </span>
                  </div>
                  {tOpen && (
                    <div style={{ marginTop: 7, borderTop: "1px dashed var(--line)", paddingTop: 7 }}>
                      <div style={{ fontSize: 11.5, color: "var(--muted)", lineHeight: 1.5, marginBottom: 6 }}>{tt.what}</div>
                      {tt.products.length > 0 && (
                        <div style={{ display: "flex", flexWrap: "wrap", gap: 4, marginBottom: 6 }}>
                          {tt.products.map((p, k) => <span key={k} style={{ fontSize: 10.5, fontWeight: 600, border: "1px solid var(--line)", borderRadius: 999, padding: "1px 8px", color: "var(--muted)" }}>{p}</span>)}
                        </div>
                      )}
                      {tt.ideas.map((idea, k) => <div key={k} style={{ fontSize: 12, lineHeight: 1.5, padding: "2px 0 2px 8px", borderLeft: "2px solid var(--line)", marginBottom: 2 }}>{idea}</div>)}
                      {tt.keywords.length > 0 && <div style={{ fontSize: 11, color: "var(--faint)", marginTop: 6 }}>Từ khoá: {tt.keywords.join(" · ")}</div>}
                    </div>
                  )}
                </div>
              ); })}
            </div>
          ) : (
            <div style={{ fontSize: 12.5, color: "var(--muted)" }}>Bản tin trend hôm nay chưa được tạo — hệ thống tự chạy mỗi ngày{isAdmin ? ", hoặc bấm “↻ Làm mới trend”." : "."}</div>
          )}
        </div>
      )}

      {/* v708 · user chốt thứ tự: Leaderboard → Trends → Brief → KPI → By channel */}
      {/* Khối KPI (đơn/tài chính) — admin xem toàn công ty; seller xem "Your Report" (của riêng mình) */}
      {(isAdmin || showSelf) && <>
      {showSelf && <div style={{ fontWeight: 800, fontSize: 15, margin: "2px 0 10px" }}>Your Report <span style={{ color: "var(--muted)", fontWeight: 500, fontSize: 12.5 }}>· your own numbers</span></div>}
      {/* Hàng 1 — Số lượng đơn */}
      {kpi?.pipeline && (
        <div className="dash-row">
          <Link href="/orders" className="pipe-card" style={{ ...kpiLink, borderTopColor: "#5A6272" }}>
            <div className="pipe-l">{tr("db.allOrder")}</div>
            <div className="pipe-v">{kpi.pipeline.order.c.toLocaleString()} <span className="pipe-q">({tr("db.quantity")} {kpi.pipeline.order.q.toLocaleString()})</span>
              {(() => {
                // v729 · user chốt 05-12: delta thẻ đơn hiện PHẦN TRĂM so kỳ trước cùng độ dài
                // (trước hiện số đơn chênh tuyệt đối "+5099 ↑" — ai cũng tưởng là %).
                const pv = kpi.pipeline.order.prev, c = kpi.pipeline.order.c;
                if (pv == null || pv <= 0 || pv === c) return null;
                const d = ((c - pv) / pv) * 100;
                return (
                  <span className="pipe-delta" style={{ color: d >= 0 ? "var(--green)" : "var(--red)" }}>
                    {d >= 0 ? "+" : ""}{d.toFixed(1)}% {d >= 0 ? "↑" : "↓"}
                  </span>
                );
              })()}
            </div>
          </Link>
          <Link href="/orders?status=new" className="pipe-card" style={{ ...kpiLink, borderTopColor: "#3E7BD6" }}>
            <div className="pipe-l">{tr("db.kpiNew")}</div>
            <div className="pipe-v">{kpi.pendingNew.toLocaleString()}</div>
            <div className="pipe-sub">{tr("db.toFulfill")}</div>
          </Link>
          <Link href="/orders?status=has_issues" className="pipe-card" style={{ ...kpiLink, borderTopColor: "#DB6B5E" }}>
            <div className="pipe-l">{tr("db.kpiIssues")}</div>
            <div className="pipe-v" style={{ color: kpi.issues > 0 ? "var(--red)" : undefined }}>{kpi.issues.toLocaleString()}</div>
            <div className="pipe-sub">{kpi.issues > 0 ? tr("db.viewIssues") : tr("db.noIssues")}</div>
          </Link>
        </div>
      )}

      {/* Hàng 2 — Pipeline sản xuất/giao */}
      {kpi?.pipeline && (
        <div className="dash-row">
          <Link href="/orders?status=in_production" className="pipe-card" style={{ ...kpiLink, borderTopColor: "#4F9E93" }}>
            <div className="pipe-l">{tr("db.pipeInProduction")}</div>
            <div className="pipe-v">{kpi.pipeline.in_production.c.toLocaleString()} <span className="pipe-q">({tr("db.quantity")} {kpi.pipeline.in_production.q.toLocaleString()})</span></div>
          </Link>
          <Link href="/orders?status=shipped" className="pipe-card" style={{ ...kpiLink, borderTopColor: "#8FAF5C" }}>
            <div className="pipe-l">{tr("db.pipeInTransit")}</div>
            <div className="pipe-v">{kpi.pipeline.in_transit.c.toLocaleString()} <span className="pipe-q">({tr("db.quantity")} {kpi.pipeline.in_transit.q.toLocaleString()})</span></div>
          </Link>
          <Link href="/orders?status=delivered" className="pipe-card" style={{ ...kpiLink, borderTopColor: "#5E86C9" }}>
            <div className="pipe-l">{tr("db.pipeDelivered")}</div>
            <div className="pipe-v">{kpi.pipeline.delivered.c.toLocaleString()} <span className="pipe-q">({tr("db.quantity")} {kpi.pipeline.delivered.q.toLocaleString()})</span></div>
          </Link>
        </div>
      )}

      {/* Hàng 3 — Tài chính */}
      {kpi && (
        <div className="dash-row">
          <Link href="/finance" className="pipe-card" style={{ ...kpiLink, borderTopColor: "#2FA36B" }}>
            <div className="pipe-l">{tr("db.kpiRevenue")}</div>
            <div className="pipe-v">{money(kpi.revenue)}</div>
            <div className="pipe-sub">{delta(kpi.revenue, kpi.prevRevenue, kpi.prevLabel)}</div>
          </Link>
          <Link href="/finance" className="pipe-card" style={{ ...kpiLink, borderTopColor: "#E0913C" }}>
            <div className="pipe-l">{tr("db.fulfillCost")}</div>
            <div className="pipe-v" style={{ color: "#C9760F" }}>{money(kpi.profitCost)}</div>
            <div className="pipe-sub">{tr("db.fulfillCostSub")}</div>
          </Link>
          <Link href="/finance" className="pipe-card" style={{ ...kpiLink, borderTopColor: kpi.profit >= 0 ? "#2FA36B" : "#DB6B5E" }}>
            <div className="pipe-l">{tr("db.kpiProfit")}</div>
            <div className="pipe-v" style={{ color: kpi.profit >= 0 ? "var(--green)" : "var(--red)" }}>{money(kpi.profit)}</div>
            {/* Phí đang ước tính → dòng breakdown ghi rõ "fee (est.)" */}
            <div className="pipe-sub">{tr(Number(kpi.profitFeeEst ?? 0) > 0 ? "db.profitBreakdownEst" : "db.profitBreakdown").replace("{r}", money(kpi.profitRevenue)).replace("{f}", money(kpi.profitFee)).replace("{c}", money(kpi.profitCost))}</div>
          </Link>
        </div>
      )}

      </>}

      {/* v687 · By channel — bảng tổng theo SÀN · v690 chỉ admin thấy · v701b user chốt: nằm DƯỚI Leaderboard */}
      {isAdmin && chans && chans.length > 0 && (
        <div className="panel" style={{ padding: 16, marginBottom: 14 }}>
          <div style={{ fontWeight: 800, fontSize: 14.5, marginBottom: 10 }}>By channel</div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(215px, 1fr))", gap: 10 }}>
            {chans.map((c) => (
              <div key={c.platform} style={{ border: "1px solid var(--line)", borderRadius: 12, padding: "12px 14px", background: "#fff" }}>
                <div style={{ display: "flex", alignItems: "center", gap: 7, fontWeight: 800, fontSize: 13, marginBottom: 8 }}>
                  <span style={{ width: 9, height: 9, borderRadius: 999, background: CH_COLOR[c.platform] ?? "#5A6272", display: "inline-block" }} />
                  {CH_NAME[c.platform] ?? c.platform}
                </div>
                {([
                  ["Orders", c.orders.toLocaleString()],
                  ["Revenue", money(c.revenue)],
                  ["New listings", c.newListings == null ? "—" : c.newListings.toLocaleString()],
                  ["Fulfilled", c.fulfilled.toLocaleString()],
                ] as [string, string][]).map(([l, v]) => (
                  <div key={l} style={{ display: "flex", justifyContent: "space-between", fontSize: 12.5, padding: "2.5px 0" }}>
                    <span style={{ color: "var(--muted)" }}>{l}</span><span style={{ fontWeight: 700 }}>{v}</span>
                  </div>
                ))}
                {/* v690 · live = có đơn 7 ngày gần nhất (đúng badge LIVE trang Stores) — tính thời gian thực */}
                <div style={{ fontSize: 11.5, color: "var(--muted)", marginTop: 6 }}>
                  Shops: <b style={{ color: (c.shopsLive ?? 0) > 0 ? "var(--green)" : "var(--muted)" }}>{c.shopsLive ?? 0} live</b> / {c.shops}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Thứ tự: Team → Seller → Designer → Content, cùng ăn theo range */}
      {ready && (
        <>
          {isAdmin && <div className="section"><TeamReport range={range} from={f} to={t} title="All Team Report" /></div>}
          {/* Creator (canVideos) cũng xem Team Seller + Team Designer report của team. */}
          {(canOrders || canDesigns || canVideos) && <div className="section"><SellerReport range={range} from={f} to={t} title={isAdmin ? "All Seller Report" : "Team Seller Report"} /></div>}
          {(canDesigns || canVideos) && <div className="section"><DesignerReport range={range} from={f} to={t} hideMoney={!isAdmin} title={isAdmin ? "All Designer Report" : "Team Designer Report"} /></div>}
          {/* Content = ô "Creator" trên mỗi design (danh sách chọn đã lọc role='content').
              Design ID nào gắn tên bạn Content đó, sale của design đó tính cho bạn đó. */}
          {/* Creator report — hiện cho canDesigns (attribution) HOẶC canVideos (creator xem report của mình). */}
          {(canDesigns || canVideos) && <div className="section"><DesignerReport by="content" range={range} from={f} to={t} hideMoney={!isAdmin} title={isAdmin ? "All Creator Report" : "Team Creator Report"} /></div>}
        </>
      )}
      {!ready && <div className="panel empty">{tr("rep.chooseDates")}</div>}
      {/* Lưới an toàn: tài khoản không có khối nào thì đừng để trang trắng — chỉ luôn chỗ cần vào. */}
      {ready && !isAdmin && !canOrders && !canDesigns && !canVideos && (
        <div className="panel empty" style={{ padding: 34, textAlign: "center" }}>
          <div style={{ fontWeight: 700, color: "var(--ink)", marginBottom: 6 }}>No reports are enabled for this account</div>
          <div style={{ fontSize: 13, color: "var(--muted)" }}>Ask an admin to grant access in Admin → Permissions.</div>
        </div>
      )}
    </>
  );
}

const inp: React.CSSProperties = { border: "1px solid var(--line)", borderRadius: 10, padding: "6px 10px", fontSize: 13, background: "#fff" };
const kpiLink: React.CSSProperties = { textDecoration: "none", color: "inherit", cursor: "pointer" };
