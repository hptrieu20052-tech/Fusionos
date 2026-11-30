"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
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
type BriefTrend = { title: string; what: string; products: string[]; ideas: string[]; keywords: string[] };
type Brief = { date: string; trends: BriefTrend[]; eventIdeas: { event: string; ideas: string[] }[] } | null;
const PHASE_UI: Record<BriefEvent["phase"], { label: string; color: string }> = {
  radar: { label: "On radar", color: "#8A91A0" },
  design: { label: "Design & list now", color: "#3E7BD6" },
  ads: { label: "Push ads now", color: "#E0913C" },
  lastcall: { label: "Last call", color: "#DB6B5E" },
};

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
  useEffect(() => {
    fetch("/api/dashboard/brief").then((r) => r.json()).then((j) => { if (j.ok) setBrief({ events: j.events ?? [], brief: j.brief ?? null }); }).catch(() => { /* khối phụ */ });
  }, []);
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
      {/* Bộ chọn thời gian — 1 dòng mảnh, không chiếm card */}
      <div style={{ display: "flex", justifyContent: "flex-end", marginBottom: 12 }}>
        <DateRangePicker value={dr} onChange={setDr} align="right" />
      </div>

      {/* Khối KPI (đơn/tài chính) — admin xem toàn công ty; seller xem "Your Report" (của riêng mình) */}
      {(isAdmin || showSelf) && <>
      {showSelf && <div style={{ fontWeight: 800, fontSize: 15, margin: "2px 0 10px" }}>Your Report <span style={{ color: "var(--muted)", fontWeight: 500, fontSize: 12.5 }}>· your own numbers</span></div>}
      {/* Hàng 1 — Số lượng đơn */}
      {kpi?.pipeline && (
        <div className="dash-row">
          <Link href="/orders" className="pipe-card" style={{ ...kpiLink, borderTopColor: "#5A6272" }}>
            <div className="pipe-l">{tr("db.allOrder")}</div>
            <div className="pipe-v">{kpi.pipeline.order.c.toLocaleString()} <span className="pipe-q">({tr("db.quantity")} {kpi.pipeline.order.q.toLocaleString()})</span>
              {kpi.pipeline.order.prev != null && kpi.pipeline.order.prev > 0 && kpi.pipeline.order.prev !== kpi.pipeline.order.c && (
                <span className="pipe-delta" style={{ color: kpi.pipeline.order.c - kpi.pipeline.order.prev >= 0 ? "var(--green)" : "var(--red)" }}>
                  {kpi.pipeline.order.c - kpi.pipeline.order.prev >= 0 ? "+" : ""}{kpi.pipeline.order.c - kpi.pipeline.order.prev} {kpi.pipeline.order.c - kpi.pipeline.order.prev >= 0 ? "↑" : "↓"}
                </span>
              )}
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

      {/* v687 · By channel — bảng tổng theo SÀN · v690 chỉ admin thấy */}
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
      </>}

      {/* v696 · DAILY BRIEF — sự kiện quà tặng sắp tới + trend POD kèm Ý TƯỞNG THIẾT KẾ cụ thể.
          Hiện cho MỌI role (seller là đối tượng chính). Events tính trong code (luôn đúng);
          trends do AI sinh 1 lần/ngày qua cron — chưa có thì chỉ hiện events. */}
      {brief && (brief.events.length > 0 || brief.brief) && (
        <div className="panel" style={{ padding: 16, marginBottom: 14 }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 10 }}>
            <div style={{ fontWeight: 800, fontSize: 14.5 }}>Daily Brief <span style={{ color: "var(--muted)", fontWeight: 500, fontSize: 12 }}>· gift events & POD trends{brief.brief ? ` · ${brief.brief.date}` : ""}</span></div>
            {isAdmin && <button className="btn" style={{ fontSize: 12, padding: "4px 10px" }} disabled={briefBusy} onClick={regenBrief}>{briefBusy ? "Generating…" : "↻ Refresh trends"}</button>}
          </div>

          {/* Sự kiện sắp tới — countdown + phase hành động */}
          {brief.events.length > 0 && (
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(250px, 1fr))", gap: 10, marginBottom: brief.brief ? 14 : 0 }}>
              {brief.events.map((e) => {
                const ph = PHASE_UI[e.phase] ?? PHASE_UI.radar;
                const ideas = brief.brief?.eventIdeas?.find((x) => x.event.toLowerCase() === e.name.toLowerCase())?.ideas ?? [];
                return (
                  <div key={e.name} style={{ border: "1px solid var(--line)", borderRadius: 12, padding: "11px 13px", background: "#fff", borderTop: `3px solid ${ph.color}` }}>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 8 }}>
                      <div style={{ fontWeight: 800, fontSize: 13 }}>{e.name}</div>
                      <div style={{ fontSize: 11.5, color: "var(--muted)", whiteSpace: "nowrap" }}>{e.date.slice(5)} · <b style={{ color: e.daysLeft <= 10 ? "var(--red)" : "var(--ink)" }}>{e.daysLeft}d</b></div>
                    </div>
                    <div style={{ display: "inline-block", fontSize: 10.5, fontWeight: 700, color: "#fff", background: ph.color, borderRadius: 999, padding: "1.5px 8px", margin: "5px 0 6px" }}>{ph.label}</div>
                    <div style={{ fontSize: 11.5, color: "var(--muted)", lineHeight: 1.45 }}>{e.angle}</div>
                    {ideas.length > 0 && (
                      <div style={{ marginTop: 6, borderTop: "1px dashed var(--line)", paddingTop: 6 }}>
                        {ideas.slice(0, 3).map((i, k) => <div key={k} style={{ fontSize: 11.5, lineHeight: 1.45, padding: "1.5px 0" }}>💡 {i}</div>)}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {/* Trending — AI sinh hàng ngày, mỗi trend kèm ý tưởng thiết kế bám danh mục sản phẩm */}
          {brief.brief ? (
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(320px, 1fr))", gap: 10 }}>
              {brief.brief.trends.map((tt, i) => (
                <div key={i} style={{ border: "1px solid var(--line)", borderRadius: 12, padding: "12px 14px", background: "#fff" }}>
                  <div style={{ fontWeight: 800, fontSize: 13, marginBottom: 4 }}>🔥 {tt.title}</div>
                  <div style={{ fontSize: 12, color: "var(--muted)", lineHeight: 1.5, marginBottom: 6 }}>{tt.what}</div>
                  {tt.products.length > 0 && (
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 4, marginBottom: 6 }}>
                      {tt.products.map((p, k) => <span key={k} style={{ fontSize: 10.5, fontWeight: 600, border: "1px solid var(--line)", borderRadius: 999, padding: "1px 8px", color: "var(--muted)" }}>{p}</span>)}
                    </div>
                  )}
                  {tt.ideas.map((idea, k) => <div key={k} style={{ fontSize: 12, lineHeight: 1.5, padding: "2px 0" }}>💡 {idea}</div>)}
                  {tt.keywords.length > 0 && <div style={{ fontSize: 11, color: "var(--faint)", marginTop: 6 }}>🔎 {tt.keywords.join(" · ")}</div>}
                </div>
              ))}
            </div>
          ) : (
            <div style={{ fontSize: 12.5, color: "var(--muted)" }}>Today&apos;s trend brief hasn&apos;t been generated yet — it runs automatically each day{isAdmin ? ", or click “↻ Refresh trends”." : "."}</div>
          )}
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
