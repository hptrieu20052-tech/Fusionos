"use client";
import { AmazonLogo } from "@/components/amazon-logo";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useConfirm, usePrompt } from "@/components/confirm-provider";
import ThumbZoom from "@/components/thumb-zoom";
// v142: editor Custom options dùng chung với Edit listing và màn Etsy — 1 bản duy nhất.
import CustomOptions, { NEW_PQ, pqProblem, pqSummary, toPQ, type PQ } from "@/components/custom-options";
import { Pager } from "@/components/pager";
import { IconCopy, IconEyeOpen, IconLink } from "@/components/icons";
import { repairNote, repairVariants } from "@/lib/variant-align";
import { completeOptions, rebuildVariants, variantsMatchOptions } from "@/lib/variant-rebuild";

type Store = { id: string; name: string; sellerId: string | null; sellerName: string | null };
type Seller = { id: string; name: string };
type Row = {
  id: string; storeId: string; storeName: string | null; sellerName: string | null;
  createdBy?: string | null; creatorName?: string | null; // v567 · chủ listing (created_by)
  canSetStatus?: boolean; // v763 · seller được tự bật Active / Draft dòng này (listing của mình / store mình làm chủ)
  title: string; handle: string | null; status: string; dirty: boolean;
  variantCount: number; minPrice: number | null; maxPrice: number | null;
  // v644 · GMC item_group_id (shopify_ZZ_<pid>) — null khi listing chưa lên Shopify
  gmcGroupId: string | null;
  mainImage: string | null; imageCount: number; imageUrls?: string[]; onlineStoreUrl: string | null;
  videoCode: number | null; videoThumbUrl: string | null; videoPublicUrl: string | null; videoPushed: boolean;
  totalInventory: number | null; optionsSummary: string;
  productType: string; categoryName: string; collectionTitles: string[];
  templateId: string | null; templateName: string; templatePinned: boolean; templateHasFacts: boolean;
  aiAt: string | null; pushedAt: string | null;
  feedAt: string | null; feedTitleLen: number; feedDescLen: number;
  // v127: cột PIPELINE. skuDone/skuTotal = số variant đã có SKU; altDone/altTotal = số ảnh đã có alt.
  skuDone: number; skuTotal: number; altDone: number; altTotal: number;
  // v141: Custom options. persOwn = listing đã tự đặt bộ ô riêng (không còn ăn theo template).
  persOwn: boolean; persCount: number;
  // v177: Policy & trademark scan. null = chưa quét.
  policyRisk: "clean" | "medium" | "high" | null; policyHitsSummary: string; policyCheckedAt: string | null;
  policyHits?: { term: string; field: string; severity: string; fix?: string }[]; // v191: click chip → khung xem đầy đủ
  // v181: listing Etsy gốc — nút "Etsy" nhảy sang Manage Products · Etsy để đối chiếu.
  etsyListing: { id: string; title: string; store: string; seller: string } | null;
  // v286: đã đẩy sang Manage Products Amazon chưa (badge AMZ).
  amz: boolean;
  // v441: đã chạy Meta ads chưa (badge ADS — set khi export Meta bulk file từ Meta Ads Kit).
  adsAt: string | null;
  // v381: số đơn đã bán của listing.
  orders: number;
  etsyOrders: number; // v596 · đơn của listing Etsy GỐC (tham khảo — khớp theo title)
};
type SelOpt = { name: string; value: string };
type Variant = { id: string; title: string; selectedOptions: SelOpt[]; price: string; compareAtPrice: string | null; sku: string; inventoryQty: number | null; barcode: string; inventoryItemId?: string | null };
type Img = { id: string; src: string; altText: string; position: number };
type Detail = {
  id: string; storeId: string; storeName: string | null; shopifyProductId: string; handle: string | null;
  title: string; bodyHtml: string | null; vendor: string | null; productType: string | null; tags: string | null;
  seoTitle: string | null; seoDescription: string | null;
  feedTitle: string | null; feedDescription: string | null; feedAt: string | null;
  status: string; options: { name: string; position: number; values: string[] }[];
  variants: Variant[]; images: Img[]; onlineStoreUrl: string | null; totalInventory: number | null; dirty: boolean;
  canSetStatus?: boolean; // v765 · người đang mở được bật Active listing này (nút Publish)
  // v142: bộ Custom options RIÊNG của listing. null = chưa đặt riêng ⇒ đang ăn theo template.
  personalization: PQ[] | null;
  // v223: video từ Video Library đang gắn vào listing (dán #videoCode). null = chưa gắn.
  videoCode: number | null; videoTitle: string | null; videoThumbUrl: string | null; videoPublicUrl?: string | null;
  videoMediaId?: string | null; // v676 · video đang nằm trong media gallery Shopify (để hiện nút gỡ)
  // v756 · bản nháp thô do chính người này tạo (chưa lên Shopify, AI chưa viết) → được sửa Title / Tags / Description.
  canEditText?: boolean;
};

const card: React.CSSProperties = { background: "#fff", border: "1px solid var(--line)", borderRadius: 16, boxShadow: "0 1px 2px rgba(16,24,40,.04)" };
const ctl: React.CSSProperties = { border: "1px solid var(--line)", borderRadius: 12, padding: "10px 13px", fontSize: 13.5, font: "inherit", background: "#fff", outline: "none" };
const pill = (bg: string, fg: string): React.CSSProperties => ({ display: "inline-flex", alignItems: "center", gap: 7, border: "none", background: bg, color: fg, borderRadius: 12, padding: "9px 16px", fontSize: 13, fontWeight: 700, cursor: "pointer" });
const ghost: React.CSSProperties = { ...pill("#fff", "var(--ink)"), border: "1px solid var(--line)" };
// v446 · Meta Ads Kit form styles — panel xám kiểu Ads Manager, label uppercase nhỏ, input đồng bộ.
const kitLab: React.CSSProperties = { fontSize: 10.5, fontWeight: 800, letterSpacing: .4, textTransform: "uppercase", color: "#5B6472", marginBottom: 6, display: "block", whiteSpace: "nowrap" };
const kitIn: React.CSSProperties = { width: "100%", boxSizing: "border-box", background: "#fff", border: "1px solid #DDE1E7", borderRadius: 10, padding: "9px 12px", fontSize: 13, font: "inherit", outline: "none" };
// v455 · chip chọn nhanh ngày/giờ start trong Ads Kit.
const kitChip = (on: boolean): React.CSSProperties => ({
  border: `1px solid ${on ? "#16A34A" : "#DDE1E7"}`, background: on ? "#DCFCE7" : "#fff", color: on ? "#166534" : "#39414E",
  borderRadius: 999, padding: "3px 9px", fontSize: 11.5, fontWeight: 600, cursor: "pointer", whiteSpace: "nowrap",
});
const lab: React.CSSProperties = { display: "block", fontSize: 12, fontWeight: 700, color: "var(--muted)", marginBottom: 6 };
const linkBtn = (c: string): React.CSSProperties => ({ border: "none", background: "none", padding: 0, cursor: "pointer", color: c, fontWeight: 700, fontSize: 12.5 });
// v762 · nút icon vuông trong cột Actions (xem trên store / copy link / copy listing)
const rowIcon: React.CSSProperties = { display: "inline-flex", alignItems: "center", justifyContent: "center", width: 22, height: 22, borderRadius: 6, border: "1px solid var(--line)", background: "#fff", cursor: "pointer", padding: 0, textDecoration: "none", boxSizing: "border-box" };
const money = (n: number | null) => n == null ? "—" : "$" + n.toFixed(2);
const SHOP_GREEN = "#5E8E3E";
// Control nhỏ dùng cho thanh filter/action — nhỏ hơn ctl để cả hàng nằm gọn 1 dòng.
// v179b: nén thêm để 10 ô filter nằm gọn MỘT hàng (Search → Risk) không phải cuộn/xuống dòng.
const fctl: React.CSSProperties = { ...ctl, padding: "6px 7px", fontSize: 11.5, maxWidth: 122, borderRadius: 10 };
// Select đang có giá trị thì đổi màu — nhìn phát biết đang lọc cái gì.
// v182: co giãn theo bề ngang màn hình (flex 1 1) — 10 ô LUÔN vừa đúng 1 hàng, KHÔNG bao giờ sinh thanh cuộn.
const fsel = (on: boolean, fg = "#1F6F45", bd = "#BFE3CD", bg = "#F3FBF6"): React.CSSProperties =>
  ({ ...fctl, maxWidth: "none", width: "auto", flex: "1 1 72px", minWidth: 0, borderColor: on ? bd : "var(--line)", background: on ? bg : "#fff", color: on ? fg : "inherit", fontWeight: on ? 700 : 400 });
// Nhóm nút theo bước làm việc — chỉ còn vạch ngăn, bỏ nhãn 1/2/3 cho đỡ rối.
// v172: nowrap + flexShrink 0 — action bar phải nằm gọn MỘT hàng, không cho nhóm nào rơi xuống dòng dưới.
const grp: React.CSSProperties = { display: "inline-flex", alignItems: "center", gap: 6, padding: "3px 8px 3px 6px", borderLeft: "1px solid #CDEFD8", flexWrap: "nowrap", flexShrink: 0 };
// "2h ago" / "3d ago" — nhìn phát biết listing nào vừa chạy AI, khỏi chạy lại tốn tiền.
// v119: một dòng chỉ được coi là CÓ FEED khi đủ điều kiện Export — feed-export bỏ qua dòng
// thiếu title/description, và dưới 600 ký tự thì viết feed coi như hỏng mục đích.
const feedOk = (r: { feedAt: string | null; feedTitleLen: number; feedDescLen: number }) =>
  !!r.feedAt && r.feedTitleLen > 0 && r.feedDescLen >= 600;
// v127: màu chip "sku 4/4" / "alt 10/10". Xanh = xong hết, vàng = làm dở, xám = chưa có gì.
// total = 0 (listing không variant/không ảnh) coi như không áp dụng ⇒ xám, đừng báo động giả.
const chipTone = (done: number, total: number): React.CSSProperties =>
  total === 0 || done === 0 ? { background: "#F1F1F4", color: "#8794A5" }
    : done >= total ? { background: "#E9F7EF", color: "#1F6F45" }
      : { background: "#FEF6E7", color: "#B7791F" };
const ago = (iso: string | null) => {
  if (!iso) return "";
  const ms = Date.now() - new Date(iso).getTime();
  if (!isFinite(ms) || ms < 0) return "just now";
  const m = Math.floor(ms / 60000);
  if (m < 1) return "just now";
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.floor(h / 24);
  return d < 30 ? `${d}d ago` : new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" });
};

// Hàm POST dùng chung cho mọi hành động theo lô.
// Vì sao không dùng thẳng .then(r => r.json()): khi function trên Vercel bị cắt (hết giờ / 502 / hết RAM)
// thì body trả về RỖNG, r.json() ném đúng câu "Unexpected end of JSON input" — người dùng đọc không hiểu
// gì và cái gợi ý 429/402 phía dưới lại chỉ sai hướng. Đọc text trước rồi mới parse để báo đúng mã HTTP.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function postJSON<T = any>(url: string, body: unknown): Promise<T> {
  const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const txt = await r.text();
  if (!txt.trim()) throw new Error(`HTTP ${r.status} — server ngắt giữa chừng, không trả dữ liệu (thường là chạy quá lâu bị cắt). Chọn ít sản phẩm hơn rồi bấm Retry failed.`);
  try { return JSON.parse(txt) as T; }
  catch { throw new Error(`HTTP ${r.status} — server trả về không phải JSON: ${txt.replace(/\s+/g, " ").slice(0, 140)}`); }
}

// v117: 22 mục → 13. Mỗi cặp add/remove giờ là MỘT mục có công tắc Add/Remove trong modal;
// 3 kiểu push-từ-template gộp thành 1 modal có checkbox; 3 bước Google feed gộp thành 1 lệnh
// chạy tuần tự. Catalogs đã BỎ HẲN — đó là tính năng Shopify B2B, Talewix không bán B2B.
type ActKey =
  | "set_template" | "push_template" | "find_replace" | "personalization"
  | "google_prep" | "feed_copy" | "feed_export"
  | "policy_ai" | "ai_collection" | "tags" | "collection" | "channels" | "set_owner"
  | "active" | "draft" | "archive" | "delete"
  | "pinterest" | "push_amazon" | "ads_kit";
type ActionItem = { key: ActKey; label: string; danger?: boolean };
type ActionGroup = { title: string; items: ActionItem[] };
const ACTION_GROUPS: ActionGroup[] = [
  {
    title: "Template & text",
    items: [
      // Chỉ gán nguồn facts cho AI Optimize — KHÔNG gửi gì lên Shopify.
      { key: "set_template", label: "Set AI template…" },
      // Gộp của: Apply template + Push delivery times + Push personalization fields.
      { key: "push_template", label: "Push template fields…" },
      // v141: bộ ô cá nhân hoá RIÊNG của listing đang chọn — không đụng template.
      { key: "personalization", label: "Custom options…" },
      { key: "find_replace", label: "Find & replace in text…" },
    ],
  },
  {
    // KHÔNG phải việc dùng-một-lần. SKU và alt chỉ gắn được vào variant/media ĐÃ TỒN TẠI trên
    // Shopify, nên MỖI lô sản phẩm mới đều phải chạy lại (sau Push → Sync).
    // google_prep chỉ ghi SKU / metafield / alt ⇒ không đụng title-mô tả-giá-ảnh, không cần Push.
    // 2 mục feed KHÔNG đụng Shopify: chỉ ghi vào FUSION OS rồi xuất ra file feed phụ.
    title: "Google feed",
    items: [
      { key: "google_prep", label: "Prepare for Google feed (SKU + fields + alt)…" },
      { key: "feed_copy", label: "Generate feed title + long description (AI)" },
      { key: "feed_export", label: "Export supplemental feed (.txt)" },
    ],
  },
  {
    // v289 · Kênh ngoài Shopify — dọn từ thanh nút chính vào đây cho gọn.
    title: "Channels",
    items: [
      { key: "pinterest", label: "Export Pinterest CSV…" },
      // v439 · Bộ copy nhanh cho Meta Ads Manager: primary text + headline + link + ảnh từng sản phẩm.
      { key: "ads_kit", label: "🎯 Meta Ads Kit…" },
    ],
  },
  {
    title: "Organize",
    items: [
      // v179: AI audit TOÀN BỘ listing (artwork + title/desc/tags + SEO + Google feed) —
      // trả cảnh báo + CÁCH SỬA từng chỗ. HIGH bị chặn ở nút Push. Cần model 👁.
      { key: "policy_ai", label: "AI policy check (full listing) ✦" },
      // v173: AI nhìn ảnh + title rồi tự chọn 1–2 collection ĐANG CÓ (không tạo mới). Con nào không
      // hợp cái nào → đánh dấu unmatched để tự xử. Cần model có 👁 (đọc ảnh).
      { key: "ai_collection", label: "Auto-assign collections (AI) ✦" },
      { key: "tags", label: "Add / remove tags…" },
      { key: "collection", label: "Add / remove collection…" },
      { key: "channels", label: "Include / exclude sales channels…" },
      // v592 · admin-only (lọc lúc render): gán chủ listing cho hàng tạo TAY trên Shopify trước khi
      // có FUSION (created_by NULL → seller filter + Spend by seller bên Meta Ads = "(unassigned)").
      { key: "set_owner", label: "Assign owner (admin)…" },
    ],
  },
  {
    // 3 mục này giữ nguyên 1-click: đây là thao tác hay dùng nhất, nhét vào modal chỉ tốn thêm click.
    title: "Status",
    items: [
      { key: "active", label: "Set as Active" },
      { key: "draft", label: "Unlist products (set to Draft)" },
      { key: "archive", label: "Archive products" },
      { key: "delete", label: "Delete products on Shopify", danger: true },
    ],
  },
];

// Logo Pinterest — dùng cho nút Export Pinterest (bảng sản phẩm) để nhìn phát biết ngay là việc gì.
const PIN_RED = "#E60023";
const PinLogo = ({ size = 15, color = "#fff" }: { size?: number; color?: string }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill={color} aria-hidden="true" style={{ flex: "none" }}>
    <path d="M12 0C5.373 0 0 5.372 0 12c0 5.084 3.163 9.426 7.627 11.174-.105-.949-.2-2.405.042-3.441.218-.937 1.407-5.965 1.407-5.965s-.359-.719-.359-1.782c0-1.668.967-2.914 2.171-2.914 1.023 0 1.518.769 1.518 1.69 0 1.029-.655 2.568-.994 3.995-.283 1.194.599 2.169 1.777 2.169 2.133 0 3.772-2.249 3.772-5.495 0-2.873-2.064-4.882-5.012-4.882-3.414 0-5.418 2.561-5.418 5.208 0 1.031.397 2.137.893 2.738a.36.36 0 0 1 .083.345c-.091.379-.293 1.194-.333 1.361-.052.22-.174.267-.401.161-1.499-.698-2.436-2.889-2.436-4.649 0-3.785 2.75-7.262 7.929-7.262 4.163 0 7.398 2.967 7.398 6.931 0 4.136-2.608 7.464-6.227 7.464-1.216 0-2.359-.632-2.75-1.378l-.748 2.853c-.271 1.043-1.002 2.35-1.492 3.146A12 12 0 0 0 12 24c6.627 0 12-5.373 12-12S18.627 0 12 0z" />
  </svg>
);

const statusBadge = (s: string) => {
  const up = (s || "").toUpperCase();
  const c = up === "ACTIVE" ? { bg: "#EAF7F0", fg: "#158A57" } : up === "ARCHIVED" ? { bg: "#F1F1F4", fg: "#66788E" } : { bg: "#FFF6E6", fg: "#B7791F" };
  return <span style={{ fontSize: 11, fontWeight: 700, padding: "2px 8px", borderRadius: 999, background: c.bg, color: c.fg }}>{up || "DRAFT"}</span>;
};

export default function ShopifyProductsClient({ stores, sellers, canEdit, isAdmin }: { stores: Store[]; sellers: Seller[]; canEdit: boolean; isAdmin: boolean }) {
  const [rows, setRows] = useState<Row[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ text: string; ok: boolean } | null>(null);
  // Thanh tiến độ cho việc chạy theo lô (AI Optimize / Push) — chạy tới đâu hiện tới đó.
  const [prog, setProg] = useState<{ label: string; done: number; total: number; fail: number } | null>(null);
  // Danh sách sản phẩm AI viết hỏng + lý do — phải thấy được lý do mới sửa được.
  const [fails, setFails] = useState<{ id: string; title: string; error: string }[]>([]);
  // v183: nhận ?q= từ nút "Shopify" bên Manage Products · Etsy — mở trang là ô search điền sẵn title.
  const [kw, setKw] = useState(() => { if (typeof window === "undefined") return "";
    try { return new URLSearchParams(window.location.search).get("q") ?? ""; } catch { return ""; } });
  // v184: ?pid= — nút "Shopify" bên Manage Products · Etsy nhảy về ĐÚNG 1 dòng theo id, khớp 100%
  // (không dò theo title nữa: title có thể đã bị AI đổi, hoặc trùng nhau giữa 2 product).
  const [pidFilter, setPidFilter] = useState(() => { if (typeof window === "undefined") return "";
    try { return new URLSearchParams(window.location.search).get("pid") ?? ""; } catch { return ""; } });
  // v749 · STORE ĐANG XEM. Admin có từ 2 store Shopify trở lên: ô chọn store ở góc trên vừa LỌC danh sách
  // vừa là store để Sync (trước đây ô đó chỉ chọn store Sync, danh sách vẫn trộn mọi store). Mặc định mở
  // store đầu tiên; mở bằng link ?pid= thì để "All stores" kẻo listing được dẫn tới bị ẩn.
  // v769 · seller có từ 2 store (của mình / được share) cũng có ô chọn store ở góc trên — danh sách store do server
  // đưa xuống đã chỉ gồm store người đó được gắn. Seller mặc định xem "All stores" (như trước giờ), admin mặc định store đầu.
  const storeCtx = stores.length > 1;
  const [sellerFilter, setSellerFilter] = useState("");
  const [storeFilter, setStoreFilter] = useState(() => {
    if (!storeCtx || !isAdmin) return "";
    if (typeof window !== "undefined") { try { if (new URLSearchParams(window.location.search).get("pid")) return ""; } catch { /* noop */ } }
    return stores[0]?.id ?? "";
  });
  const [typeFilter, setTypeFilter] = useState(""); const [categoryFilter, setCategoryFilter] = useState(""); const [collectionFilter, setCollectionFilter] = useState("");
  // Lọc theo trạng thái Shopify — listing đẩy từ Etsy sang luôn là DRAFT, lọc "Draft" để soát trước khi bật Active.
  const [statusFilter, setStatusFilter] = useState("");
  // Lọc theo trạng thái AI: "" tất cả · "todo" chưa chạy AI · "done" đã có AI · "unpushed" đã AI nhưng chưa Push
  // v401: "stale" = aiAt cũ hơn 24h — chạy lại đại trà bằng prompt mới, con nào FAIL giữa chừng
  // vẫn giữ aiAt của lần cũ (hoặc null) nên lọt vào đây; con thành công có aiAt hôm nay thì thoát.
  const [aiFilter, setAiFilter] = useState<"" | "todo" | "done" | "unpushed" | "stale">("");
  // v401: "stale" = feed viết TRƯỚC lần AI Optimize gần nhất — đổi prompt rồi chạy lại optimize,
  // con nào chưa gen lại feed theo prompt mới sẽ rơi vào nhóm này (feedAt < aiAt).
  const [feedFilter, setFeedFilter] = useState<"" | "todo" | "done" | "stale">("");
  const [prepFilter, setPrepFilter] = useState<"" | "sku" | "alt" | "done">(""); // v127
  const [riskFilter, setRiskFilter] = useState<"" | "high" | "medium" | "clean" | "unchecked">(""); // v177
  const [videoFilter, setVideoFilter] = useState<"" | "has" | "no">(""); // listing có / không có video
  const [adsFilter, setAdsFilter] = useState<"" | "ran" | "not">("");    // v456 · đã / chưa chạy Meta ads (ads_at)
  const [sortOrders, setSortOrders] = useState(false); // v381 · sắp xếp theo SỐ ĐƠN giảm dần (top seller)
  const [sortEtsy, setSortEtsy] = useState(false);     // v596 · sắp xếp theo ĐƠN ETSY gốc — chọn design cho ads
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [page, setPage] = useState(1); const [pageSize, setPageSize] = useState(20);
  const [editId, setEditId] = useState<string | null>(null);
  const [edit, setEdit] = useState<Detail | null>(null);
  // v756 · New product: tạo bản nháp TỪ ĐẦU ngay tại đây (không qua Etsy / Woo). templateId: "" = chưa chọn,
  // "none" = không dùng template, còn lại = id template của store đang chọn.
  // v761 · template là TUỲ CHỌN (mặc định "none"): giá + options + product type gõ ngay trong hộp, như Add product của Shopify.
  // v762 · priceBy = option quyết định giá (vd "Size"), priceMap = giá riêng theo từng giá trị (khoá viết thường); trống = dùng Price chung.
  const [newP, setNewP] = useState<{ storeId: string; templateId: string; title: string; description: string; tags: string; price: string; productType: string; opts: { name: string; values: string }[]; priceBy: string; priceMap: Record<string, string>; images: string[] } | null>(null);
  // v769 · số ảnh đang tải lên trong hộp New product (khoá nút tạo cho tới khi xong).
  const [newUp, setNewUp] = useState(0);
  // v761 · Copy listing: nhân một listing thành bản nháp mới (cùng store hoặc store khác mình có quyền).
  const [copyP, setCopyP] = useState<{ id: string; srcTitle: string; srcStoreId: string; title: string; storeId: string; images: boolean } | null>(null);
  const [newTpls, setNewTpls] = useState<{ id: string; name: string }[]>([]);
  const [newTplsLoading, setNewTplsLoading] = useState(false);
  const [vidCode, setVidCode] = useState(""); // ô dán #Video ID trong Edit modal
  const [editLoading, setEditLoading] = useState(false);
  // AI model
  const [aiModels, setAiModels] = useState<{ id: string; name: string }[]>([]);
  const [aiModel, setAiModel] = useState("");
  // Ô Model là NGUỒN DUY NHẤT cho mọi hành động AI ở trang này. Nhưng alt text cần model ĐỌC ĐƯỢC ẢNH:
  // danh sách vision dùng để biết model đang chọn có xem được ảnh không, không thì chạy model mặc định.
  const [visionIds, setVisionIds] = useState<Set<string>>(new Set());
  // Bulk actions ("More actions")
  const [actionsOpen, setActionsOpen] = useState(false);
  // v191 · click chip policy (⛔/⚠/✓) → mở khung xem đầy đủ kết quả audit thay vì tooltip cụt
  const [riskView, setRiskView] = useState<Row | null>(null);
  // v200 · index ảnh đang kéo trong Edit modal (kéo-thả đổi thứ tự)
  const [dragImg, setDragImg] = useState<number | null>(null);
  // v202 · click ảnh trong Edit modal → xem to (lightbox)
  const [imgZoom, setImgZoom] = useState<string | null>(null);
  useEffect(() => {
    if (!imgZoom) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setImgZoom(null); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [imgZoom]);
  // Export Pinterest — file CSV nạp vào Pinterest (Settings → Import content). Không đụng Shopify.
  const [pinOpen, setPinOpen] = useState(false);
  // v439 · Meta ads kit — text sinh sẵn (sửa được) cho từng sản phẩm đã chọn.
  const [adsKitOpen, setAdsKitOpen] = useState(false);
  const [kitTexts, setKitTexts] = useState<Record<string, { primary: string; headline: string }>>({});
  const [kitCopied, setKitCopied] = useState("");
  const kitCopy = (k: string, text: string) => { navigator.clipboard?.writeText(text); setKitCopied(k); setTimeout(() => setKitCopied((c) => (c === k ? "" : c)), 1200); };
  // v455 · sửa primary/headline là nhớ luôn theo sản phẩm (localStorage) — mở lại kit không mất bản đã sửa.
  const saveKitText = (id: string, patch: { primary?: string; headline?: string }) => {
    setKitTexts((m) => ({ ...m, [id]: { ...m[id], ...patch } }));
    try {
      const all = JSON.parse(localStorage.getItem("adskit.texts") ?? "{}");
      const cur = all[id] ?? {};
      if (patch.primary !== undefined) cur.p = patch.primary;
      if (patch.headline !== undefined) cur.h = patch.headline;
      all[id] = cur;
      localStorage.setItem("adskit.texts", JSON.stringify(all));
    } catch { /* ignore */ }
  };
  // v656 · chạy ads trên POST CÓ SẴN của page: map sản phẩm → post id (trống = dark post mới như cũ).
  const [kitPost, setKitPost] = useState<Record<string, string>>({});
  const [pagePosts, setPagePosts] = useState<{ id: string; label: string; picture?: string }[] | null>([]);
  const pagePostsLoaded = useRef(false);
  // v667 · dropdown chọn post CÓ THUMBNAIL (select thường không nhét ảnh được) — mở theo từng dòng.
  const [kitPostPick, setKitPostPick] = useState("");
  // v689 · modal xem nhanh video (click thumbnail cột Video).
  const [vidView, setVidView] = useState<{ url: string; title: string } | null>(null);
  // v690 · MỌI video trỏ về listing đang Edit (gồm video ads upload từ modal) — hiện trong block Video.
  const [edVids, setEdVids] = useState<{ code: number; title: string; thumbUrl: string | null; publicUrl: string }[]>([]);
  const loadEdVids = async (id: string) => {
    try {
      const j = await postJSON("/api/meta-ads/product-videos", { ids: [id] });
      setEdVids(j.ok ? ((j.videos?.[id] ?? []) as { code: number; title: string; thumbUrl: string | null; publicUrl: string }[]) : []);
    } catch { setEdVids([]); }
  };
  // v673/v674 · VIDEO creative: chọn video ngay TRONG LƯỚI THUMBNAIL của kit (ô tím ▶ — tiện như chọn ảnh).
  // kitVids = video thư viện theo sản phẩm (nạp khi mở kit); kitVideo = video đã chọn cho từng dòng.
  const [kitVids, setKitVids] = useState<Record<string, { code: number; title: string; thumbUrl: string | null; publicUrl: string }[]>>({});
  const [kitVideo, setKitVideo] = useState<Record<string, { url: string; thumb: string } | undefined>>({});
  const loadPagePosts = async () => {
    if (pagePostsLoaded.current) return;
    pagePostsLoaded.current = true;
    setPagePosts(null); // null = đang tải
    const j = await fetch("/api/meta-ads/page-posts").then((r) => r.json()).catch(() => ({ ok: false }));
    setPagePosts(j.ok ? (j.posts as { id: string; label: string }[]) : []);
    // v666 · lỗi thì mở khoá để focus lần sau TỰ THỬ LẠI — trước đây fail 1 lần là dropdown kẹt rỗng luôn.
    if (!j.ok) { pagePostsLoaded.current = false; flash("✗ Can't load page posts: " + (j.error ?? "error"), false); }
  };
  // v657 · MẪU MỚI chưa có post: đăng ngay 1 bài CÔNG KHAI lên page từ ảnh + primary text của dòng này
  // rồi tự điền post id vào ô "post có sẵn" — ad chạy trên bài công khai, tương tác hiện trên tường page.
  const [kitPosting, setKitPosting] = useState<Set<string>>(new Set());
  const kitPostNow = async (id: string, title: string, imageUrl: string, link: string | null) => {
    const t = kitTexts[id];
    // v674 · dòng đã chọn ô VIDEO → Post now đăng VIDEO POST (không cần ảnh).
    const vSel = kitVideo[id];
    if (!imageUrl && !vSel) { flash("✗ No image for this product — pick/upload one first", false); return; }
    if (kitPosting.has(id)) return;
    setKitPosting((s) => new Set(s).add(id));
    try {
      const j = await postJSON("/api/meta-ads/page-posts", { message: t?.primary ?? title, link: link ?? "", imageUrl, ...(vSel ? { videoUrl: vSel.url } : {}) });
      if (j.ok && j.postId) {
        setKitPost((m) => ({ ...m, [id]: String(j.postId) }));
        pagePostsLoaded.current = false; // lần mở select sau tải lại danh sách (có bài mới)
        flash(`✓ Posted to the page — this ad will run on that post${(j.warns ?? []).length ? " · " + (j.warns as string[])[0] : ""}`, true);
      } else flash("✗ Post failed: " + (j.error ?? "error"), false);
    } catch (e) { flash("✗ Post failed: " + String((e as Error)?.message ?? e), false); }
    setKitPosting((s) => { const n = new Set(s); n.delete(id); return n; });
  };
  // v455 · AI viết primary/headline (model chọn ở kit) — kết quả đổ vào ô sửa + nhớ localStorage.
  const [kitAi, setKitAi] = useState<Set<string>>(new Set());
  const kitAiGen = async (ids: string[]) => {
    if (!ids.length || kitAi.size) return;
    setKitAi(new Set(ids));
    let done = 0, fail = 0;
    try {
      for (let i = 0; i < ids.length; i += 8) {
        const batch = ids.slice(i, i + 8);
        const j = await postJSON("/api/shopify-products/ads-copy", { ids: batch, model: aiModel || undefined });
        for (const r of (j.results ?? []) as { id: string; ok: boolean; primary?: string; headline?: string }[]) {
          if (r.ok && r.primary && r.headline) { saveKitText(r.id, { primary: r.primary, headline: r.headline }); done++; }
          else fail++;
        }
        setKitAi(new Set(ids.slice(i + 8)));
      }
      flash(fail ? `⚠ AI copy: ${done} done · ${fail} failed — click again to retry` : `✓ AI copy written for ${done} product(s)`, !fail);
    } catch (e) { flash("✗ " + String((e as Error)?.message ?? "AI copy error"), false); }
    setKitAi(new Set());
  };
  const kitDefaultText = (title: string) => {
    const short = title.split(/[,|–-]/)[0].trim().slice(0, 70);
    return {
      primary: `${short} — starring YOUR child! 📖 Personalized with their name in minutes.\n✔ Printed in the USA  ✔ Free US shipping  ✔ 30-day guarantee`,
      headline: "The Hero Is Your Child",
    };
  };
  // v441 · Meta bulk export — campaign/ad set/prefix nhớ qua localStorage; export ZIP (CSV + ảnh)
  // để Import Ads in Bulk trong Ads Manager, đồng thời đánh dấu ADS cho các sản phẩm.
  const [kitCampaign, setKitCampaign] = useState("TEST-IMG-Talewix");
  const [kitAdset, setKitAdset] = useState("Train-Books-Test");
  const [kitPrefix, setKitPrefix] = useState("Train");
  // v442 · per_ad (mặc định): mỗi ad 1 ad set mới với budget riêng — vòng sàng lọc công bằng.
  const [kitMode, setKitMode] = useState<"per_ad" | "single" | "custom" | "existing">("per_ad");
  const [kitBudget, setKitBudget] = useState("5");
  const [kitPixel, setKitPixel] = useState("");
  // v442c · Campaign ID — importer của Meta khớp campaign theo ID, không theo tên. Có ID thì
  // ad set chui vào campaign ĐANG CHẠY; bỏ trống thì file tạo campaign MỚI (kèm Objective).
  const [kitCampId, setKitCampId] = useState("");
  // v525 · chiến lược MAIN/TEST: custom = tự khai nhiều ad set kèm $/day riêng, gán từng ad;
  // existing = tạo ads THẲNG vào ad set đang chạy (thả biến thể vào winner của MAIN).
  const [kitAdsetId, setKitAdsetId] = useState("");
  const [kitAdsets, setKitAdsets] = useState<{ name: string; budget: string }[]>([{ name: "Halloween", budget: "25" }, { name: "First Birthday", budget: "25" }]);
  // v541 · danh sách campaign/ad set THẬT từ Meta — dropdown chọn đích thay vì dán ID tay.
  const [kitTargets, setKitTargets] = useState<{ camps: { id: string; name: string; status: string }[]; adsets: { id: string; name: string; campId: string; status: string; budget: number }[] } | null>(null);
  const loadKitTargets = async () => {
    if (kitTargets) return;
    try {
      const j = await fetch("/api/meta-ads/entities").then((r) => r.json());
      if (!j?.ok) return;
      // v599 · múi giờ ad account — quy đổi giờ VN nhập vào ↔ giờ Mỹ hiển thị.
      if (j.tz?.name) setKitTz({ name: String(j.tz.name), offset: Number(j.tz.offset) || 0 });
      const cn = (j.campNames ?? {}) as Record<string, string>;
      // v557 · bỏ campaign/ad set ARCHIVED/DELETED — Meta không nhận push vào đích đã lưu trữ
      const dead = (st: unknown) => /ARCHIVED|DELETED/i.test(String(st ?? ""));
      const camps = Object.entries((j.camp ?? {}) as Record<string, string>).filter(([, st]) => !dead(st)).map(([id, status]) => ({ id, name: cn[id] || id, status: String(status) }));
      const liveCamp = new Set(camps.map((c) => c.id));
      const adsets = Object.entries((j.adsets ?? {}) as Record<string, { status?: string; budget?: number; name?: string; campId?: string }>)
        .filter(([, v]) => !dead(v?.status) && (!v?.campId || liveCamp.has(String(v.campId))))
        .map(([id, v]) => ({ id, name: v?.name || id, campId: String(v?.campId ?? ""), status: String(v?.status ?? ""), budget: Number(v?.budget) || 0 }));
      const rank = (s: string) => (s === "ACTIVE" ? 0 : 1);
      camps.sort((a, b) => rank(a.status) - rank(b.status) || a.name.localeCompare(b.name));
      adsets.sort((a, b) => rank(a.status) - rank(b.status) || a.name.localeCompare(b.name));
      setKitTargets({ camps, adsets });
    } catch { /* không phải admin / lỗi mạng → giữ ô nhập ID tay */ }
  };
  // v559 · deep-link trỏ thẳng ad set (không kèm campaign) → kitTargets tải xong thì tự chọn campaign cha.
  useEffect(() => {
    if (!kitTargets || kitMode !== "existing" || !kitAdsetId) return;
    const a = kitTargets.adsets.find((x) => x.id === kitAdsetId);
    if (a?.campId && a.campId !== kitCampId) { setKitCampId(a.campId); const c = kitTargets.camps.find((x) => x.id === a.campId); if (c) setKitCampaign(c.name); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kitTargets, kitAdsetId, kitMode]);
  const [kitItemAdset, setKitItemAdset] = useState<Record<string, string>>({});
  // v525 · ảnh ANGLE tự upload theo sản phẩm (ngoài ảnh listing) — chọn được như thumbnail thường.
  const [kitExtra, setKitExtra] = useState<Record<string, string[]>>({});
  const [kitUpBusy, setKitUpBusy] = useState("");
  const [kitLinked, setKitLinked] = useState(false); // deep-link từ Meta Ads Center → không cho cfg cũ đè
  // v443 · target chỉnh được từ kit (áp cho các ad set mới ở mode per_ad).
  const [kitAgeMin, setKitAgeMin] = useState("18");
  const [kitAgeMax, setKitAgeMax] = useState("65");
  const [kitCountries, setKitCountries] = useState("US");
  // v443 · ảnh XUẤT cho từng sản phẩm — click thumbnail để chọn (mặc định ảnh đầu).
  const [kitImg, setKitImg] = useState<Record<string, string>>({});
  // v444/v446 · giờ bắt đầu (MÚI GIỜ AD ACCOUNT, vd PDT) — 2 ô date + time kiểu Ads Manager; trống = chạy ngay khi bật.
  const [kitStartDate, setKitStartDate] = useState("");
  const [kitStartTime, setKitStartTime] = useState("");
  // v658 · auto-post lúc Push: mỗi ad (chưa chỉ định post riêng) đăng thành bài công khai rồi chạy trên bài đó
  const [kitAutoPost, setKitAutoPost] = useState(false);
  const [kitTz, setKitTz] = useState<{ name: string; offset: number } | null>(null); // v599 · múi giờ ad account
  // v455 · chỉ chọn ngày cũng chạy được (giờ mặc định 00:00); bỏ trống cả hai = chạy ngay khi duyệt xong.
  const kitStartCombined = kitStartDate ? `${kitStartDate}T${kitStartTime || "00:00"}` : "";
  // v599 · GIỜ NHẬP = GIỜ VIỆT NAM (giờ máy người đặt). Gửi server dạng ISO tuyệt đối — trước đây
  // chuỗi trần bị hiểu theo múi giờ AD ACCOUNT (Mỹ) nên đặt 20:00 tối VN thành 20:00 tối Mỹ, lệch nguyên buổi.
  const kitStartIso = (() => { if (!kitStartCombined) return ""; const d = new Date(kitStartCombined); return isNaN(d.getTime()) ? "" : d.toISOString(); })();
  const kitDatePlus = (d: number) => {
    const t = new Date(Date.now() + d * 86400000);
    return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, "0")}-${String(t.getDate()).padStart(2, "0")}`;
  };
  const [kitBusy, setKitBusy] = useState(false);
  // v525 · upload ảnh angle: nén client (max 1600px) → storage FUSION → URL dùng làm creative.
  const kitUpload = async (rid: string, file: File | null) => {
    if (!file || kitUpBusy) return;
    setKitUpBusy(rid);
    try {
      const url0 = URL.createObjectURL(file);
      const img = await new Promise<HTMLImageElement>((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url0; });
      const max = 1600, ratio = Math.min(1, max / Math.max(img.width, img.height));
      const cv = document.createElement("canvas"); cv.width = Math.round(img.width * ratio); cv.height = Math.round(img.height * ratio);
      const ctx = cv.getContext("2d")!;
      // v663 · ảnh ads LUÔN xuất JPEG: PNG photo 1600px nặng 3–8MB → vượt giới hạn body ~4.5MB
      // của Vercel → upload lỗi (PNG fail, JPG ok — đúng hiện tượng đã gặp). Ads không cần kênh
      // trong suốt; nền trong suốt tô TRẮNG trước (JPEG mặc định đổ ĐEN, hỏng mockup nền trong).
      ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, cv.width, cv.height);
      ctx.drawImage(img, 0, 0, cv.width, cv.height);
      let dataUrl = cv.toDataURL("image/jpeg", 0.9);
      // Vẫn quá nặng (ảnh chi tiết dày) → hạ quality dần cho lọt giới hạn upload.
      for (const q of [0.8, 0.7, 0.6]) { if (dataUrl.length <= 3_500_000) break; dataUrl = cv.toDataURL("image/jpeg", q); }
      URL.revokeObjectURL(url0);
      const j = await postJSON("/api/woo-products/upload", { dataUrl });
      if (j.ok && j.url) {
        setKitExtra((m) => ({ ...m, [rid]: [...(m[rid] ?? []), j.url as string] }));
        setKitImg((m) => ({ ...m, [rid]: j.url as string }));
        flash("✓ Angle image uploaded & selected as the creative", true);
      } else flash("✗ " + (j.error ?? "upload error"), false);
    } catch { flash("✗ upload error", false); }
    setKitUpBusy("");
  };
  const kitAdName = (title: string, idx: number) =>
    `${kitPrefix || "Ad"}-${String(idx + 1).padStart(2, "0")}-${title.split(/\s+/).slice(0, 4).join("-").replace(/[^\w-]/g, "")}`.slice(0, 60);
  // v445 · Push thẳng qua Marketing API — tạo campaign + ad sets + ads (tất cả PAUSED) trong 1 cú bấm.
  // Xác nhận bằng BẤM 2 LẦN (không dùng confirm() — app override thành modal async, code chạy trước khi bấm OK).
  const [kitArm, setKitArm] = useState(false);
  const kitPush = async () => {
    const list = rows.filter((r) => kitTexts[r.id]);
    if (!list.length || kitBusy) return;
    if (kitMode === "custom" && !kitAdsets.some((a) => a.name.trim())) { flash("✗ Custom: add at least 1 ad set (name + $/day)", false); return; }
    if (kitMode === "existing" && !kitAdsetId) { flash("✗ Pick a target ad set (mode: existing ad set)", false); return; }
    if (!kitArm) { setKitArm(true); setTimeout(() => setKitArm(false), 4000); return; }
    setKitArm(false);
    setKitBusy(true);
    try {
      try { localStorage.setItem("adskit.cfg", JSON.stringify({ c: kitCampaign, a: kitAdset, p: kitPrefix, m: kitMode, b: kitBudget, x: kitPixel, ci: kitCampId, ai: kitAdsetId, as: kitAdsets.map((x) => ({ n: x.name, b: x.budget })), g1: kitAgeMin, g2: kitAgeMax, co: kitCountries, st: kitStartTime })); } catch { /* ignore */ }
      const items = list.map((r, idx) => ({
        id: r.id, adName: kitAdName(r.title, idx), primary: kitTexts[r.id].primary, headline: kitTexts[r.id].headline,
        imageUrl: kitImg[r.id] || "", adset: kitItemAdset[r.id] || (kitAdsets.find((x) => x.name.trim())?.name ?? ""),
        postId: (kitPost[r.id] ?? "").trim(),
        // v674 · ô video đã chọn trong lưới → creative là video (ưu tiên: post > video > auto-post > ảnh)
        ...(kitVideo[r.id] ? { videoUrl: kitVideo[r.id]!.url, videoThumb: kitVideo[r.id]!.thumb || kitImg[r.id] || r.mainImage || "" } : {}),
      }));
      const j = await postJSON("/api/meta-ads/push", {
        campaign: kitCampaign, campaignId: kitCampId, adsetPrefix: kitAdset, budget: Number(kitBudget) || 5,
        mode: kitMode === "existing" ? "existing_adset" : kitMode, adsetId: kitAdsetId,
        adsets: kitAdsets.filter((a) => a.name.trim()).map((a) => ({ name: a.name.trim(), budget: Number(a.budget) || 5 })),
        ageMin: Number(kitAgeMin) || 18, ageMax: Number(kitAgeMax) || 65, countries: kitCountries, startTime: kitStartIso, items,
        autoPost: kitAutoPost,
      });
      if (j.ok) {
        const failed = (j.results ?? []).filter((r: { ok: boolean }) => !r.ok);
        // v447 · server trả danh sách việc còn phải chỉnh tay trong Ads Manager (nếu có) — hiện thẳng trong toast.
        const manual = (j.manual ?? []).length ? ` · Manual: ${(j.manual as string[]).join("; ")}` : "";
        flash(failed.length ? `⚠ Pushed ${j.created}/${j.total} ads — failed: ${failed.map((f: { adName: string; error?: string }) => `${f.adName} (${f.error})`).join("; ")}`.slice(0, 300) : `✓ Pushed ${j.created} ads to Meta (PAUSED)${manual}`.slice(0, 400), failed.length === 0);
        setAdsKitOpen(false); load();
      } else flash("✗ " + (j.error ?? "Push failed"), false);
    } catch (e) { flash("✗ " + String((e as Error)?.message ?? "Push failed"), false); }
    setKitBusy(false);
  };
  const kitExport = async () => {
    const list = rows.filter((r) => kitTexts[r.id]);
    if (!list.length || kitBusy) return;
    setKitBusy(true);
    try {
      try { localStorage.setItem("adskit.cfg", JSON.stringify({ c: kitCampaign, a: kitAdset, p: kitPrefix, m: kitMode, b: kitBudget, x: kitPixel, ci: kitCampId, ai: kitAdsetId, as: kitAdsets.map((x) => ({ n: x.name, b: x.budget })), g1: kitAgeMin, g2: kitAgeMax, co: kitCountries, st: kitStartTime })); } catch { /* ignore */ }
      const items = list.map((r, idx) => ({ id: r.id, adName: kitAdName(r.title, idx), primary: kitTexts[r.id].primary, headline: kitTexts[r.id].headline, imageUrl: kitImg[r.id] || "" }));
      const res = await fetch("/api/shopify-products/meta-bulk", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ campaign: kitCampaign, adset: kitAdset, items, mode: kitMode, budget: Number(kitBudget) || 5, pixel: kitPixel, campaignId: kitCampId, ageMin: Number(kitAgeMin) || 18, ageMax: Number(kitAgeMax) || 65, countries: kitCountries, startTime: kitStartIso }),
      });
      if (!res.ok) { const j = await res.json().catch(() => null); flash("✗ " + (j?.error ?? `Export failed (${res.status})`), false); setKitBusy(false); return; }
      const blob = await res.blob();
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `meta-ads-${new Date().toISOString().slice(0, 10)}.zip`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
      flash(`✓ Exported ${items.length} ads — products marked as ADS`, true);
      load();
    } catch (e) { flash("✗ " + String((e as Error)?.message ?? "Export failed"), false); }
    setKitBusy(false);
  };
  const [pinPerProduct, setPinPerProduct] = useState(1);
  const [pinPerFile, setPinPerFile] = useState(200);
  // v141 · Custom options — bộ ô cá nhân hoá RIÊNG của listing đang chọn (mô hình Etsy).
  // persOpen mở modal; persFields là bộ đang sửa; persEditing = đang mở 1 field ra sửa (chặn Save).
  const [persOpen, setPersOpen] = useState(false);
  const [persLoading, setPersLoading] = useState(false);
  const [persFields, setPersFields] = useState<PQ[]>([]);
  const [persEditing, setPersEditing] = useState(false);
  // v142: bộ Custom options đang sửa NGAY TRONG Edit listing (tách khỏi modal hàng loạt ở trên).
  const [edPers, setEdPers] = useState<PQ[]>([]);
  const [edPersEditing, setEdPersEditing] = useState(false);
  const [edPersOwn, setEdPersOwn] = useState(false);
  const [edPersTpl, setEdPersTpl] = useState("");
  const [persInfo, setPersInfo] = useState<{ title: string; source: "product" | "template" | "none"; templateName: string; count: number; withOwn: number }>({ title: "", source: "none", templateName: "", count: 0, withOwn: 0 });
  const [act, setAct] = useState<null | { key: ActKey; title: string; kind: "tags" | "collection" | "publication" | "template" | "replace" | "pushtpl" | "gprep" | "owner"; storeId: string; loading: boolean; items: { id: string; label: string }[] }>(null);
  const [tagInput, setTagInput] = useState("");
  // Hai lệnh gộp dùng checkbox chọn bước nào chạy; tags/collection/channels dùng công tắc Add↔Remove.
  const [parts, setParts] = useState<Record<string, boolean>>({});
  const [actMode, setActMode] = useState<"add" | "remove">("add");
  // Find & replace (More actions) — chuỗi nguyên văn, không regex.
  const [frFind, setFrFind] = useState("");
  const [frReplace, setFrReplace] = useState("");
  const [frField, setFrField] = useState<"body" | "title">("body");
  const [pickOne, setPickOne] = useState("");
  const [pickMany, setPickMany] = useState<Set<string>>(new Set());
  const confirm = useConfirm();
  const askPrompt = usePrompt();

  // v768 · mỗi thông báo có đồng hồ RIÊNG, thông báo mới huỷ đồng hồ của thông báo cũ. Trước đây đồng hồ cũ vẫn chạy và
  // xoá luôn thông báo mới: chuỗi "Saved. Pushing…" → "✓ Published" kéo dài gần 5 giây là kết quả vừa hiện đã biến mất.
  // Thông báo lỗi giữ 10 giây (thường dài, cần đọc), thông báo thường 5 giây như cũ.
  const flashTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flash = (text: string, ok = true) => {
    setMsg({ text, ok });
    if (flashTimer.current) clearTimeout(flashTimer.current);
    flashTimer.current = setTimeout(() => { flashTimer.current = null; setMsg(null); }, ok ? 5000 : 10000);
  };
  const load = async () => { setLoading(true); try { const j = await fetch("/api/shopify-products").then((r) => r.json()); if (j.ok) setRows(j.rows); } catch { /* noop */ } setLoading(false); };
  useEffect(() => { load(); }, []);
  // v769 · listing đang Active mà chưa có link storefront → tự đọc lại link từ Shopify (seller không có nút Sync).
  // Chỉ đọc; mỗi listing thử một lần cho mỗi lần mở trang, tối đa 10 listing mỗi lượt.
  const linkTried = useRef<Record<string, boolean>>({});
  useEffect(() => {
    const ids = rows.filter((r) => String(r.status).toUpperCase() === "ACTIVE" && !!r.gmcGroupId && !r.onlineStoreUrl && !linkTried.current[r.id]).slice(0, 10).map((r) => r.id);
    if (!ids.length) return;
    ids.forEach((id) => { linkTried.current[id] = true; });
    postJSON("/api/shopify-products/refresh-link", { ids })
      .then((j) => { if (j && j.ok && j.changed > 0) load(); })
      .catch(() => { /* đọc link là phụ — lỗi không chặn bảng */ });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows]);
  // v525 · Deep-link từ Meta Ads Center: /shopify-products?adskit=1&campaignId=..&campaign=..&adsetId=..&adset=..
  useEffect(() => {
    try {
      const q = new URLSearchParams(window.location.search);
      if (q.get("adskit") !== "1") return;
      // v544 · sel=<handle[,handle]> — tự TICK sẵn sản phẩm (và tự mở kit) khi rows tải xong.
      const selH = (q.get("sel") ?? "").trim().toLowerCase();
      if (selH) setPendingSel(selH.split(",").map((x) => x.trim()).filter(Boolean));
      // v528 · ＋ New campaign từ Ads Center: kit ở chế độ tạo campaign MỚI (không dính cfg cũ).
      if (q.get("newcamp") === "1") {
        setKitCampId(""); setKitAdsetId(""); setKitCampaign("");
        setKitLinked(true);
        flash("🎯 NEW CAMPAIGN mode — select products, open \"🎯 Meta Ads Kit…\" in bulk actions, name the campaign, pick a Structure, then Push", true);
        return;
      }
      const ci = (q.get("campaignId") ?? "").replace(/\D/g, "");
      if (ci) setKitCampId(ci);
      if (q.get("campaign")) setKitCampaign(String(q.get("campaign")));
      const asid = (q.get("adsetId") ?? "").replace(/\D/g, "");
      if (asid) { setKitAdsetId(asid); setKitMode("existing"); if (q.get("adset")) setKitAdset(String(q.get("adset"))); }
      if (ci || asid) { setKitLinked(true); flash(`🎯 Meta Ads Kit is pre-targeted to ${asid ? "AD SET #" + asid : "campaign #" + ci} — select products then open "🎯 Meta Ads Kit…" in bulk actions`, true); }
    } catch { /* ignore */ }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // v544 · sel=<handle> từ Ads Center (⧉ trên ad) — rows tải xong thì tick sẵn sản phẩm + TỰ MỞ kit.
  const [pendingSel, setPendingSel] = useState<string[]>([]);
  const [autoKit, setAutoKit] = useState(false);
  useEffect(() => {
    if (!pendingSel.length || !rows.length) return;
    const ids = rows.filter((x) => pendingSel.includes((x.handle ?? "").toLowerCase())).map((x) => x.id);
    if (ids.length) { setSel(new Set(ids)); setAutoKit(true); }
    else flash("✗ No product matched this ad — please select it manually", false);
    setPendingSel([]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, pendingSel]);
  useEffect(() => {
    if (autoKit && sel.size) { setAutoKit(false); runAction("ads_kit"); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoKit, sel]);
  // v537 · Deep-link từ Meta Ads Center: /shopify-products?edit=<handle> → lọc + tự mở form edit đúng listing.
  const [pendingEdit, setPendingEdit] = useState("");
  useEffect(() => {
    try {
      const q = new URLSearchParams(window.location.search);
      const h = (q.get("edit") ?? "").trim();
      if (h) { setPendingEdit(h.toLowerCase()); setKw(h); }
    } catch { /* ignore */ }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (!pendingEdit || !rows.length) return;
    const r = rows.find((x) => (x.handle ?? "").toLowerCase() === pendingEdit)
      ?? rows.find((x) => (x.handle ?? "").toLowerCase().includes(pendingEdit));
    if (r) { setPendingEdit(""); openEdit(r.id); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, pendingEdit]);
  useEffect(() => {
    try { const s = window.localStorage.getItem("shopifyAiModel"); if (s) setAiModel(s); } catch { /* ignore */ }
    fetch("/api/books/models?type=text").then((r) => r.json()).then((j) => { if (Array.isArray(j?.models)) setAiModels(j.models); }).catch(() => { /* offline */ });
    fetch("/api/books/models?type=vision").then((r) => r.json()).then((j) => {
      if (Array.isArray(j?.models)) setVisionIds(new Set((j.models as { id: string }[]).map((m) => m.id)));
    }).catch(() => { /* offline */ });
  }, []);
  const chooseModel = (m: string) => { setAiModel(m); try { window.localStorage.setItem("shopifyAiModel", m); } catch { /* ignore */ } };

  // v548 · lọc theo seller THẬT của từng LISTING (store share nhiều seller): seller nguồn Etsy của
  // listing (badge cam) → fallback seller của store. Trước đây lọc theo chủ STORE nên store chung vô dụng.
  const sellerOptions = useMemo(() => Array.from(new Set(rows.map((r) => (r.creatorName || r.etsyListing?.seller || r.sellerName || "").trim()).filter(Boolean))).sort(), [rows]);
  const showSellerFilter = sellerOptions.length > 1 || sellers.length > 1;
  const storesForFilter = stores;
  // Danh sách giá trị distinct cho 3 filter (theo store đang lọc nếu có)
  // v601 · sellerFilter "__noowner__" = listing CHƯA CÓ CHỦ THẬT: created_by trống VÀ không
  // thừa kế chủ từ listing Etsy liên kết (v622 fix lọt listing có chủ qua link Etsy).
  // v623 · KHÔNG tính sellerName (seller của store) vào check này — đó chỉ là fallback hiển thị,
  // sản phẩm nào cũng thuộc 1 store nên tính vào là "No owner" luôn = 0 (bug v622).
  const sellerMatch = useCallback((r: Row) => {
    if (!sellerFilter) return true;
    if (sellerFilter === "__noowner__") return !(r.creatorName || r.etsyListing?.seller || "").trim();
    return (r.creatorName || r.etsyListing?.seller || r.sellerName || "").trim() === sellerFilter;
  }, [sellerFilter]);
  const scopeRows = useMemo(() => rows.filter((r) => (!storeFilter || r.storeId === storeFilter) && sellerMatch(r)), [rows, storeFilter, sellerMatch]);
  const typeOptions = useMemo(() => Array.from(new Set(scopeRows.map((r) => r.productType).filter(Boolean))).sort(), [scopeRows]);
  const categoryOptions = useMemo(() => Array.from(new Set(scopeRows.map((r) => r.categoryName).filter(Boolean))).sort(), [scopeRows]);
  const collectionOptions = useMemo(() => Array.from(new Set(scopeRows.flatMap((r) => r.collectionTitles ?? []).filter(Boolean))).sort(), [scopeRows]);
  const statusOptions = useMemo(() => Array.from(new Set(scopeRows.map((r) => (r.status || "").toUpperCase()).filter(Boolean))).sort(), [scopeRows]);
  const filtered = useMemo(() => rows.filter((r) =>
    sellerMatch(r) &&
    (!storeFilter || r.storeId === storeFilter) &&
    (!typeFilter || (typeFilter === "__none__" ? !(r.productType ?? "").trim() : r.productType === typeFilter)) &&
    (!categoryFilter || (categoryFilter === "__none__" ? !(r.categoryName ?? "").trim() : r.categoryName === categoryFilter)) &&
    (!collectionFilter || (collectionFilter === "__none__" ? !(r.collectionTitles ?? []).length : (r.collectionTitles ?? []).includes(collectionFilter))) &&
    (!statusFilter || (r.status || "").toUpperCase() === statusFilter) &&
    (!aiFilter || (aiFilter === "todo" ? !r.aiAt : aiFilter === "done" ? !!r.aiAt : aiFilter === "stale" ? (!r.aiAt || Date.now() - +new Date(r.aiAt) > 24 * 3600_000) : !!r.aiAt && r.dirty)) &&
    (!feedFilter || (feedFilter === "done" ? feedOk(r) : feedFilter === "stale" ? (!!r.feedAt && !!r.aiAt && new Date(r.feedAt) < new Date(r.aiAt)) : !feedOk(r))) &&
    (!prepFilter || (prepFilter === "sku" ? r.skuDone < r.skuTotal : prepFilter === "alt" ? r.altDone < r.altTotal : r.skuDone >= r.skuTotal && r.altDone >= r.altTotal)) &&
    (!riskFilter || (riskFilter === "unchecked" ? !r.policyRisk : r.policyRisk === riskFilter)) &&
    (!videoFilter || (videoFilter === "has" ? r.videoCode != null : r.videoCode == null)) &&
    (!adsFilter || (adsFilter === "ran" ? !!r.adsAt : !r.adsAt)) &&
    (!pidFilter || r.id === pidFilter) &&
    (!kw.trim() || (r.title + " " + (r.handle ?? "") + " " + (r.id ?? "")).toLowerCase().includes(kw.trim().toLowerCase()))
  ), [rows, kw, sellerMatch, storeFilter, typeFilter, categoryFilter, collectionFilter, statusFilter, aiFilter, feedFilter, prepFilter, riskFilter, videoFilter, adsFilter, pidFilter, stores]);
  // v381 · Sắp xếp theo SỐ ĐƠN giảm dần khi bật (top seller → tối ưu trước). Tắt → giữ thứ tự server.
  const sorted = useMemo(() => sortEtsy ? [...filtered].sort((a, b) => (b.etsyOrders ?? 0) - (a.etsyOrders ?? 0)) : sortOrders ? [...filtered].sort((a, b) => (b.orders ?? 0) - (a.orders ?? 0)) : filtered, [filtered, sortOrders, sortEtsy]);
  const totalPages = Math.max(1, Math.ceil(sorted.length / pageSize));
  useEffect(() => { setPage(1); }, [kw, sellerFilter, storeFilter, typeFilter, categoryFilter, collectionFilter, statusFilter, aiFilter, feedFilter, prepFilter, riskFilter, videoFilter, adsFilter, sortOrders, sortEtsy, pageSize]);
  const pageC = Math.min(page, totalPages);
  const paged = useMemo(() => sorted.slice((pageC - 1) * pageSize, pageC * pageSize), [sorted, pageC, pageSize]);
  // Trong danh sách đang chọn: đã chạy AI (selDone), chưa chạy (selTodo), đã sửa chưa Push (selDirty).
  const selDone = useMemo(() => rows.filter((r) => sel.has(r.id) && r.aiAt).length, [rows, sel]);
  const selTodo = useMemo(() => rows.filter((r) => sel.has(r.id) && !r.aiAt).length, [rows, sel]);
  const selDirty = useMemo(() => rows.filter((r) => sel.has(r.id) && r.dirty).length, [rows, sel]);
  // v749 · với admin nhiều store, store đang xem là NGỮ CẢNH chứ không phải bộ lọc → không tính vào "Clear filters".
  const anyFilter = !!(kw.trim() || sellerFilter || (!storeCtx && storeFilter) || typeFilter || categoryFilter || collectionFilter || statusFilter || aiFilter || feedFilter || prepFilter || riskFilter || videoFilter || adsFilter || pidFilter);
  const clearFilters = () => { setKw(""); setSellerFilter(""); if (!storeCtx) setStoreFilter(""); setTypeFilter(""); setCollectionFilter(""); setCategoryFilter(""); setStatusFilter(""); setAiFilter(""); setFeedFilter(""); setPrepFilter(""); setRiskFilter(""); setVideoFilter(""); setPidFilter(""); };
  const allChecked = paged.length > 0 && paged.every((r) => sel.has(r.id));
  const toggleAll = () => { const n = new Set(sel); if (allChecked) paged.forEach((r) => n.delete(r.id)); else paged.forEach((r) => n.add(r.id)); setSel(n); };
  const toggle = (id: string) => { const n = new Set(sel); n.has(id) ? n.delete(id) : n.add(id); setSel(n); };

  const doSync = async () => {
    if (!stores.length) return flash("✗ No Shopify store yet — add a store + API credentials in Stores first", false);
    // v749 · Sync đúng store đang xem; đang để "All stores" thì bắt chọn 1 store (không đoán).
    const syncStore = storeFilter || (stores.length === 1 ? stores[0].id : "");
    if (!syncStore) return flash("✗ Pick one store (top right) before syncing", false);
    setBusy(true);
    try {
      const j = await postJSON("/api/shopify-products/sync", { storeId: syncStore });
      if (j.ok) { flash(`✓ Synced ${j.store}: ${j.total} products (+${j.created} new · ${j.updated} updated${j.skippedDirty ? ` · ${j.skippedDirty} kept local edits` : ""})`); load(); }
      else flash("✗ " + (j.error ?? "Sync failed") + (/read_products|scope/i.test(j.error ?? "") ? "" : ""), false);
    } catch (e) { flash("✗ " + String((e as Error)?.message ?? "Network error"), false); }
    setBusy(false);
  };
  // v756 · New product — mở hộp tạo; đổi store thì nạp lại template của store đó.
  const loadNewTpls = async (storeId: string) => {
    setNewTpls([]); setNewTplsLoading(true);
    try {
      const j = await fetch(`/api/shopify-templates?storeId=${storeId}`).then((r) => r.json());
      const list = (j.ok && Array.isArray(j.templates) ? j.templates : []).map((t: { id: string; name: string }) => ({ id: String(t.id), name: String(t.name) }));
      setNewTpls(list);
    } catch { /* offline — vẫn tạo được không cần template */ }
    setNewTplsLoading(false);
  };
  const openNew = () => {
    if (!stores.length) return flash("✗ No Shopify store available to you", false);
    const sid = (storeFilter && stores.some((st) => st.id === storeFilter)) ? storeFilter : stores[0].id;
    setNewP({ storeId: sid, templateId: "none", title: "", description: "", tags: "", price: "", productType: "", opts: [{ name: "", values: "" }], priceBy: "", priceMap: {}, images: [] });
    loadNewTpls(sid);
  };
  // v761 · các dòng option đã gõ đủ tên + giá trị, và số variant chúng tạo ra (server chặn > 100).
  const newOptRows = (newP ? newP.opts : []).map((o) => {
    const seen: Record<string, boolean> = {};
    const values = o.values.split(",").map((v) => v.replace(/\s+/g, " ").trim()).filter((v) => { const k = v.toLowerCase(); if (!v || seen[k]) return false; seen[k] = true; return true; });
    return { name: o.name.replace(/\s+/g, " ").trim(), values };
  }).filter((o) => o.name && o.values.length);
  const newVariantCount = newOptRows.reduce((n, o) => n * o.values.length, 1);
  // v762 · option đang dùng để đặt giá riêng (đổi tên / xoá option đó thì tự về "một giá cho tất cả").
  const newPriceRow = (newP && newP.priceBy ? newOptRows.filter((o) => o.name.toLowerCase() === newP.priceBy.toLowerCase())[0] : undefined) ?? null;
  const newPrices: Record<string, string> = {};
  if (newP && newPriceRow) for (let i = 0; i < newPriceRow.values.length; i++) { const pv = (newP.priceMap[newPriceRow.values[i].toLowerCase()] ?? "").trim(); if (pv) newPrices[newPriceRow.values[i]] = pv; }
  // v769 · ảnh ngay trong hộp New product — cùng API tải ảnh với màn Edit. Có ảnh + giá là bấm Publish được luôn.
  const uploadNewImgs = async (files: FileList | File[] | null | undefined) => {
    const list = (files ? Array.from(files) : []).filter((f) => f && f.type.startsWith("image/"));
    if (!list.length) return;
    setNewUp((n) => n + list.length);
    let failed = 0;
    for (const file of list) {
      try {
        const fd = new FormData(); fd.append("file", file);
        const j = await fetch("/api/product-image/upload", { method: "POST", body: fd }).then((r) => r.json());
        if (j.ok && j.url) setNewP((p) => (p && p.images.length < 20 && p.images.indexOf(String(j.url)) < 0 ? { ...p, images: [...p.images, String(j.url)] } : p));
        else failed++;
      } catch { failed++; }
      setNewUp((n) => Math.max(0, n - 1));
    }
    if (failed) flash(`✗ ${failed} photo${failed > 1 ? "s" : ""} could not be uploaded`, false);
  };
  // Thiếu gì để Publish ngay từ hộp tạo (bản nháp thì chỉ cần title).
  const newPubMissing: string[] = [];
  if (newP) {
    const noTplNow = !newP.templateId || newP.templateId === "none";
    if (!newP.title.trim()) newPubMissing.push("a title");
    if (!newP.images.length) newPubMissing.push("at least one photo");
    if (noTplNow) {
      const base = parseFloat(newP.price.replace(/[$\s]/g, "").replace(",", "."));
      const allPriced = !!newPriceRow && newPriceRow.values.every((v) => parseFloat(String(newPrices[v] ?? "").replace(",", ".")) > 0);
      if (!(base > 0) && !allPriced) newPubMissing.push("a price");
    }
  }
  // publish = true: tạo → Push lên Shopify → bật Active (đăng mọi kênh bán + lấy link) trong một lần bấm.
  const createProduct = async (publish = false) => {
    if (!newP) return;
    const title = newP.title.replace(/\s+/g, " ").trim();
    if (!title) return flash("✗ Title is required", false);
    const noTpl = !newP.templateId || newP.templateId === "none";
    if (noTpl && newVariantCount > 100) return flash(`✗ These options make ${newVariantCount} variants — up to 100 per listing. Remove some values.`, false);
    if (publish && newPubMissing.length) return flash("✗ To publish now, add " + newPubMissing.join(", "), false);
    setBusy(true);
    try {
      const j = await postJSON("/api/shopify-products/create", {
        storeId: newP.storeId, title, templateId: noTpl ? "" : newP.templateId,
        description: newP.description, tags: newP.tags, images: newP.images,
        ...(noTpl ? { price: newP.price, options: newOptRows, productType: newP.productType } : {}),
        ...(noTpl && newPriceRow && Object.keys(newPrices).length ? { priceBy: newPriceRow.name, prices: newPrices } : {}),
      });
      if (!(j.ok && j.id)) { flash("✗ " + (j.error ?? "Create failed"), false); setBusy(false); return; }
      const id = String(j.id);
      setNewP(null);
      if (!publish) {
        flash(newP.images.length ? "✓ Draft created — check prices and options, then Publish or Save draft" : "✓ Draft created — add photos and check prices, then Publish or Save draft");
        load();
        openEdit(id);
        setBusy(false);
        return;
      }
      flash("Created. Pushing to Shopify…");
      const pj = await postJSON("/api/shopify-products/push", { ids: [id] });
      const pr = ((pj.results ?? []) as { ok: boolean; error?: string }[])[0];
      if (!pr || !pr.ok) {
        flash("✗ Saved as a draft, but not published — the push failed: " + (pr?.error ?? pj.error ?? "unknown error"), false);
        await load(); openEdit(id); setBusy(false); return;
      }
      const pushWarn = String(pr.error ?? "").replace(/^partial:\s*/, "");
      flash("Pushed. Activating…");
      const sj = await postJSON("/api/shopify-products/set-status", { ids: [id], status: "ACTIVE" });
      const one = ((sj.results ?? []) as { ok: boolean; error?: string; url?: string | null }[])[0];
      if (one && one.ok) flash(`${pushWarn ? "⚠" : "✓"} Published — the listing is Active${one.url ? " · its link is on the row (link icon)" : ""}${one.error ? " · " + one.error : ""}${pushWarn ? " · " + pushWarn : ""}`, !pushWarn);
      else { flash("✗ Pushed to Shopify as a draft, but not activated: " + (one?.error ?? sj.error ?? "unknown error"), false); await load(); openEdit(id); setBusy(false); return; }
      await load();
    } catch (e) { flash("✗ " + String((e as Error)?.message ?? "Network error"), false); load(); }
    setBusy(false);
  };
  // v763 · SELLER tự bật Active / đưa về Draft. Bật Active: bản nháp chưa lên Shopify hoặc còn sửa chưa Push thì Push trước,
  // rồi server soi policy (có thể mất tới ~1 phút) và bật. Lỗi ở bước nào báo đúng bước đó.
  const setListingStatus = async (r: Row, status: "ACTIVE" | "DRAFT") => {
    const yes = await confirm(status === "ACTIVE"
      ? { title: "Set Active", message: `"${r.title}" will be visible to customers on ${r.storeName ?? "the store"}. ${isAdmin ? "It is pushed to Shopify first if it has changes that are not there yet." : "It is pushed to Shopify first if needed."} It goes on every sales channel of the store.`, confirmText: "Set Active" }
      : { title: "Set Draft", message: `"${r.title}" will be hidden from customers on ${r.storeName ?? "the store"}. You can set it Active again later.`, confirmText: "Set Draft" });
    if (!yes) return;
    // v765 · admin cũng dùng nút này: listing bị AI policy gắn HIGH thì hỏi lại đúng như lúc Push (admin quyết định cuối).
    let override = false;
    if (isAdmin && status === "ACTIVE") { const ov = await confirmPolicy([r.id]); if (ov === null) return; override = ov; }
    setBusy(true);
    try {
      if (status === "ACTIVE" && (!r.gmcGroupId || r.dirty)) {
        flash("Pushing to Shopify first…");
        const pj = await postJSON("/api/shopify-products/push", { ids: [r.id], override });
        const pr = ((pj.results ?? []) as { ok: boolean; error?: string }[])[0];
        if (!pr || !pr.ok) { flash("✗ Not activated — the push failed: " + (pr?.error ?? pj.error ?? "unknown error"), false); await load(); setBusy(false); return; }
      }
      if (status === "ACTIVE") flash("Activating…");
      const j = await postJSON("/api/shopify-products/set-status", { ids: [r.id], status });
      const one = ((j.results ?? []) as { ok: boolean; error?: string; url?: string | null }[])[0];
      if (one && one.ok) flash(status === "ACTIVE" ? `✓ Active${one.url ? " — use the link icon to copy its link" : ""}${one.error ? " · " + one.error : ""}` : "✓ Set to Draft");
      else flash("✗ " + (one?.error ?? j.error ?? "Could not change the status"), false);
    } catch (e) { flash("✗ " + String((e as Error)?.message ?? "Network error"), false); }
    await load();
    setBusy(false);
  };
  // v765 · listing ĐANG Active mà FUSION chưa có link storefront (bật Active bằng More actions cũ, hoặc sản phẩm chỉ nằm
  // trên kênh Shop): đăng lên mọi kênh bán của store (v766) rồi đọc lại link. Không Push, không đổi nội dung.
  const fetchStoreLink = async (r: Row) => {
    setBusy(true);
    try {
      flash("Reading the store link…");
      const j = await postJSON("/api/shopify-products/set-status", { ids: [r.id], status: "ACTIVE" });
      const one = ((j.results ?? []) as { ok: boolean; error?: string; url?: string | null }[])[0];
      if (one && one.ok && one.url) flash("✓ Store link ready — use the link icon to copy it");
      else flash("✗ " + (one?.error ?? j.error ?? "This product has no store link yet"), false);
    } catch (e) { flash("✗ " + String((e as Error)?.message ?? "Network error"), false); }
    await load();
    setBusy(false);
  };
  // v761 · Copy link sản phẩm trên storefront — seller dán vào bài đăng. Chỉ có khi listing đang hiện với khách.
  const copyProductLink = async (url: string) => {
    let done = false;
    try { if (navigator.clipboard && navigator.clipboard.writeText) { await navigator.clipboard.writeText(url); done = true; } } catch { done = false; }
    if (!done) {
      try {
        const ta = document.createElement("textarea");
        ta.value = url; ta.setAttribute("readonly", ""); ta.style.position = "fixed"; ta.style.opacity = "0";
        document.body.appendChild(ta); ta.select(); done = document.execCommand("copy"); document.body.removeChild(ta);
      } catch { done = false; }
    }
    flash(done ? `✓ Product link copied: ${url}` : `✗ Could not copy — the link is ${url}`, done);
  };
  // v761 · COPY LISTING — mặc định cùng store với title "Copy of …"; đổi sang store khác thì giữ nguyên title gốc.
  const openCopy = (r: Row) => {
    setCopyP({ id: r.id, srcTitle: r.title, srcStoreId: r.storeId, title: ("Copy of " + r.title).slice(0, 255), storeId: stores.some((st) => st.id === r.storeId) ? r.storeId : (stores[0]?.id ?? r.storeId), images: true });
  };
  const doCopy = async () => {
    if (!copyP) return;
    const title = copyP.title.replace(/\s+/g, " ").trim();
    if (!title) return flash("✗ Title is required", false);
    setBusy(true);
    try {
      const j = await postJSON("/api/shopify-products/duplicate", { id: copyP.id, title, storeId: copyP.storeId, images: copyP.images });
      if (j.ok && j.id) {
        setCopyP(null);
        flash(`✓ Copied to ${j.store} as a draft${j.skusCleared ? ` · ${j.skusCleared} SKU(s) left empty for the new product` : ""} — change photos and title, then Save and Push`);
        load();
        if (j.sameStore || !storeFilter || storeFilter === copyP.storeId) openEdit(String(j.id));
      } else flash("✗ " + (j.error ?? "Copy failed"), false);
    } catch (e) { flash("✗ " + String((e as Error)?.message ?? "Network error"), false); }
    setBusy(false);
  };
  // v765 · variants lúc mở màn Edit — sửa Options xong gõ lại đúng giá trị cũ thì variant gốc (id Shopify, giá, SKU) quay về.
  const origVariants = useRef<Variant[]>([]);
  const [editFix, setEditFix] = useState("");
  // v765 · bỏ bản sửa đang lưu trong FUSION, nạp lại listing từ Shopify (khi bản local hỏng: mất ID variant, giá bị đổi nhầm…).
  const reloadFromShopify = async () => {
    if (!edit || !edit.shopifyProductId) return;
    const yes = await confirm({ title: "Reload from Shopify", message: `Discard the edits saved in FUSION for "${edit.title}" and load the product again from Shopify?\n\nTitle, description, options, variants, prices and photos will be replaced by what is on Shopify now. Custom options and the Google feed text are kept.`, confirmText: "Reload", danger: true });
    if (!yes) return;
    setBusy(true);
    try {
      const j = await postJSON("/api/shopify-products/reload", { id: edit.id });
      if (j.ok) { flash("✓ Reloaded from Shopify"); const id = edit.id; await load(); await openEdit(id); }
      else flash("✗ " + (j.error ?? "Reload failed"), false);
    } catch (e) { flash("✗ " + String((e as Error)?.message ?? "Network error"), false); }
    setBusy(false);
  };
  const openEdit = async (id: string) => {
    setEditId(id); setEdit(null); setEditLoading(true);
    setEdPers([]); setEdPersOwn(false); setEdPersEditing(false); setEdPersTpl("");
    setEdVids([]); loadEdVids(id); // v690 · chạy nền — block Video hiện danh sách khi về
    try {
      const j = await fetch(`/api/shopify-products?id=${id}`).then((r) => r.json());
      if (j.ok) {
        // v765 · bản nháp có variant THIẾU giá trị của một option (vd Options = Size + Material nhưng variant chỉ mang
        // Material) → khớp lại ngay khi mở, cùng luật với lúc Push, và nói rõ đã làm gì để người dùng xem lại giá.
        const prod = j.product as Detail;
        let fixMsg = "";
        const fx = repairVariants(prod.options, prod.variants);
        if (!fx.problems.length && fx.fills.length && fx.options.length) {
          prod.options = fx.options.map((o, i) => ({ name: o.name, position: i + 1, values: o.values.map((x) => x.name) }));
          prod.variants = prod.variants.map((v, i) => {
            const sel = (fx.optionValues[i] ?? []).map((x) => ({ name: x.optionName, value: x.name }));
            return { ...v, selectedOptions: sel, title: sel.map((x) => x.value).join(" / ") || v.title };
          });
          fixMsg = `Variants were missing ${fx.fills.map((f) => f.option).join(", ")} — FUSION matched them to the options${repairNote(fx.fills) ? " by their order" : ""}. Check each price, then save.`;
        }
        origVariants.current = prod.variants.map((v) => ({ ...v }));
        setEditFix(fixMsg);
        setEdit(prod);
      }
      else { flash("✗ " + (j.error ?? "Load failed"), false); setEditId(null); setEditLoading(false); return; }
      // v142: nạp bộ Custom options ĐANG áp cho listing (bộ riêng nếu có, không thì của template)
      // để mở Edit là thấy ngay, không phải đi vòng qua action hàng loạt.
      const p = await postJSON("/api/shopify-products/personalization", { action: "read", ids: [id] });
      if (p.ok) { setEdPers(toPQ(p.fields)); setEdPersOwn(p.source === "product"); setEdPersTpl(String(p.templateName ?? "")); }
    }
    catch (e) { flash("✗ " + String((e as Error)?.message ?? "Network error"), false); setEditId(null); }
    setEditLoading(false);
  };
  // Save = tự đẩy lên Shopify luôn (không còn bước Push riêng).
  // v765 · publish = true: nút PUBLISH trong màn Edit — Lưu → Push lên Shopify (tạo mới nếu chưa có) → bật Active, một lần bấm.
  // Seller vẫn qua các cổng của /set-status (có ảnh, giá > 0, AI policy check); lỗi ở bước nào báo đúng bước đó và
  // bản đã lưu / đã push vẫn giữ nguyên.
  const saveEdit = async (publish = false) => {
    if (!edit) return;
    setBusy(true);
    try {
      const p = await fetch("/api/shopify-products", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({
        id: edit.id, title: edit.title, bodyHtml: edit.bodyHtml, tags: edit.tags, status: edit.status,
        vendor: edit.vendor, productType: edit.productType,
        // v765 · lưu options ĐÃ chuẩn hoá (tên cắt khoảng trắng, bỏ dòng gõ dở) — cùng bộ mà variants được dựng từ đó.
        options: completeOptions(edit.options).map((o, i) => ({ name: o.name, position: i + 1, values: o.values })),
        variants: edit.variants, images: edit.images,
        seoTitle: edit.seoTitle, seoDescription: edit.seoDescription,
      }) }).then((r) => r.json());
      if (!p.ok) { flash("✗ " + (p.error ?? "Save failed"), false); setBusy(false); return; }
      // v385 · GỘP 2 nút Save riêng vào Save chính: Custom options (push metafield) + Feed copy (Merchant).
      // Chạy sau bước lưu field sản phẩm; lỗi extras KHÔNG chặn kết quả Save chính.
      const persProblem = pqProblem(edPers);
      const persWarn = persProblem ? ` · custom options CHƯA lưu: ${persProblem}` : "";
      const saveExtras = async (pushMeta: boolean) => {
        try {
          if (!persProblem) {
            await postJSON("/api/shopify-products/personalization", { action: "save", ids: [edit.id], fields: edPers });
            if (pushMeta) await postJSON("/api/shopify-products/push-personalization", { ids: [edit.id] });
          }
          await postJSON("/api/shopify-products/feed-save", { id: edit.id, feedTitle: edit.feedTitle ?? "", feedDescription: edit.feedDescription ?? "" });
        } catch { /* extras lỗi không chặn Save chính */ }
      };
      if (publish) {
        const ovP = await confirmPolicy([edit.id]);
        if (ovP === null) { await saveExtras(false); flash("✓ Saved — not published (HIGH policy risk)" + persWarn); setEditId(null); setBusy(false); load(); return; }
        await saveExtras(false);
        flash("Saved. Pushing to Shopify…");
        const pj = await postJSON("/api/shopify-products/push", { ids: [edit.id], override: ovP });
        const pr = ((pj.results ?? []) as { ok: boolean; error?: string }[])[0];
        if (!pr || !pr.ok) { flash("✗ Saved, but not published — the push failed: " + (pr?.error ?? pj.error ?? "unknown error") + persWarn, false); setEditId(null); setBusy(false); load(); return; }
        const pushWarn = String(pr.error ?? "").replace(/^partial:\s*/, "");
        if (!persProblem) { try { await postJSON("/api/shopify-products/push-personalization", { ids: [edit.id] }); } catch { /* đẩy lại được ở lần Save sau */ } }
        flash("Pushed. Activating…");
        const sj = await postJSON("/api/shopify-products/set-status", { ids: [edit.id], status: "ACTIVE" });
        const one = ((sj.results ?? []) as { ok: boolean; error?: string; url?: string | null }[])[0];
        if (one && one.ok) flash(`${pushWarn ? "⚠" : "✓"} Published — the listing is Active${one.error ? " · " + one.error : ""}${pushWarn ? " · " + pushWarn : ""}` + persWarn, !pushWarn);
        else flash("✗ Saved and pushed as a draft, but not activated: " + (one?.error ?? sj.error ?? "unknown error") + persWarn, false);
        setEditId(null); setBusy(false); load(); return;
      }
      // v172: bản NHÁP stage từ Etsy (chưa có Shopify ID) — Save chỉ lưu local, KHÔNG tự tạo trên Shopify.
      if (!edit.shopifyProductId) { await saveExtras(false); flash("✓ Draft saved — hit Push to Shopify when it's ready" + persWarn); setEditId(null); setBusy(false); load(); return; }
      // v206 · HIGH risk: xác nhận trước khi đẩy (admin bỏ qua được). Huỷ ⇒ giữ bản lưu local, không push.
      const ov = await confirmPolicy([edit.id]);
      if (ov === null) { await saveExtras(false); flash("✓ Saved locally — not pushed (HIGH policy risk not overridden)" + persWarn); setEditId(null); setBusy(false); load(); return; }
      const j = await postJSON("/api/shopify-products/push", { ids: [edit.id], override: ov });
      await saveExtras(true);
      if (j.ok || j.pushed) {
        // v540 · partial (vd ảnh Shopify tải thất bại) — báo rõ thay vì im lặng.
        const pw = String((j.results ?? [])[0]?.error ?? "");
        flash(pw ? `⚠ Saved & pushed, but: ${pw.replace(/^partial:\s*/, "")}` + persWarn : "✓ Saved & updated on Shopify (incl. custom options + feed)" + persWarn, !pw);
        setEditId(null); load();
      }
      else { const err = (j.results ?? [])[0]?.error ?? j.error ?? "push failed"; flash("✗ Saved locally but Shopify update failed: " + err + (/write_products|scope|access/i.test(String(err)) ? " — add scope write_products + reinstall app" : ""), false); setEditId(null); load(); }
    } catch (e) { flash("✗ " + String((e as Error)?.message ?? "Network error"), false); }
    setBusy(false);
  };
  // v119: feed copy lưu ĐƯỜNG RIÊNG. Không dùng PATCH /api/shopify-products vì route đó luôn set
  // dirty:true và saveEdit đẩy thẳng lên Shopify — 2 field feed không bao giờ lên Shopify, đẩy là vô ích.
  const saveFeed = async () => {
    if (!edit) return;
    setBusy(true);
    try {
      const j = await postJSON("/api/shopify-products/feed-save", { id: edit.id, feedTitle: edit.feedTitle ?? "", feedDescription: edit.feedDescription ?? "" });
      if (j.ok) { flash("✓ Feed copy saved" + (j.warn ? " — " + j.warn : "")); load(); }
      else flash("✗ " + (j.error ?? "Save failed"), false);
    } catch (e) { flash("✗ " + String((e as Error)?.message ?? "Network error"), false); }
    setBusy(false);
  };
  // v286 · Đẩy listing sang Manage Products AMAZON (stage — như flow Etsy → Shopify).
  // v297 · PHẢI CHỌN TEMPLATE trước khi push — mở modal chọn, template gán cứng vào bản ghi mới.
  const [amzPushOpen, setAmzPushOpen] = useState(false);
  const [amzTpls, setAmzTpls] = useState<{ id: string; name: string; productType: string | null }[]>([]);
  const [amzTplPick, setAmzTplPick] = useState("");
  const pushToAmazon = async (ids: string[]) => {
    if (!ids.length) return;
    try {
      const j = await fetch("/api/amazon-templates").then((r) => r.json());
      if (j.ok) { setAmzTpls(j.templates); if (!amzTplPick && j.templates[0]) setAmzTplPick(j.templates[0].id); }
    } catch { /* offline */ }
    setAmzPushOpen(true);
  };
  const doPushAmazon = async () => {
    const ids = Array.from(sel);
    if (!ids.length) return;
    setAmzPushOpen(false); setBusy(true);
    try {
      const j = await postJSON("/api/amazon-products", { ids, templateId: amzTplPick || undefined });
      if (j.ok) { flash(`✓ Pushed ${j.created} to Amazon${j.skipped ? ` · ${j.skipped} already there` : ""}`); load(); }
      else flash("✗ " + (j.error ?? "Push failed"), false);
    } catch (e) { flash("✗ " + String((e as Error)?.message ?? "Network error"), false); }
    setBusy(false);
  };
  // v223 · Gắn/gỡ video vào listing bằng #Video ID (dán từ Video Library). Không đụng nội dung Shopify.
  // v690 · codeOverride: gắn thẳng 1 video trong danh sách "Other videos" làm video listing (nút ★ Use).
  const setVideo = async (clear = false, codeOverride?: string) => {
    if (!edit) return;
    setBusy(true);
    try {
      const j = await postJSON("/api/shopify-products/set-video", { id: edit.id, videoCode: clear ? "" : (codeOverride ?? vidCode) });
      if (j.ok) {
        if (j.cleared) { setEdit({ ...edit, videoCode: null, videoTitle: null, videoThumbUrl: null, videoPublicUrl: null }); flash("✓ Video removed"); }
        else {
          setEdit({ ...edit, videoCode: j.video.code, videoTitle: j.video.title, videoThumbUrl: j.video.thumbUrl, videoPublicUrl: j.video.publicUrl ?? null });
          if (j.push?.ok) flash(`✓ Attached + pushed video #${j.video.code} — Shopify is processing, appears in a few minutes.`);
          else if (j.push && !j.push.ok) flash(`✓ Attached video #${j.video.code} — but Shopify push failed: ${j.push.error}`, false);
          else flash(`✓ Attached video #${j.video.code}`);
        }
        setVidCode(""); load();
      } else flash("✗ " + (j.error ?? "failed"), false);
    } catch (e) { flash("✗ " + String((e as Error)?.message ?? "Network error"), false); }
    setBusy(false);
  };
  // v677 · UPLOAD video thẳng trên listing: PUT trực tiếp browser → R2 (URL ký sẵn, không dính giới hạn
  // body 4.5MB của Vercel) → bắt thumbnail frame đầu bằng canvas → tạo bản ghi Video Library + gắn luôn.
  // v680 · adsOnly=true: listing đã có video chính — video upload thêm CHỈ vào Video Library để
  // chạy ads (hiện trong Meta Ads kit), không gắn vào listing, không đụng mô tả.
  const uploadVideoFile = async (file: File | null, adsOnly = false) => {
    if (!file || !edit || busy) return;
    if (!/^video\//.test(file.type)) { flash("✗ Pick a video file (mp4/mov)", false); return; }
    setBusy(true);
    try {
      const t = await postJSON("/api/videos/upload-url", { filename: file.name, contentType: file.type || "video/mp4" });
      if (!t.ok) throw new Error(t.error ?? "upload-url failed");
      const put = await fetch(String(t.url), { method: String(t.method || "PUT"), headers: { "Content-Type": file.type || "video/mp4" }, body: file });
      if (!put.ok) throw new Error(`upload to storage failed (HTTP ${put.status})`);
      // Thumbnail (poster) — best-effort, hỏng vẫn gắn video bình thường.
      let thumbKey = "", thumbUrl = "", w = 0, h = 0, dur = 0;
      try {
        const v = document.createElement("video");
        v.preload = "auto"; v.muted = true; v.src = URL.createObjectURL(file);
        await new Promise<void>((res, rej) => { v.onloadeddata = () => res(); v.onerror = () => rej(new Error("meta")); setTimeout(() => rej(new Error("timeout")), 8000); });
        w = v.videoWidth; h = v.videoHeight; dur = v.duration || 0;
        const cv = document.createElement("canvas");
        cv.width = Math.min(720, w || 720); cv.height = Math.max(1, Math.round(cv.width * ((h || 1280) / (w || 720))));
        cv.getContext("2d")!.drawImage(v, 0, 0, cv.width, cv.height);
        URL.revokeObjectURL(v.src);
        const blob: Blob | null = await new Promise((r) => cv.toBlob((bl) => r(bl), "image/jpeg", 0.85));
        if (blob) {
          const tt = await postJSON("/api/videos/upload-url", { filename: "poster.jpg", contentType: "image/jpeg", kind: "thumb" });
          if (tt.ok) {
            const p2 = await fetch(String(tt.url), { method: String(tt.method || "PUT"), headers: { "Content-Type": "image/jpeg" }, body: blob });
            if (p2.ok) { thumbKey = String(tt.key); thumbUrl = String(tt.publicUrl); }
          }
        }
      } catch { /* thumb là phụ */ }
      const j = await postJSON("/api/shopify-products/set-video", {
        id: edit.id, action: "uploadAttach", adsOnly,
        storageKey: t.key, publicUrl: t.publicUrl, contentType: file.type || "video/mp4",
        thumbKey, thumbUrl, width: w || undefined, height: h || undefined,
        durationSec: dur || undefined, sizeBytes: file.size,
      });
      if (j.ok) {
        loadEdVids(edit.id); // v690 · video mới hiện ngay trong danh sách của block Video
        if (adsOnly) {
          flash(`✓ Uploaded video #${j.video.code} for ADS only — it now shows below & in the Meta Ads kit. Listing unchanged.`);
        } else {
          setEdit({ ...edit, videoCode: j.video.code, videoTitle: j.video.title, videoThumbUrl: j.video.thumbUrl, videoPublicUrl: j.video.publicUrl ?? null, videoMediaId: null });
          flash(`✓ Uploaded & attached video #${j.video.code} — hit “+ Add to description” to place it in the Description.`);
        }
        load();
      } else flash("✗ " + (j.error ?? "failed"), false);
    } catch (e) { flash("✗ " + String((e as Error)?.message ?? e), false); }
    setBusy(false);
  };
  // v380 · Chèn video creative vào Description (body_html). Dùng publicUrl trả về khi Attach.
  // Sau đó user Save + Push để mô tả mới lên Shopify. Chống chèn trùng bằng cách check URL đã có chưa.
  const addVideoToDesc = () => {
    if (!edit) return;
    const url = edit.videoPublicUrl;
    if (!url) { flash("✗ No video URL yet — re-attach the video, then retry.", false); return; }
    const body = edit.bodyHtml ?? "";
    if (body.includes(url)) { flash("Video is already in the description."); return; }
    const poster = edit.videoThumbUrl ? ` poster="${edit.videoThumbUrl}"` : "";
    // v684 · autoplay + muted + loop: khách lướt tới là video ĐANG chạy, không phải bấm Play.
    // Trình duyệt chỉ cho tự chạy khi TẮT TIẾNG (muted bắt buộc) — vẫn có controls để khách bật loa.
    const emb = `\n<div style="margin:16px 0;text-align:center"><video controls autoplay muted loop playsinline preload="metadata"${poster} style="width:100%;max-width:520px;border-radius:12px;display:inline-block"><source src="${url}" type="video/mp4">Your browser does not support the video tag.</video></div>\n`;
    // v680 · Theme Talewix tách TAB theo heading <h5> (Description / Product Details / Shipping) —
    // chèn cuối body là video rơi vào tab CUỐI (Shipping). Phải chèn CUỐI PHẦN Description,
    // ngay trước <h5> kế tiếp; body không có cấu trúc đó thì mới nối cuối như cũ.
    let newBody = body + emb;
    const mDesc = body.match(/<h5[^>]*>\s*Description\s*<\/h5>/i);
    if (mDesc && mDesc.index !== undefined) {
      const after = mDesc.index + mDesc[0].length;
      const nextH5 = body.slice(after).search(/<h5[\s>]/i);
      const at = nextH5 >= 0 ? after + nextH5 : body.length;
      newBody = body.slice(0, at) + emb + body.slice(at);
    }
    setEdit({ ...edit, bodyHtml: newBody });
    flash("✓ Video inserted into the Description section — remember to Save.");
  };
  // v681 · GỠ video khỏi Description: nút Remove cạnh video là GỠ GẮN video khỏi listing, còn đây là
  // xoá đúng block <video> đã chèn trong mô tả (tìm theo URL, cắt từ <div margin:16px…> tới </video></div>).
  const removeVideoFromDesc = () => {
    if (!edit) return;
    const url = edit.videoPublicUrl ?? "";
    const body = edit.bodyHtml ?? "";
    if (!url || !body.includes(url)) { flash("The video isn't in the description."); return; }
    const i = body.indexOf(url);
    const start = body.lastIndexOf('<div style="margin:16px 0', i);
    const endTag = "</video></div>";
    const end = body.indexOf(endTag, i);
    if (start >= 0 && end > start) {
      setEdit({ ...edit, bodyHtml: (body.slice(0, start) + body.slice(end + endTag.length)).replace(/\n{3,}/g, "\n\n") });
      flash("✓ Video removed from the Description — remember to Save.");
    } else {
      flash("✗ Couldn't locate the embed block — delete the <video> tag in the Description HTML manually.", false);
    }
  };
  // v206 · HIGH risk KHÔNG còn chặn cứng — chỉ cảnh báo. Admin xác nhận thì vẫn Push qua (gửi override).
  //   trả null  = có HIGH nhưng người dùng huỷ / không phải admin ⇒ ĐỪNG push
  //        false = không có gì HIGH ⇒ push bình thường
  //        true  = có HIGH và admin đã bấm "Push anyway" ⇒ gửi override:true
  const confirmPolicy = async (ids: string[]): Promise<boolean | null> => {
    const highs = ids.filter((id) => rows.find((r) => r.id === id)?.policyRisk === "high");
    if (!highs.length) return false;
    if (!isAdmin) { flash(`✗ ${highs.length} listing flagged HIGH risk — only an admin can override the AI policy check`, false); return null; }
    const lines = highs.slice(0, 6).map((id) => {
      const r = rows.find((x) => x.id === id);
      return `• ${(r?.title ?? id).slice(0, 50)} — ${r?.policyHitsSummary || "HIGH risk"}`;
    }).join("\n");
    const okGo = await confirm({
      title: "AI policy flagged HIGH risk",
      message: `${highs.length} listing(s) were flagged HIGH risk by the AI policy check:\n\n${lines}${highs.length > 6 ? `\n…and ${highs.length - 6} more` : ""}\n\nPush anyway? You are responsible for these listings.`,
      danger: true, confirmText: "Push anyway",
    });
    return okGo ? true : null;
  };
  // Push theo LÔ 5 — route /push chỉ có 60s trên Vercel, đẩy 20 con 1 lần là bị cắt giữa chừng.
  const doPush = async (ids: string[], keepProgress = false) => {
    if (!ids.length) return flash("✗ Select products first", false);
    const ov = await confirmPolicy(ids);
    if (ov === null) return;
    setBusy(true);
    let ok = 0; const errs: string[] = [];
    setProg({ label: "Pushing to Shopify", done: 0, total: ids.length, fail: 0 });
    for (let i = 0; i < ids.length; i += 5) {
      const batch = ids.slice(i, i + 5);
      try {
        const j = await postJSON("/api/shopify-products/push", { ids: batch, override: ov });
        ok += j.pushed ?? 0;
        (j.results ?? []).filter((r: { ok: boolean; error?: string }) => !r.ok).forEach((r: { error?: string }) => { if (errs.length < 3) errs.push(r.error ?? "failed"); });
        if (!j.ok && !j.pushed && j.error && errs.length < 3) errs.push(j.error);
      } catch (e) { if (errs.length < 3) errs.push(String((e as Error)?.message ?? "network")); }
      const sent = Math.min(i + batch.length, ids.length);
      setProg((p) => p ? { ...p, done: sent, fail: Math.max(0, sent - ok) } : p);
    }
    const failed = ids.length - ok;
    flash(`${failed ? "⚠" : "✓"} Pushed ${ok}/${ids.length} to Shopify${failed ? ` · ${failed} failed: ${errs[0] ?? ""}` : ""}${/write_products|scope|access/i.test(errs.join(" ")) ? " — add the write_products scope + reinstall the app" : ""}`, failed === 0);
    if (!keepProgress) setProg(null);
    await load();
    setBusy(false);
    return { ok, failed };
  };
  // ── Bộ chạy theo lô dùng chung ────────────────────────────────────────────────
  // Mọi hành động chạy-theo-lô đều cùng một khuôn: cắt lô → POST → cộng số → gom lỗi → đẩy thanh
  // tiến độ. Tách ra đây để một hành động gộp (vd Prepare for Google feed) chạy được NHIỀU bước
  // trên MỘT thanh tiến độ và CỘNG DỒN lỗi, thay vì bước sau xoá mất lỗi của bước trước.
  // Không tự flash, không tự setBusy — hàm gọi lo phần đó.
  type BatchFail = { id: string; title: string; error: string };
  const runBatch = async (o: {
    url: string; ids: string[]; label: string; chunk: number;
    counters: string[];                    // các key số trong JSON trả về cần cộng dồn
    body?: Record<string, unknown>;
    offset?: number; grand?: number; failBase?: number;   // để nhiều bước dùng chung 1 thanh
  }): Promise<{ counts: Record<string, number>; failed: BatchFail[] }> => {
    const counts: Record<string, number> = {};
    o.counters.forEach((k) => (counts[k] = 0));
    const failed: BatchFail[] = [];
    const grand = o.grand ?? o.ids.length;
    const offset = o.offset ?? 0;
    const failBase = o.failBase ?? 0;
    const titleOf = (id: string) => rows.find((r) => r.id === id)?.title ?? id;
    for (let i = 0; i < o.ids.length; i += o.chunk) {
      const batch = o.ids.slice(i, i + o.chunk);
      try {
        const j = await postJSON(o.url, { ids: batch, ...(o.body ?? {}) });
        o.counters.forEach((k) => (counts[k] += Number(j?.[k] ?? 0)));
        const res = (j?.results ?? []) as { id: string; title: string; ok: boolean; error?: string }[];
        res.filter((x) => !x.ok).forEach((x) => failed.push({ id: x.id, title: x.title, error: x.error ?? "failed" }));
        // Route chết trước khi kịp trả results ⇒ ghi lỗi cho cả lô, không im lặng bỏ qua.
        if (!res.length && j?.error) batch.forEach((id) => failed.push({ id, title: titleOf(id), error: String(j.error) }));
      } catch (e) {
        const m = String((e as Error)?.message ?? "network");
        batch.forEach((id) => failed.push({ id, title: titleOf(id), error: m }));
      }
      setProg({ label: o.label, done: offset + Math.min(i + o.chunk, o.ids.length), total: grand, fail: failBase + failed.length });
    }
    return { counts, failed };
  };

  // ── Các "pass" chạy theo lô ───────────────────────────────────────────────────
  // Mỗi hàm dưới đây là MỘT bước, không tự hỏi xác nhận, không tự flash, không tự setBusy —
  // để hai lệnh gộp (Push template fields / Prepare for Google feed) ghép chúng lại thành một
  // lượt chạy có chung thanh tiến độ và chung danh sách lỗi.

  // fusion.delivery — chỉ số ngày giao hàng, không đụng variants nên chạy được cả trên listing sạch.
  const passDelivery = (ids: string[], p?: { offset: number; grand: number; failBase: number }) =>
    runBatch({ url: "/api/shopify-products/push-delivery", ids, label: "Pushing delivery times", chunk: 25, counters: ["pushed"], ...p });

  // fusion.options — bộ ô cá nhân hoá khách điền trên trang sản phẩm.
  // Template không khai ô nào ⇒ ghi mảng rỗng = XOÁ ô trên listing; đếm riêng "cleared" để báo rõ.
  const passPersonalization = (ids: string[], p?: { offset: number; grand: number; failBase: number }) =>
    runBatch({ url: "/api/shopify-products/push-personalization", ids, label: "Pushing personalization fields", chunk: 25, counters: ["pushed", "cleared"], ...p });

  // ══ Google feed · BƯỚC THƯỜNG XUYÊN, KHÔNG PHẢI ONE-OFF ═════════════════════
  // 3 pass dưới đây phải chạy lại cho MỖI lô sản phẩm mới: SKU gắn vào variant GID và alt gắn vào
  // media GID — hai thứ chỉ tồn tại SAU khi sản phẩm đã lên Shopify, không sinh sẵn lúc tạo được.
  // Quy trình mỗi lô: Push từ Etsy → Sync from Shopify → Prepare for Google feed.
  // Cả 3 chỉ ghi SKU / metafield / alt ⇒ không set dirty, không cần bấm Push sau đó.

  // Sinh TLW-0007-8X8-GLO cho variant ĐANG TRỐNG. Variant đã có SKU thì giữ nguyên —
  // đổi SKU là Google coi như hàng mới, mất hết lịch sử của item đó.
  const passSku = (ids: string[], p?: { offset: number; grand: number; failBase: number }) =>
    runBatch({ url: "/api/shopify-products/fill-sku", ids, label: "Generating SKUs", chunk: 25, counters: ["pushed", "filled", "skipped"], ...p });

  // mm-google-shopping.custom_product = true (hàng tự sản xuất, không cần GTIN)
  // + rút shopify.target-audience về đúng "Kids" (Google chỉ nhận 1 giá trị age_group).
  const passGoogleFields = (ids: string[], p?: { offset: number; grand: number; failBase: number }) =>
    runBatch({ url: "/api/shopify-products/push-google-fields", ids, label: "Pushing Google feed fields", chunk: 25, counters: ["pushed", "audienceFixed", "audienceSkipped"], body: { customProduct: true, audience: "kids" }, ...p });

  // Model VISION xem từng tấm ảnh rồi viết alt ≤125 ký tự, ghi thẳng lên Shopify (chỉ field alt).
  // Ảnh đã có alt thì giữ nguyên. Lô 6 vì mỗi listing là 1 lượt gọi vision — bắn nhiều dễ ăn 429.
  const CHUNK_ALT = 6;
  const passImageAlt = (ids: string[], model: string | undefined, p?: { offset: number; grand: number; failBase: number }) =>
    runBatch({ url: "/api/shopify-products/image-alt", ids, label: "Writing image alt text", chunk: CHUNK_ALT, counters: ["pushed", "written", "skipped"], body: { model }, ...p });

  // ── Lệnh gộp 1: Push template fields ─────────────────────────────────────────
  // Gộp của: nút "🔄 Update Template" + Apply template + Push delivery times + Push personalization
  // fields. Cả bốn đều là ghi-từ-template, chỉ khác phạm vi và khác nguồn template.
  //   templateId rỗng  → mỗi listing dùng template CỦA NÓ  → /update-template
  //   templateId có    → cả lô dùng MỘT template đã chọn    → /apply-template
  // Hai route này đã bao gồm luôn fusion.delivery ⇒ tick "full" thì bỏ qua bước delivery cho khỏi
  // chạy hai lần cùng một việc.
  const doPushTemplate = async (ids: string[], want: { full: boolean; delivery: boolean; personalization: boolean }, templateId: string) => {
    if (!ids.length) return flash("✗ Select products first", false);
    const doDelivery = want.delivery && !want.full;   // full đã ghi delivery rồi
    const steps = [want.full, doDelivery, want.personalization].filter(Boolean).length;
    if (!steps) return flash("✗ Tick at least one field to push", false);
    if (want.full) {
      const okGo = await confirm({
        title: "Push template fields",
        danger: true,
        confirmText: `Push to ${ids.length}`,
        message: `Ghi lên ${ids.length} listing: product type, vendor, theme template, category + metafield, options + variants + GIÁ, số ngày giao hàng, kênh bán${want.personalization ? ", ô cá nhân hoá" : ""}.\n\nGiữ nguyên: collections, tiêu đề, mô tả, ảnh, SEO, tags, trạng thái Active/Draft.\n\n⚠ Variants bị dựng lại theo template: variant nào template không có sẽ bị XOÁ khỏi Shopify và không khôi phục được.`,
      });
      if (!okGo) return;
    }
    setBusy(true); setFails([]);
    const grand = ids.length * steps;
    let done = 0; const failed: { id: string; title: string; error: string }[] = [];
    const bits: string[] = [];
    setProg({ label: "Pushing template fields", done: 0, total: grand, fail: 0 });

    if (want.full) {
      // Hai route này có payload riêng (chạy cả lô 1 lần / có templateId) nên không dùng runBatch.
      const url = templateId ? "/api/shopify-products/apply-template" : "/api/shopify-products/update-template";
      setProg({ label: "Applying template", done, total: grand, fail: failed.length });
      try {
        const j = await postJSON(url, templateId ? { ids, templateId } : { ids });
        const okCount = Number(j?.done ?? j?.updated ?? 0);
        bits.push(`template on ${okCount}`);
        const res = (j?.results ?? []) as { id: string; title: string; ok: boolean; error?: string }[];
        res.filter((r) => !r.ok).forEach((r) => failed.push({ id: r.id, title: r.title, error: r.error ?? "failed" }));
        if (!res.length && j?.error) ids.forEach((id) => failed.push({ id, title: rows.find((r) => r.id === id)?.title ?? id, error: String(j.error) }));
      } catch (e) {
        const m = String((e as Error)?.message ?? "network");
        ids.forEach((id) => failed.push({ id, title: rows.find((r) => r.id === id)?.title ?? id, error: m }));
      }
      done += ids.length;
      setProg({ label: "Applying template", done, total: grand, fail: failed.length });
    }
    if (doDelivery) {
      const r = await passDelivery(ids, { offset: done, grand, failBase: failed.length });
      failed.push(...r.failed); done += ids.length;
      bits.push(`delivery on ${r.counts.pushed}`);
    }
    if (want.personalization) {
      const r = await passPersonalization(ids, { offset: done, grand, failBase: failed.length });
      failed.push(...r.failed); done += ids.length;
      // Template rỗng ⇒ listing bị xoá sạch ô cá nhân hoá. Phải nói ra, không nuốt.
      bits.push(`personalization on ${r.counts.pushed}${r.counts.cleared ? ` (${r.counts.cleared} cleared — template has no fields)` : ""}`);
    }

    setProg(null); setFails(failed);
    flash(`${failed.length ? "⚠" : "✓"} Template fields pushed: ${bits.join(" · ")}${failed.length ? ` · ${failed.length} failed — see the list below` : ""}`, failed.length === 0);
    await load();
    setBusy(false);
  };

  // ── Lệnh gộp 2: Prepare for Google feed ──────────────────────────────────────
  // Gộp của Generate missing SKUs + Push Google feed fields + Generate image alt text — ba bước
  // này luôn chạy cùng nhau, đúng thứ tự này, sau mỗi lô sản phẩm mới. Chạy lại vô hại: cả ba
  // đều bỏ qua thứ đã có (SKU cũ, alt cũ), không ghi đè.
  const doGooglePrep = async (ids: string[], want: { sku: boolean; fields: boolean; alt: boolean }) => {
    if (!ids.length) return flash("✗ Select products first", false);
    const steps = [want.sku, want.fields, want.alt].filter(Boolean).length;
    if (!steps) return flash("✗ Tick at least one step", false);
    // Model lấy từ ô Model trên thanh action. Model chỉ đọc chữ thì không xem được ảnh ⇒ để server dùng model mặc định.
    const useVision = !!aiModel && visionIds.has(aiModel);
    setBusy(true); setFails([]);
    const grand = ids.length * steps;
    let done = 0; const failed: { id: string; title: string; error: string }[] = [];
    const bits: string[] = [];
    setProg({ label: "Preparing for Google feed", done: 0, total: grand, fail: 0 });

    if (want.sku) {
      const r = await passSku(ids, { offset: done, grand, failBase: failed.length });
      failed.push(...r.failed); done += ids.length;
      bits.push(`${r.counts.filled} SKU(s) written${r.counts.skipped ? ` · ${r.counts.skipped} variant(s) already had one` : ""}`);
    }
    if (want.fields) {
      const r = await passGoogleFields(ids, { offset: done, grand, failBase: failed.length });
      failed.push(...r.failed); done += ids.length;
      bits.push(`Google fields on ${r.counts.pushed} · audience narrowed on ${r.counts.audienceFixed}${r.counts.audienceSkipped ? ` · ${r.counts.audienceSkipped} had no audience value — left untouched` : ""}`);
    }
    if (want.alt) {
      const r = await passImageAlt(ids, useVision ? aiModel : undefined, { offset: done, grand, failBase: failed.length });
      failed.push(...r.failed); done += ids.length;
      bits.push(`${r.counts.written} alt text(s) written${r.counts.skipped ? ` · ${r.counts.skipped} image(s) already had alt` : ""}`);
    }

    setProg(null); setFails(failed);
    flash(`${failed.length ? "⚠" : "✓"} ${bits.join(" · ")}${failed.length ? ` · ${failed.length} failed — see the list below` : ""}`, failed.length === 0);
    await load();
    setBusy(false);
  };

  // ── Supplemental feed ────────────────────────────────────────────────────────
  // Feed Merchant Center đang lấy description từ ô SEO meta (≤155 ký tự) — mà ô đó là dòng snippet
  // trên Google Search nên KHÔNG được dài. Google cho feed tới 5000 ký tự. Hai hàm dưới đây viết
  // một bản title/description RIÊNG cho feed rồi xuất file .txt để upload làm feed phụ:
  // Merchant Center ghi đè 2 field đó trong feed, listing Shopify không đổi một chữ nào.
  const CHUNK_FEED = 6;
  const doFeedCopy = async (ids: string[]) => {
    if (!ids.length) return flash("✗ Select products first", false);
    const modelName = aiModels.find((m) => m.id === aiModel)?.name ?? aiModel;
    const okGo = await confirm({
      title: "Generate feed title + long description",
      confirmText: `Generate on ${ids.length}`,
      tone: "green",
      message: `AI viết feed title (≤150 ký tự) + feed description (800-1200 ký tự) cho ${ids.length} listing.\n\nModel: ${aiModel ? modelName : "mặc định của server"}\n\nHai field này CHỈ nằm trong FUSION OS — không ghi lên Shopify, không đụng title/mô tả/SEO của listing, không tạo trạng thái Edited.\n\nChúng chỉ đi ra ngoài khi bấm "Export supplemental feed".\n\nKhoảng ${Math.ceil(ids.length / CHUNK_FEED)} lượt, mỗi lượt tới ~1 phút.`,
    });
    if (!okGo) return;
    setBusy(true); setFails([]);
    setProg({ label: "Writing feed copy", done: 0, total: ids.length, fail: 0 });
    const { counts, failed } = await runBatch({ url: "/api/shopify-products/feed-copy", ids, label: "Writing feed copy", chunk: CHUNK_FEED, counters: ["written"], body: { model: aiModel || undefined } });
    setProg(null); setFails(failed);
    flash(`${failed.length ? "⚠" : "✓"} Feed copy written for ${counts.written}/${ids.length} listing(s)${failed.length ? ` · ${failed.length} failed — see the list below` : ""}`, failed.length === 0);
    await load();
    setBusy(false);
  };

  // Xuất TSV: 1 dòng / VARIANT, cột id = shopify_ZZ_<productId>_<variantId> — trùng tuyệt đối với
  // feed chính, sai 1 ký tự là Google bỏ qua dòng đó mà không báo lỗi.
  const doFeedExport = async (ids: string[]) => {
    if (!ids.length) return flash("✗ Select products first", false);
    setBusy(true);
    try {
      const res = await fetch("/api/shopify-products/feed-export", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ids }) });
      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        flash("✗ " + String(j?.error ?? `export failed (${res.status})`), false);
        setBusy(false); return;
      }
      const nRows = res.headers.get("X-Feed-Rows") ?? "?";
      const nSkip = Number(res.headers.get("X-Feed-Skipped") ?? 0);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url; a.download = "talewix-supplemental-feed.txt";
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      flash(`${nSkip ? "⚠" : "✓"} Exported ${nRows} variant row(s)${nSkip ? ` · ${nSkip} listing(s) skipped — run "Generate feed title + long description" on them first` : ""}`, nSkip === 0);
    } catch (e) {
      flash("✗ " + String((e as Error)?.message ?? "network"), false);
    }
    setBusy(false);
  };

  // ---- Export Pinterest ----
  // Xuất CSV để nạp vào Pinterest: Settings → Import content → upload .csv.
  // Ảnh lấy thẳng link CDN Shopify (vốn công khai) nên KHÔNG cần hosting, không vẽ card, không tốn credit.
  // Pinterest chỉ nhận 200 dòng/lần ⇒ server cắt sẵn thành nhiều file, tải lần lượt.
  const doPinterest = async () => {
    const ids = Array.from(sel);
    if (!ids.length) return flash("✗ Select products first", false);
    setBusy(true);
    try {
      const j = await postJSON<{ ok: boolean; error?: string; files?: { name: string; content: string }[]; rows?: number; noImage?: number; noLink?: number; noBoard?: number }>(
        "/api/shopify-products/pinterest-csv", { ids, perProduct: pinPerProduct, perFile: pinPerFile },
      );
      if (!j.ok || !j.files?.length) { flash("✗ " + String(j.error ?? "export failed"), false); setBusy(false); return; }
      for (const f of j.files) {
        const url = URL.createObjectURL(new Blob([f.content], { type: "text/csv;charset=utf-8" }));
        const a = document.createElement("a");
        a.href = url; a.download = f.name;
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 5000);
        // Trình duyệt chặn tải nhiều file liên tiếp — giãn ra cho chắc.
        if (j.files.length > 1) await new Promise((r) => setTimeout(r, 700));
      }
      const skip = (j.noImage ?? 0) + (j.noLink ?? 0);
      setPinOpen(false);
      flash(`✓ ${j.rows} pin(s) in ${j.files.length} file(s)${skip ? ` · ${skip} product(s) skipped (no image or no product URL)` : ""}${j.noBoard ? ` · ${j.noBoard} without collection — board fell back to product type` : ""}`, skip === 0);
    } catch (e) {
      flash("✗ " + String((e as Error)?.message ?? "network"), false);
    }
    setBusy(false);
  };

  // ══ v141 · CUSTOM OPTIONS (personalization theo TỪNG listing) ═══════════════
  // Mỗi listing hỏi khách một kiểu khác nhau ⇒ đây là đường CHÍNH, template chỉ là bộ khởi điểm.
  // Mở modal → nạp bộ ĐANG áp cho listing đầu tiên đang chọn (bộ riêng nếu có, không thì của template)
  // → sửa → Save. Save ghi vào FUSION rồi đẩy luôn metafield fusion.options lên Shopify.
  const openPers = async (ids: string[]) => {
    setPersOpen(true); setPersLoading(true); setPersEditing(false); setPersFields([]);
    try {
      const j = await postJSON("/api/shopify-products/personalization", { action: "read", ids });
      if (!j.ok) { flash("✗ " + String(j.error ?? "load failed"), false); setPersOpen(false); setPersLoading(false); return; }
      setPersFields(toPQ(j.fields));
      setPersInfo({ title: String(j.title ?? ""), source: j.source ?? "none", templateName: String(j.templateName ?? ""), count: Number(j.count ?? ids.length), withOwn: Number(j.withOwn ?? 0) });
    } catch (e) { flash("✗ " + String((e as Error)?.message ?? "network"), false); setPersOpen(false); }
    setPersLoading(false);
  };
  // Save = ghi bộ riêng cho TẤT CẢ listing đang chọn, rồi đẩy lên Shopify ngay.
  // Không tách 2 nút: lưu mà không đẩy thì trang sản phẩm vẫn trống, người dùng tưởng hỏng.
  const savePers = async () => {
    const ids = Array.from(sel);
    if (!ids.length) return flash("✗ Select products first", false);
    const problem = pqProblem(persFields);
    if (problem) return flash("✗ " + problem, false);
    if (ids.length > 1) {
      const okGo = await confirm({
        title: "Custom options",
        danger: true,
        confirmText: `Apply to ${ids.length}`,
        message: `Ghi bộ ${persFields.length} field này cho ${ids.length} listing — mỗi listing hiện có bộ riêng sẽ bị GHI ĐÈ.\n\nMỗi listing custom một kiểu thì nên chọn ĐÚNG 1 listing rồi sửa, đừng áp cả lô.`,
      });
      if (!okGo) return;
    }
    setPersOpen(false); setBusy(true); setFails([]);
    try {
      const j = await postJSON("/api/shopify-products/personalization", { action: "save", ids, fields: persFields });
      if (!j.ok) { flash("✗ " + String(j.error ?? "save failed"), false); setBusy(false); return; }
      const n = (j.fields ?? []).length;
      // Đẩy luôn lên Shopify để trang sản phẩm đổi ngay — dùng chung thanh tiến độ của các lệnh khác.
      setProg({ label: "Pushing personalization fields", done: 0, total: ids.length, fail: 0 });
      const r = await passPersonalization(ids);
      setProg(null); setFails(r.failed);
      flash(`${r.failed.length ? "⚠" : "✓"} ${n} field(s) saved on ${ids.length} listing(s) · pushed to Shopify: ${r.counts.pushed ?? 0}${r.failed.length ? ` · ${r.failed.length} failed — see the list below` : ""}`, r.failed.length === 0);
    } catch (e) { setProg(null); flash("✗ " + String((e as Error)?.message ?? "network"), false); }
    await load();
    setBusy(false);
  };
  // Bỏ bộ riêng ⇒ listing quay về ăn theo template (và đẩy lại ngay cho khớp).
  const clearPers = async () => {
    const ids = Array.from(sel);
    if (!ids.length) return;
    const okGo = await confirm({
      title: "Use the template instead",
      confirmText: `Reset ${ids.length}`,
      tone: "green",
      message: `Xoá bộ Custom options riêng của ${ids.length} listing. Từ giờ listing lấy theo template, và "Push template fields" sẽ ghi đè được như cũ.`,
    });
    if (!okGo) return;
    setPersOpen(false); setBusy(true); setFails([]);
    try {
      const j = await postJSON("/api/shopify-products/personalization", { action: "clear", ids });
      if (!j.ok) { flash("✗ " + String(j.error ?? "failed"), false); setBusy(false); return; }
      setProg({ label: "Pushing personalization fields", done: 0, total: ids.length, fail: 0 });
      const r = await passPersonalization(ids);
      setProg(null); setFails(r.failed);
      flash(`${r.failed.length ? "⚠" : "✓"} ${ids.length} listing(s) back on the template${r.failed.length ? ` · ${r.failed.length} failed — see the list below` : ""}`, r.failed.length === 0);
    } catch (e) { setProg(null); flash("✗ " + String((e as Error)?.message ?? "network"), false); }
    await load();
    setBusy(false);
  };
  // v142 · Custom options ngay trong Edit listing — chỉ 1 listing, không confirm hàng loạt.
  // Đi đường riêng như "Save feed copy": KHÔNG gộp vào nút Save chính (nút đó đẩy title/ảnh/giá,
  // ô cá nhân hoá lại nằm ở metafield) — gộp vào là mỗi lần sửa ô lại đẩy nguyên cả listing.
  const saveEdPers = async () => {
    if (!edit) return;
    const problem = pqProblem(edPers);
    if (problem) return flash("✗ " + problem, false);
    setBusy(true);
    try {
      const j = await postJSON("/api/shopify-products/personalization", { action: "save", ids: [edit.id], fields: edPers });
      if (!j.ok) { flash("✗ " + String(j.error ?? "save failed"), false); setBusy(false); return; }
      const p = await postJSON("/api/shopify-products/push-personalization", { ids: [edit.id] });
      const err = (p.results ?? []).find((x: { ok: boolean; error?: string }) => !x.ok)?.error;
      setEdPersOwn(true);
      setEdPers(toPQ(j.fields));
      setEdit({ ...edit, personalization: toPQ(j.fields) });
      flash(err ? "⚠ Saved in FUSION but Shopify push failed: " + err : `✓ ${(j.fields ?? []).length} custom option field(s) saved & pushed`, !err);
    } catch (e) { flash("✗ " + String((e as Error)?.message ?? "network"), false); }
    await load();
    setBusy(false);
  };
  const clearEdPers = async () => {
    if (!edit) return;
    const okGo = await confirm({
      title: "Use the template instead",
      confirmText: "Reset",
      tone: "green",
      message: "This listing drops its own custom options and follows the template again. Template pushes will overwrite it from now on.",
    });
    if (!okGo) return;
    setBusy(true);
    try {
      const j = await postJSON("/api/shopify-products/personalization", { action: "clear", ids: [edit.id] });
      if (!j.ok) { flash("✗ " + String(j.error ?? "failed"), false); setBusy(false); return; }
      await postJSON("/api/shopify-products/push-personalization", { ids: [edit.id] });
      const r = await postJSON("/api/shopify-products/personalization", { action: "read", ids: [edit.id] });
      setEdPersOwn(false); setEdPers(toPQ(r.fields));
      setEdit({ ...edit, personalization: null });
      flash("✓ Back on the template");
    } catch (e) { flash("✗ " + String((e as Error)?.message ?? "network"), false); }
    await load();
    setBusy(false);
  };

  // AI Optimize theo LÔ 6 + hiện tiến độ + TỰ CHẠY LẠI con fail (2 vòng nữa) vì lỗi hay gặp là
  // 429 rate limit / provider chậm — chạy lại là qua. Con nào vẫn hỏng thì liệt kê kèm lý do.
  // KHÔNG tự Push: gen xong sản phẩm ở trạng thái EDITED → xem lại → bấm "⬆ Push to Shopify".
  // 6 = MAX_PER_CALL của route (chạy được nhờ Vercel Pro cho 300s). Hạ về Hobby thì phải đưa lại 3.
  const CHUNK_AI = 6;
  const runAiPass = async (ids: string[], label: string, offsetDone: number, grandTotal: number) => {
    let ok = 0; let withTpl = 0; const failed: { id: string; title: string; error: string }[] = [];
    for (let i = 0; i < ids.length; i += CHUNK_AI) {
      const batch = ids.slice(i, i + CHUNK_AI);
      try {
        const j = await postJSON("/api/shopify-products/ai-optimize", { ids: batch, model: aiModel || undefined });
        ok += j.optimized ?? 0; withTpl += j.withTemplate ?? 0;
        const res = (j.results ?? []) as { id: string; title: string; ok: boolean; error?: string }[];
        res.filter((x) => !x.ok).forEach((x) => failed.push({ id: x.id, title: x.title, error: x.error ?? "failed" }));
        if (!res.length && !j.ok) batch.forEach((id) => failed.push({ id, title: rows.find((r) => r.id === id)?.title ?? id, error: j.error ?? "request failed" }));
      } catch (e) {
        const err = String((e as Error)?.message ?? "network error — Vercel function bị cắt hoặc mất mạng");
        batch.forEach((id) => failed.push({ id, title: rows.find((r) => r.id === id)?.title ?? id, error: err }));
      }
      setProg({ label, done: offsetDone + Math.min(i + batch.length, ids.length), total: grandTotal, fail: failed.length });
    }
    return { ok, withTpl, failed };
  };
  const doAiOptimize = async (retryIds?: string[]) => {
    const idsAll = retryIds ?? Array.from(sel);
    if (!idsAll.length) return flash("✗ Select products first", false);
    setBusy(true); setMsg(null); setFails([]);
    let done = 0; let withTpl = 0;
    let pending = idsAll;
    let lastFails: { id: string; title: string; error: string }[] = [];
    // vòng 1 chạy hết, vòng 2-3 chỉ chạy lại con hỏng
    for (let pass = 1; pass <= 3 && pending.length; pass++) {
      const label = pass === 1 ? "AI writing content" : `Retrying ${pending.length} failed (pass ${pass}/3)`;
      const base = pass === 1 ? 0 : idsAll.length - pending.length;
      setProg({ label, done: base, total: pass === 1 ? idsAll.length : idsAll.length, fail: lastFails.length });
      const r = await runAiPass(pending, label, base, idsAll.length);
      done += r.ok; withTpl += r.withTpl;
      lastFails = r.failed;
      pending = r.failed.map((f) => f.id);
      if (pending.length) await new Promise((s) => setTimeout(s, 2500)); // hạ nhiệt rate limit
    }
    setProg(null);
    setFails(lastFails);
    const fail = lastFails.length;
    if (done > 0) flash(`✓ AI wrote ${done}/${idsAll.length} listing(s) · ${withTpl} with 3 tabs from template${fail ? ` · ${fail} still failed — see the list below` : ""} — review, then press ⬆ Push to Shopify`, fail === 0);
    else flash(`✗ AI Optimize failed on all ${idsAll.length}: ${lastFails[0]?.error ?? "unknown"}`, false);
    await load();
    setBusy(false);
  };

  // ══ v287 · RUN PIPELINE — gom cả chuỗi hoàn thiện listing thành MỘT nút ═══════════════
  // Chuỗi chuẩn sau khi push Etsy → Shopify: AI Optimize → Push to Shopify → Google prep
  // (SKU + fields + alt) → Feed copy (AI) → Set Active → Push to Amazon + AI Amazon copy.
  // Mỗi bước tick chọn được; "Skip done" (mặc định BẬT) tự bỏ qua con đã xong ở từng bước
  // (đã có AI, không dirty, đủ SKU/alt, đã có feed, đã ACTIVE, đã có bản Amazon + copy).
  const [pipeOpen, setPipeOpen] = useState(false);
  const [pipeSteps, setPipeSteps] = useState<Record<string, boolean>>({ ai: true, push: true, gprep: true, feed: true, active: true, amazon: true });
  const [pipeSkipDone, setPipeSkipDone] = useState(true);
  const fetchRowsFresh = async (): Promise<Row[]> => {
    try { const j = await fetch("/api/shopify-products").then((r) => r.json()); return Array.isArray(j?.rows) ? j.rows as Row[] : rows; }
    catch { return rows; }
  };
  const runPipeline = async () => {
    const ids = Array.from(sel);
    if (!ids.length) return flash("✗ Select products first", false);
    setPipeOpen(false); setBusy(true); setMsg(null); setFails([]);
    const summary: string[] = [];
    const idSet = new Set(ids);
    let fresh = rows.filter((r) => idSet.has(r.id));

    // 1 · AI Optimize (bỏ qua con đã có aiAt khi Skip done)
    if (pipeSteps.ai) {
      const t = (pipeSkipDone ? fresh.filter((r) => !r.aiAt) : fresh).map((r) => r.id);
      if (t.length) {
        setProg({ label: `Pipeline 1/6 · AI Optimize (${t.length})`, done: 0, total: t.length, fail: 0 });
        const r1 = await runAiPass(t, `Pipeline 1/6 · AI Optimize`, 0, t.length);
        let fails = r1.failed;
        if (fails.length) { await new Promise((s) => setTimeout(s, 2500)); const r2 = await runAiPass(fails.map((f) => f.id), "Pipeline 1/6 · retry", t.length - fails.length, t.length); fails = r2.failed; }
        summary.push(`AI ${t.length - fails.length}/${t.length}`);
      } else summary.push("AI skipped (done)");
      fresh = (await fetchRowsFresh()).filter((r) => idSet.has(r.id));
    }

    // 2 · Push to Shopify (chỉ con dirty)
    if (pipeSteps.push) {
      const t = fresh.filter((r) => r.dirty).map((r) => r.id);
      if (t.length) {
        const res = await doPush(t, true);
        setBusy(true); // doPush tự tắt busy — bật lại cho các bước sau
        summary.push(`Push ${res?.ok ?? 0}/${t.length}`);
        fresh = (await fetchRowsFresh()).filter((r) => idSet.has(r.id));
      } else summary.push("Push skipped (clean)");
    }

    // 3 · Google prep: SKU + Google fields + image alt (3 pass, chung 1 thanh)
    if (pipeSteps.gprep) {
      const needSku = pipeSkipDone ? fresh.filter((r) => r.skuDone < r.skuTotal).map((r) => r.id) : ids;
      const needAlt = pipeSkipDone ? fresh.filter((r) => r.altDone < r.altTotal).map((r) => r.id) : ids;
      const grand = needSku.length + ids.length + needAlt.length;
      let off = 0; let failBase = 0;
      if (needSku.length) { const r = await passSku(needSku, { offset: off, grand, failBase }); off += needSku.length; failBase += r.failed.length; }
      { const r = await passGoogleFields(ids, { offset: off, grand, failBase }); off += ids.length; failBase += r.failed.length; }
      if (needAlt.length) { const useVision = !!aiModel && visionIds.has(aiModel); await passImageAlt(needAlt, useVision ? aiModel : undefined, { offset: off, grand, failBase }); }
      summary.push(`Google prep ✓ (sku ${needSku.length} · alt ${needAlt.length})`);
      fresh = (await fetchRowsFresh()).filter((r) => idSet.has(r.id));
    }

    // 4 · Feed copy (AI) — chỉ con chưa đạt chuẩn feed
    if (pipeSteps.feed) {
      const t = (pipeSkipDone ? fresh.filter((r) => !feedOk(r)) : fresh).map((r) => r.id);
      if (t.length) {
        const { failed } = await runBatch({ url: "/api/shopify-products/feed-copy", ids: t, label: `Pipeline 4/6 · Feed copy (${t.length})`, chunk: CHUNK_FEED, counters: ["written"], body: { model: aiModel || undefined } });
        summary.push(`Feed ${t.length - failed.length}/${t.length}`);
      } else summary.push("Feed skipped (done)");
    }

    // 5 · Set as Active — chỉ con chưa ACTIVE
    if (pipeSteps.active) {
      const t = (pipeSkipDone ? fresh.filter((r) => r.status !== "ACTIVE") : fresh).map((r) => r.id);
      if (t.length) {
        setProg({ label: `Pipeline 5/6 · Set Active (${t.length})`, done: 0, total: t.length, fail: 0 });
        try {
          const j = await postJSON("/api/shopify-products/bulk-action", { ids: t, action: "active" });
          summary.push(`Active ${j.done ?? 0}/${t.length}`);
        } catch { summary.push("Active FAILED"); }
        setProg({ label: `Pipeline 5/6 · Set Active`, done: t.length, total: t.length, fail: 0 });
      } else summary.push("Active skipped");
    }

    // 6 · Push to Amazon (stage) + AI Amazon copy
    if (pipeSteps.amazon) {
      setProg({ label: "Pipeline 6/6 · Push to Amazon", done: 0, total: ids.length, fail: 0 });
      try {
        const jp = await postJSON("/api/amazon-products", { ids });
        // Lấy bản ghi Amazon của đúng các con này để chạy AI copy
        const ja = await fetch("/api/amazon-products").then((r) => r.json());
        const mine = (Array.isArray(ja?.rows) ? ja.rows : []) as { id: string; shopifyProductId: string | null; aiAt: string | null }[];
        const targets = mine.filter((a) => a.shopifyProductId && idSet.has(a.shopifyProductId) && (!pipeSkipDone || !a.aiAt)).map((a) => a.id);
        let done = 0; let fail = 0;
        for (let i = 0; i < targets.length; i += 6) {
          const chunk = targets.slice(i, i + 6);
          setProg({ label: `Pipeline 6/6 · AI Amazon copy (${done}/${targets.length})`, done, total: targets.length, fail });
          try {
            const j = await postJSON("/api/amazon-products/ai", { ids: chunk, model: aiModel || undefined });
            for (const res of j?.results ?? []) { if (res.ok) done++; else fail++; }
          } catch { fail += chunk.length; }
        }
        summary.push(`Amazon staged +${jp.created ?? 0} · AI copy ${done}/${targets.length}${fail ? ` (${fail} failed)` : ""}`);
      } catch (e) { summary.push("Amazon FAILED: " + String((e as Error)?.message ?? e).slice(0, 80)); }
    }

    setProg(null);
    await load();
    setBusy(false);
    flash(`✓ Pipeline done — ${summary.join(" · ")}`);
  };

  // v179 · AI policy audit theo LÔ 6 — soi TOÀN BỘ listing (artwork + text + SEO + feed),
  // mỗi phát hiện kèm CÁCH SỬA. Danh sách dưới thanh tiến độ liệt kê từng vấn đề → fix.
  const CHUNK_POLAI = 6;
  const doPolicyAi = async (ids: string[]) => {
    if (!ids.length) return flash("✗ Select products first", false);
    setBusy(true); setMsg(null); setFails([]);
    let clean = 0, medium = 0, high = 0; const failed: { id: string; title: string; error: string }[] = [];
    setProg({ label: "AI checking policy risks", done: 0, total: ids.length, fail: 0 });
    for (let i = 0; i < ids.length; i += CHUNK_POLAI) {
      const batch = ids.slice(i, i + CHUNK_POLAI);
      try {
        const j = await postJSON("/api/shopify-products/policy-ai", { ids: batch, model: aiModel || undefined });
        clean += j.clean ?? 0; medium += j.medium ?? 0; high += j.high ?? 0;
        const res = (j.results ?? []) as { id: string; title: string; ok: boolean; risk?: string; summary?: string; findings?: { term: string; field: string; severity: string; fix?: string }[]; error?: string }[];
        res.filter((x) => !x.ok).forEach((x) => failed.push({ id: x.id, title: x.title, error: x.error ?? "failed" }));
        // v198: BỎ khung liệt kê findings sau khi audit — chi tiết xem từng listing bằng cách
        // click chip ⛔/⚠/✓ (modal v191). Khung fails giờ chỉ còn dành cho LỖI THẬT (429/timeout...).
        if (!res.length && !j.ok) batch.forEach((id) => failed.push({ id, title: rows.find((r) => r.id === id)?.title ?? id, error: j.error ?? "request failed" }));
      } catch (e) {
        const err = String((e as Error)?.message ?? "network error");
        batch.forEach((id) => failed.push({ id, title: rows.find((r) => r.id === id)?.title ?? id, error: err }));
      }
      setProg({ label: "AI checking policy risks", done: Math.min(i + batch.length, ids.length), total: ids.length, fail: failed.length });
    }
    setProg(null); setFails(failed);
    flash(high
      ? `⚠ AI checked ${ids.length}: ${high} HIGH (push BLOCKED) · ${medium} medium · ${clean} clean — click a listing's ⛔/⚠ chip for details & fixes`
      : `✓ AI checked ${ids.length}: ${clean} clean · ${medium} medium · 0 high${medium ? " — click a listing's ⚠ chip for details & fixes" : ""}`, high === 0);
    await load();
    setBusy(false);
  };

  // v173 · AI Auto-Collection theo LÔ 8. Sản phẩm thật (có gid) được gắn collection NGAY trên Shopify;
  // bản nháp chỉ ghi local, Push sẽ áp. Con nào AI thấy không hợp collection nào → đếm vào "unmatched"
  // và liệt kê để người tự xử (KHÔNG tạo collection mới). Cần model có 👁 để đọc ảnh.
  const CHUNK_AICOL = 8;
  const doAiCollection = async (ids: string[]) => {
    if (!ids.length) return flash("✗ Select products first", false);
    setBusy(true); setMsg(null); setFails([]);
    let assigned = 0, unmatched = 0, tagged = 0; const failed: { id: string; title: string; error: string }[] = [];
    setProg({ label: "AI sorting into collections", done: 0, total: ids.length, fail: 0 });
    for (let i = 0; i < ids.length; i += CHUNK_AICOL) {
      const batch = ids.slice(i, i + CHUNK_AICOL);
      try {
        const j = await postJSON("/api/shopify-products/ai-collections", { ids: batch, model: aiModel || undefined });
        assigned += j.assigned ?? 0; unmatched += j.unmatched ?? 0; tagged += j.tagged ?? 0;
        const res = (j.results ?? []) as { id: string; title: string; ok: boolean; unmatched?: boolean; error?: string }[];
        res.filter((x) => !x.ok).forEach((x) => failed.push({ id: x.id, title: x.title, error: x.error ?? "failed" }));
        res.filter((x) => x.ok && x.unmatched).forEach((x) => failed.push({ id: x.id, title: x.title, error: "no matching collection — assign by hand or create one" }));
        if (!res.length && !j.ok) batch.forEach((id) => failed.push({ id, title: rows.find((r) => r.id === id)?.title ?? id, error: j.error ?? "request failed" }));
      } catch (e) {
        const err = String((e as Error)?.message ?? "network error");
        batch.forEach((id) => failed.push({ id, title: rows.find((r) => r.id === id)?.title ?? id, error: err }));
      }
      setProg({ label: "AI sorting into collections", done: Math.min(i + batch.length, ids.length), total: ids.length, fail: failed.length });
    }
    setProg(null); setFails(failed);
    if (assigned + unmatched > 0) flash(`✓ AI sorted ${assigned}/${ids.length} into collections${tagged ? ` · ${tagged} got holiday tags (christmas/easter/…)` : ""}${unmatched ? ` · ${unmatched} had no fit (assign by hand)` : ""}. Drafts apply their collection on Push.`, unmatched === 0 && !failed.length);
    else flash(`✗ AI Auto-Collection failed on all ${ids.length}: ${failed[0]?.error ?? "unknown"}`, false);
    await load();
    setBusy(false);
  };

  // Find & replace: thay chuỗi NGUYÊN VĂN trong mô tả/tiêu đề rồi ghi thẳng lên Shopify qua API.
  // Chạy dry-run trước để biết chính xác bao nhiêu listing dính chuỗi, rồi mới hỏi xác nhận.
  const CHUNK_FR = 25;
  const doFindReplace = async (ids: string[]) => {
    if (!ids.length) return flash("✗ Select products first", false);
    if (!frFind) return flash("✗ Enter the text to find", false);
    setBusy(true);
    let matched = 0, hits = 0;
    try {
      for (let i = 0; i < ids.length; i += CHUNK_FR) {
        const j = await postJSON("/api/shopify-products/find-replace", { ids: ids.slice(i, i + CHUNK_FR), find: frFind, replace: frReplace, field: frField, dryRun: true });
        if (!j.ok) { flash("✗ " + (j.error ?? "Preview failed"), false); setBusy(false); return; }
        matched += j.matched ?? 0; hits += j.hits ?? 0;
      }
    } catch (e) { flash("✗ " + String((e as Error)?.message ?? "Network error"), false); setBusy(false); return; }
    setBusy(false);
    if (!matched) return flash(`✗ No match — 0/${ids.length} selected listing(s) contain that text`, false);
    const where = frField === "title" ? "title" : "description";
    const okGo = await confirm({
      title: "Find & replace",
      danger: true,
      confirmText: `Replace on ${matched}`,
      message: `${matched}/${ids.length} listing(s) contain the text (${hits} occurrence(s)) in the ${where}.\n\nFind:\n${frFind.slice(0, 300)}\n\nReplace with:\n${frReplace ? frReplace.slice(0, 300) : "(empty — the text will be deleted)"}\n\nWrites straight to Shopify. Variants, prices, images, collections and status are untouched. This cannot be undone.`,
    });
    if (!okGo) return;
    setAct(null); setBusy(true); setFails([]);
    let ok = 0; const failed: { id: string; title: string; error: string }[] = [];
    setProg({ label: "Replacing on Shopify", done: 0, total: ids.length, fail: 0 });
    for (let i = 0; i < ids.length; i += CHUNK_FR) {
      const batch = ids.slice(i, i + CHUNK_FR);
      try {
        const j = await postJSON("/api/shopify-products/find-replace", { ids: batch, find: frFind, replace: frReplace, field: frField });
        ok += j.done ?? 0;
        (j.results ?? []).filter((r: { ok: boolean }) => !r.ok).forEach((r: { id: string; title: string; error?: string }) => failed.push({ id: r.id, title: r.title, error: r.error ?? "failed" }));
        if (!j.results && j.error) batch.forEach((id) => failed.push({ id, title: rows.find((x) => x.id === id)?.title ?? id, error: j.error }));
      } catch (e) {
        const m = String((e as Error)?.message ?? "network");
        batch.forEach((id) => failed.push({ id, title: rows.find((x) => x.id === id)?.title ?? id, error: m }));
      }
      setProg((p) => p ? { ...p, done: Math.min(i + batch.length, ids.length), fail: failed.length } : p);
    }
    setProg(null); setFails(failed);
    flash(`${failed.length ? "⚠" : "✓"} Replaced in ${ok} listing(s) on Shopify${failed.length ? ` · ${failed.length} failed — see the list below` : ""}`, failed.length === 0);
    await load();
    setBusy(false);
  };

  // ---- bulk actions ("More actions") ----
  const selStoreIds = () => Array.from(new Set(rows.filter((r) => sel.has(r.id)).map((r) => r.storeId)));
  const postAction = async (payload: Record<string, unknown>, okMsg: (r: { done: number; failed: number; skipped: number; results?: { ok: boolean; error?: string }[] }) => string) => {
    setBusy(true);
    try {
      const j = await postJSON("/api/shopify-products/bulk-action", { ids: Array.from(sel), ...payload });
      if (j.ok || j.done) { flash(okMsg(j), (j.failed ?? 0) === 0); setSel(new Set()); load(); }
      else { const err = j.error ?? (j.results ?? []).find((r: { ok: boolean }) => !r.ok)?.error ?? "Action failed"; flash("✗ " + err + (/write_products|scope|access|publications/i.test(String(err)) ? " — add scope write_products/write_publications + reinstall app" : ""), false); }
    } catch (e) { flash("✗ " + String((e as Error)?.message ?? "Network error"), false); }
    setBusy(false);
  };
  const runAction = async (key: ActKey) => {
    setActionsOpen(false);
    if (!sel.size) return flash("✗ Select products first", false);
    // v289 · Kênh ngoài — chuyển từ nút riêng vào More actions.
    if (key === "pinterest") { setPinOpen(true); return; }
    // v439 · Ads kit — sinh sẵn text/link/ảnh cho từng sản phẩm đã chọn, copy dán sang Ads Manager.
    if (key === "ads_kit") {
      loadKitTargets(); // v541 · nạp danh sách campaign/ad set cho dropdown (chạy nền, lỗi thì giữ ô ID tay)
      const init: Record<string, { primary: string; headline: string }> = {};
      // v455 · ưu tiên bản text đã sửa lần trước (localStorage), chưa sửa mới dùng text tự sinh.
      let savedT: Record<string, { p?: string; h?: string }> = {};
      try { savedT = JSON.parse(localStorage.getItem("adskit.texts") ?? "{}"); } catch { /* ignore */ }
      for (const r of rows.filter((x) => sel.has(x.id))) {
        const d = kitDefaultText(r.title);
        init[r.id] = { primary: savedT[r.id]?.p ?? d.primary, headline: savedT[r.id]?.h ?? d.headline };
      }
      setKitTexts(init);
      // Ảnh xuất mặc định = ảnh đầu của từng sản phẩm.
      const imgInit: Record<string, string> = {};
      for (const r of rows.filter((x) => sel.has(x.id))) imgInit[r.id] = r.imageUrls?.[0] ?? r.mainImage ?? "";
      setKitImg(imgInit);
      // v674 · nạp video thư viện của các sản phẩm đã chọn → hiện ô VIDEO trong lưới thumbnail để chọn.
      setKitVideo({});
      postJSON("/api/meta-ads/product-videos", { ids: rows.filter((x) => sel.has(x.id)).map((x) => x.id) })
        .then((j) => { if (j.ok) setKitVids((j.videos ?? {}) as Record<string, { code: number; title: string; thumbUrl: string | null; publicUrl: string }[]>); })
        .catch(() => { /* nạp video lỗi — kit vẫn chạy ảnh như cũ */ });
      // v441 · nhớ campaign/ad set/prefix của lần export trước.
      try {
        const cfg = JSON.parse(localStorage.getItem("adskit.cfg") ?? "{}");
        // v525 · deep-link từ Meta Ads Center đang trỏ campaign/ad set đích → KHÔNG cho cfg cũ đè target.
        if (!kitLinked) {
          if (cfg.c) setKitCampaign(cfg.c);
          if (cfg.a) setKitAdset(cfg.a);
          if (["per_ad", "single", "custom", "existing"].includes(cfg.m)) setKitMode(cfg.m);
          if (cfg.ci) setKitCampId(String(cfg.ci));
          if (cfg.ai) setKitAdsetId(String(cfg.ai));
        }
        if (cfg.p) setKitPrefix(cfg.p);
        if (Array.isArray(cfg.as) && cfg.as.length) setKitAdsets(cfg.as.map((x: { n?: string; b?: string }) => ({ name: String(x.n ?? ""), budget: String(x.b ?? "25") })));
        if (cfg.b) setKitBudget(String(cfg.b));
        if (cfg.x) setKitPixel(String(cfg.x));
        if (cfg.g1) setKitAgeMin(String(cfg.g1));
        if (cfg.g2) setKitAgeMax(String(cfg.g2));
        if (cfg.co) setKitCountries(String(cfg.co));
        if (cfg.st) setKitStartTime(String(cfg.st));
      } catch { /* ignore */ }
      setAdsKitOpen(true);
      return;
    }
    if (key === "push_amazon") { pushToAmazon(Array.from(sel)); return; }
    // Feed phụ — không đụng Shopify, không cần chọn gì thêm.
    if (key === "feed_copy") return doFeedCopy(Array.from(sel));
    if (key === "feed_export") return doFeedExport(Array.from(sel));
    // v173 · AI tự gán collection — chạy theo lô, dùng model đang chọn (cần 👁 để đọc ảnh).
    if (key === "ai_collection") return doAiCollection(Array.from(sel));
    // v179 · AI audit toàn bộ listing — dùng model đang chọn (cần 👁).
    if (key === "policy_ai") return doPolicyAi(Array.from(sel));
    // Find & replace: chạy được trên nhiều store cùng lúc — mỗi listing dùng credential store của nó.
    if (key === "find_replace") { setAct({ key, title: "Find & replace in text", kind: "replace", storeId: "", loading: false, items: [] }); return; }
    // Custom options — modal riêng, không dùng khung act (nội dung phức tạp hơn hẳn các lệnh kia).
    if (key === "personalization") return openPers(Array.from(sel));
    // Google feed: 3 bước, mặc định tick cả 3 vì lô mới nào cũng cần cả 3.
    if (key === "google_prep") {
      setParts({ sku: true, fields: true, alt: true });
      setAct({ key, title: "Prepare for Google feed", kind: "gprep", storeId: "", loading: false, items: [] });
      return;
    }
    // Lifecycle nhanh (có confirm)
    if (key === "active" || key === "draft" || key === "archive") {
      const word = key === "active" ? "set ACTIVE" : key === "draft" ? "Unlist (set DRAFT)" : "Archive";
      if (!(await confirm({ message: `${word} ${sel.size} product(s) on Shopify?`, confirmText: "Apply", tone: "green" }))) return;
      return postAction({ action: key }, (r) => `✓ ${word}: ${r.done} done${r.failed ? ` · ${r.failed} failed` : ""}`);
    }
    if (key === "delete") {
      if (!(await confirm({ title: "Delete on Shopify", message: `Permanently DELETE ${sel.size} product(s) on Shopify?\nThis cannot be undone.`, danger: true, confirmText: "Delete" }))) return;
      if (!(await confirm({ title: "Confirm delete", message: `Confirm again: permanently delete ${sel.size} product(s) on Shopify AND remove them from this list?`, danger: true, confirmText: "Delete permanently" }))) return;
      return postAction({ action: "delete" }, (r) => `✓ Deleted ${r.done} on Shopify${r.failed ? ` · ${r.failed} failed` : ""}`);
    }
    // Tags → 1 modal, công tắc Add/Remove nằm trong modal.
    if (key === "tags") {
      setTagInput(""); setActMode("add");
      setAct({ key, title: "Tags", kind: "tags", storeId: "", loading: false, items: [] });
      return;
    }
    // Push template fields: chạy được trên nhiều store nếu dùng template CỦA TỪNG sản phẩm.
    // Chỉ khi chọn 1 template áp cho cả lô mới cần cùng store (template ID là của riêng store).
    if (key === "push_template") {
      setParts({ full: true, delivery: false, personalization: true });
      setPickOne("__own__");
      const one = selStoreIds();
      const sid = one.length === 1 ? one[0] : "";
      const own = { id: "__own__", label: "Each product's own template (auto-match by Product type)" };
      setAct({ key, title: "Push template fields", kind: "pushtpl", storeId: sid, loading: !!sid, items: [own] });
      if (!sid) return;
      try {
        const j = await fetch(`/api/shopify-templates?storeId=${sid}`).then((r) => r.json());
        const tpls = (j.templates ?? []).map((t: { id: string; name: string; productType?: string | null }) => ({ id: t.id, label: t.productType ? `${t.name} — type: ${t.productType}` : t.name }));
        setAct((a) => a ? { ...a, loading: false, items: [own, ...tpls] } : a);
      } catch { setAct((a) => a ? { ...a, loading: false } : a); }
      return;
    }
    // v592 · Assign owner — chỉ ghi created_by trong DB FUSION, không đụng Shopify → chạy được
    // trên nhiều store cùng lúc. Danh sách seller lấy từ prop sellers (server đưa sẵn).
    if (key === "set_owner") {
      if (!isAdmin) return flash("✗ Admin only — ask an admin to assign listing owners", false);
      setPickOne("");
      setAct({
        key, title: "Assign owner", kind: "owner", storeId: "", loading: false,
        items: [{ id: "__none__", label: "— No owner (clear → unassigned) —" }, ...sellers.map((s) => ({ id: s.id, label: s.name }))],
      });
      return;
    }
    // Picker actions còn lại (template / collection / channels) — cần đúng 1 store
    const sids = selStoreIds();
    if (sids.length !== 1) return flash("✗ These actions need products from ONE store — filter by store first (template/channel/collection IDs are per store).", false);
    const storeId = sids[0];
    // Set AI template — chỉ gán nguồn facts cho AI, KHÔNG gửi gì lên Shopify.
    if (key === "set_template") {
      setPickOne("__none__");
      setAct({ key, title: "Set AI template", kind: "template", storeId, loading: true, items: [] });
      try {
        const j = await fetch(`/api/shopify-templates?storeId=${storeId}`).then((r) => r.json());
        if (!j.ok) { flash("✗ " + (j.error ?? "Load failed"), false); setAct(null); return; }
        const tpls = (j.templates ?? []).map((t: { id: string; name: string; productType?: string | null }) => ({ id: t.id, label: t.productType ? `${t.name} — type: ${t.productType}` : t.name }));
        if (!tpls.length) flash("✗ No templates for this store — create one in Manage Templates · Shopify", false);
        setAct((a) => a ? { ...a, loading: false, items: [{ id: "__none__", label: "None — auto-match by Product type" }, ...tpls] } : a);
      } catch (e) { flash("✗ " + String((e as Error)?.message ?? "Network error"), false); setAct(null); }
      return;
    }
    // collection / channels — mỗi cái 1 mục, chiều Add hay Remove chọn trong modal.
    const kind: "collection" | "publication" = key === "collection" ? "collection" : "publication";
    setPickOne(""); setPickMany(new Set()); setActMode("add");
    setAct({ key, title: kind === "collection" ? "Collection" : "Sales channels", kind, storeId, loading: true, items: [] });
    try {
      const j = await fetch(`/api/shopify-products/channels?storeId=${storeId}`).then((r) => r.json());
      if (!j.ok) { flash("✗ " + (j.error ?? "Load failed"), false); setAct(null); return; }
      const items: { id: string; label: string }[] = kind === "collection"
        ? (j.collections ?? []).map((c: { id: string; title: string }) => ({ id: c.id, label: c.title }))
        : (j.publications ?? []).map((p: { id: string; name: string }) => ({ id: p.id, label: p.name }));
      setAct((a) => a ? { ...a, loading: false, items } : a);
    } catch (e) { flash("✗ " + String((e as Error)?.message ?? "Network error"), false); setAct(null); }
  };
  const submitAct = async () => {
    if (!act) return;
    // Set AI template — chỉ gán link trong FUSION, KHÔNG đụng Shopify, KHÔNG đổi mô tả đang có.
    if (act.kind === "template") {
      if (!pickOne) return flash("✗ Pick a template", false);
      const templateId = pickOne === "__none__" ? null : pickOne;
      setAct(null); setBusy(true);
      try {
        const j = await postJSON("/api/shopify-products/set-template", { ids: Array.from(sel), templateId });
        if (j.ok) flash(`✓ ${templateId ? "Linked" : "Unlinked"} template on ${j.done} product(s)${j.skipped ? ` · ${j.skipped} skipped (other store)` : ""} — existing descriptions unchanged; run ✦ AI Optimize to rewrite them`);
        else flash("✗ " + (j.error ?? "Failed"), false);
      } catch (e) { flash("✗ " + String((e as Error)?.message ?? "Network error"), false); }
      await load();
      setBusy(false);
      return;
    }
    // v592 · Assign owner — DB-only (created_by), listing trên Shopify không đổi gì.
    if (act.kind === "owner") {
      if (!pickOne) return flash("✗ Pick a seller (or the clear option)", false);
      const userId = pickOne === "__none__" ? "" : pickOne;
      const who = userId ? (act.items.find((it) => it.id === userId)?.label ?? "seller") : "";
      setAct(null); setBusy(true);
      try {
        const j = await postJSON("/api/shopify-products/set-owner", { ids: Array.from(sel), userId });
        if (j.ok) { flash(userId ? `✓ Assigned ${j.updated} listing(s) to ${who}${j.ordersMoved ? ` · ${j.ordersMoved} past order(s) re-assigned from admin to ${who}` : ""} — seller filter & Meta Ads "Spend by seller" pick this up on next load` : `✓ Cleared owner on ${j.updated} listing(s)`); setSel(new Set()); }
        else flash("✗ " + (j.error ?? "Failed"), false);
      } catch (e) { flash("✗ " + String((e as Error)?.message ?? "Network error"), false); }
      await load();
      setBusy(false);
      return;
    }
    if (act.kind === "pushtpl") {
      const want = { full: !!parts.full, delivery: !!parts.delivery, personalization: !!parts.personalization };
      const templateId = pickOne && pickOne !== "__own__" ? pickOne : "";
      setAct(null);
      return doPushTemplate(Array.from(sel), want, templateId);
    }
    if (act.kind === "gprep") {
      const want = { sku: !!parts.sku, fields: !!parts.fields, alt: !!parts.alt };
      setAct(null);
      return doGooglePrep(Array.from(sel), want);
    }
    if (act.kind === "replace") return doFindReplace(Array.from(sel));
    if (act.kind === "tags") {
      const tags = tagInput.split(",").map((t) => t.trim()).filter(Boolean);
      if (!tags.length) return flash("✗ Enter at least one tag", false);
      const action = actMode === "add" ? "tags_add" : "tags_remove";
      const verb = actMode === "add" ? "Added" : "Removed";
      setAct(null);
      return postAction({ action, tags: tags.join(",") }, (r) => `✓ ${verb} tags on ${r.done} product(s)${r.failed ? ` · ${r.failed} failed` : ""}`);
    }
    if (act.kind === "collection") {
      if (!pickOne) return flash("✗ Pick a collection", false);
      const action = actMode === "add" ? "collection_add" : "collection_remove";
      const verb = actMode === "add" ? "Added to" : "Removed from";
      setAct(null);
      return postAction({ action, storeId: act.storeId, collectionId: pickOne }, (r) => `✓ ${verb} collection: ${r.done}${r.failed ? ` · ${r.failed} failed` : ""}${r.skipped ? ` · ${r.skipped} skipped (other store)` : ""}`);
    }
    // publication (sales channels)
    if (!pickMany.size) return flash("✗ Pick at least one", false);
    const action = actMode === "add" ? "channels_include" : "channels_exclude";
    const verb = actMode === "add" ? "Included" : "Excluded";
    setAct(null);
    return postAction({ action, storeId: act.storeId, publicationIds: Array.from(pickMany) }, (r) => `✓ ${verb} ${r.done} product(s)${r.failed ? ` · ${r.failed} failed` : ""}${r.skipped ? ` · ${r.skipped} skipped (other store)` : ""}`);
  };

  // ---- edit modal helpers ----
  const setV = (i: number, k: keyof Variant, val: string) => { if (!edit) return; const vs = edit.variants.slice(); (vs[i] as Record<string, unknown>)[k] = val; setEdit({ ...edit, variants: vs }); };

  // v264 · THÊM OPTION / VARIANT BẰNG TAY ngay trong nháp — khỏi vòng Push→Update Template→Push.
  //  · Sửa tên option + danh sách giá trị (phân tách bằng dấu phẩy).
  //  · "Rebuild variants" dựng lại đúng tổ hợp (tích Descartes) các giá trị option, GIỮ NGUYÊN
  //    price/compare/SKU của tổ hợp đã có (khớp theo chữ ký selectedOptions), tổ hợp mới để giá 0.
  //  Push tạo mới đọc thẳng p.options + p.variants.selectedOptions nên Push một phát là đủ.
  // v264b · gõ option/giá trị là TỰ xổ lại variants (bỏ nút Rebuild). options giữ nguyên đúng thứ
  // người dùng đang gõ (kể cả dòng trống); variants tính từ tích Descartes của option đã đủ tên+giá trị.
  // v765 · luật giữ variant chuyển sang lib/variant-rebuild (test được): chỉ đổi chữ thì variant đi theo vị trí — sửa tên
  // option, sửa một giá trị, xoá một ký tự rồi gõ lại đều GIỮ id Shopify / giá / SKU; tổ hợp mới lấy giá của variant gần nhất.
  const recompute = (raw: { name: string; position: number; values: string[] }[]) => {
    if (!edit) return;
    const options = raw.map((o, i) => ({ ...o, position: i + 1 }));
    const opts = completeOptions(options);
    if (!opts.length) {
      const keep = edit.variants[0];
      setEdit({ ...edit, options, variants: [{ id: keep?.id ?? "", title: "Default Title", selectedOptions: [], price: keep?.price ?? "0", compareAtPrice: keep?.compareAtPrice ?? null, sku: keep?.sku ?? "", inventoryQty: keep?.inventoryQty ?? null, barcode: keep?.barcode ?? "" }] });
      return;
    }
    // v670 · TỰ SINH SKU cho tổ hợp MỚI theo khuôn SKU có sẵn của listing:
    // tiền tố chung theo đoạn "-" (vd TLW-0651) + mã viết tắt từng giá trị option
    // (Hardcover 11''x8.5'' → HAR11X85, Glossy → GLO) → TLW-0651-HAR11X85-GLO. Trùng thì thêm -2.
    // Seller sửa tay được; SKU mới nhớ vào SKU mapping thì đơn mới tự khớp nhà in.
    const oldSkus = edit.variants.map((v) => (v.sku || "").trim()).filter(Boolean);
    const skuBase = (() => {
      if (!oldSkus.length) return "";
      const segs = oldSkus.map((x) => x.split("-"));
      let n = 0;
      while (n < segs[0].length && segs.every((sg) => sg[n] !== undefined && sg[n] === segs[0][n])) n++;
      return segs[0].slice(0, n).join("-");
    })();
    const abbr = (val: string) => val.toUpperCase().replace(/['"‘’“”]/g, "")
      .split(/[^A-Z0-9.]+/).filter(Boolean)
      .map((w) => (/^[0-9.X]+$/.test(w) ? w.replace(/\./g, "") : w.slice(0, 3))).join("").slice(0, 10);
    // v670 · giá tổ hợp mới = giá variant đầu khi không có variant nào gần (không để 0 — Save là push thẳng, giá $0 lên live rất nguy).
    const basePrice = edit.variants[0]?.price ?? "0";
    const built = rebuildVariants<Variant>({
      prevOptions: edit.options, prevVariants: edit.variants, nextOptions: options, origVariants: origVariants.current,
      blank: (so) => ({ id: "", title: "", selectedOptions: so, price: basePrice, compareAtPrice: null, sku: "", inventoryQty: null, barcode: "" }),
    });
    const taken = new Set(built.variants.map((v) => (v.sku || "").trim()).filter(Boolean));
    oldSkus.forEach((x) => taken.add(x));
    const genSku = (so: SelOpt[]) => {
      if (!skuBase) return "";
      let x = [skuBase, ...so.map((y) => abbr(y.value)).filter(Boolean)].join("-");
      if (taken.has(x)) { let i = 2; while (taken.has(`${x}-${i}`)) i++; x = `${x}-${i}`; }
      taken.add(x);
      return x;
    };
    const variants: Variant[] = built.variants.map((v, i) => (built.fresh[i] ? { ...v, sku: genSku(v.selectedOptions) } : v));
    setEdit({ ...edit, options, variants });
  };
  const setOptName = (i: number, name: string) => { if (!edit) return; recompute((edit.options ?? []).map((o, k) => k === i ? { ...o, name } : o)); };
  const setOptValues = (i: number, csv: string) => { if (!edit) return; recompute((edit.options ?? []).map((o, k) => k === i ? { ...o, values: csv.split(",").map((v) => v.trim()).filter(Boolean) } : o)); };
  const addOption = () => { if (!edit) return; const os = (edit.options ?? []); if (os.length >= 3) return; recompute([...os, { name: os.length === 0 ? "Size" : "", position: os.length + 1, values: [] }]); };
  const delOption = (i: number) => { if (!edit) return; recompute((edit.options ?? []).filter((_, k) => k !== i)); };
  const setAllPrices = (val: string) => { if (!edit || !val) return; setEdit({ ...edit, variants: edit.variants.map((v) => ({ ...v, price: val })) }); };
  const delImg = (i: number) => { if (!edit) return; setEdit({ ...edit, images: edit.images.filter((_, k) => k !== i) }); };
  const moveImg = (i: number, dir: -1 | 1) => { if (!edit) return; const j = i + dir; if (j < 0 || j >= edit.images.length) return; const a = edit.images.slice(); [a[i], a[j]] = [a[j], a[i]]; setEdit({ ...edit, images: a }); };
  // v200 · kéo-thả đổi thứ tự ảnh (đồng bộ UI với Edit listing bên Etsy) — thả ảnh A vào vị trí B.
  const moveImgTo = (from: number, to: number) => { if (!edit || from === to) return; const a = edit.images.slice(); const [x] = a.splice(from, 1); a.splice(to, 0, x); setEdit({ ...edit, images: a }); };
  const addImg = async () => { if (!edit) return; const url = await askPrompt({ title: "Add image by URL", message: "Paste an image URL (https://...)", input: { placeholder: "https://…" } }); if (!url || !/^https?:\/\//i.test(url)) return; setEdit((e) => e ? { ...e, images: [...e.images, { id: "", src: url.trim(), altText: "", position: e.images.length + 1 }] } : e); };
  // v205 · nhận NHIỀU file 1 lần — upload lần lượt, ảnh nào xong nối ngay vào cuối lưới.
  const uploadImg = async (files: FileList | File[] | null | undefined) => {
    if (!edit) return;
    const list = (files ? Array.from(files) : []).filter((f) => f && f.type.startsWith("image/"));
    if (!list.length) return;
    setBusy(true);
    let ok = 0, fail = 0;
    for (const file of list) {
      try {
        const fd = new FormData(); fd.append("file", file);
        const j = await fetch("/api/product-image/upload", { method: "POST", body: fd }).then((r) => r.json());
        if (j.ok && j.url) { setEdit((e) => e ? { ...e, images: [...e.images, { id: "", src: j.url, altText: "", position: e.images.length + 1 }] } : e); ok++; }
        else fail++;
      } catch { fail++; }
    }
    if (list.length > 1) flash(fail ? `✓ Uploaded ${ok}/${list.length} — ${fail} failed` : `✓ Uploaded ${ok} images`, fail === 0);
    else if (fail) flash("✗ Upload failed", false);
    setBusy(false);
  };

  return (
    <div style={{ maxWidth: 1180, margin: "0 auto", padding: "0 4px" }}>
      {/* Hero */}
      <div style={{ ...card, padding: "18px 22px", marginBottom: 14, display: "flex", alignItems: "center", gap: 14, background: "linear-gradient(90deg,#F3FBF6,#fff)" }}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/marketplaces/shopify.png" alt="Shopify" width={42} height={42} style={{ width: 42, height: 42, objectFit: "contain", display: "block", flexShrink: 0 }} />
        <div style={{ flex: 1 }}>
          <div style={{ fontSize: 19, fontWeight: 800 }}>Manage Products · Shopify</div>
        </div>
        {/* v756 · tạo listing TỪ ĐẦU (sách, lịch, pijama… không có nguồn Etsy / Woo) — admin và seller.
            Seller chọn được store của mình và store được share. */}
        {canEdit && stores.length > 0 && <button disabled={busy} onClick={openNew} title="Create a new draft listing from scratch — add photos and prices, then Push to Shopify" style={{ ...ghost, padding: "9px 14px" }}>+ New product</button>}
        {/* v769 · seller cũng có ô chọn store (khi được gắn từ 2 store) và nút Sync (user: "bổ sung nút sync cho seller";
            server /sync vốn chỉ cho store của mình hoặc được share). Người chỉ-xem không có Sync. */}
        {stores.length > 0 && ((canEdit && isAdmin) || stores.length > 1 || canEdit) && (
          <span style={{ display: "inline-flex", gap: 8, alignItems: "center" }}>
            {((canEdit && isAdmin) || stores.length > 1) && (
            <select value={storeFilter} onChange={(e) => setStoreFilter(e.target.value)} title="Store shown in the list and used by Sync" aria-label="Store" style={{ ...ctl, maxWidth: 170 }}>
              {stores.length === 0 && <option value="">No Shopify store</option>}
              {stores.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              {stores.length > 1 && <option value="">All stores</option>}
            </select>
            )}
            {canEdit && <button disabled={busy} onClick={doSync} title="Read this store again from Shopify: status, store links and edits made in Shopify. Listings with edits not pushed yet keep your version." style={{ ...pill(SHOP_GREEN, "#fff"), opacity: busy ? .6 : 1 }}>⟳ Sync from Shopify</button>}
          </span>
        )}
        {!isAdmin && <span style={{ fontSize: 11.5, fontWeight: 700, color: "#1F6F45", background: "#E9F7EF", borderRadius: 999, padding: "4px 12px" }}>Your listings · edit images, custom options, price & variants</span>}
      </div>

      {/* ── FILTERS ── hàng 1: tìm & lọc · hàng 2: kết quả + chọn. Tách 2 tầng cho khỏi rối. */}
      <div style={{ ...card, padding: "12px 14px", marginBottom: 12 }}>
        {/* Hàng 1: ô tìm kiếm full-width. Hàng 2: các bộ lọc tự xuống dòng. */}
        <input value={kw} onChange={(e) => setKw(e.target.value)} placeholder="Search title / handle / ID" style={{ ...fctl, width: "100%", maxWidth: "none", marginBottom: 8 }} />
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
          {/* v631 · seller-lite: ẩn mọi bộ lọc quản trị — seller chỉ còn Search + Status */}
          {isAdmin && showSellerFilter && (
            <select value={sellerFilter} onChange={(e) => setSellerFilter(e.target.value)} title="Seller — by listing owner (source Etsy seller), not store owner" style={fsel(!!sellerFilter)}>
              <option value="">All sellers</option>
              {/* v601 · gom listing CHƯA CÓ CHỦ (created_by trống) — chọn hết rồi Assign owner một phát */}
              <option value="__noowner__">— No owner (unassigned) —</option>
              {sellerOptions.map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
          )}
          {isAdmin && (<>
          {/* v749 · nhiều store: đã có ô chọn store ở góc trên (cùng state) → ẩn ô trùng ở đây */}
          {!storeCtx && (
          <select value={storeFilter} onChange={(e) => setStoreFilter(e.target.value)} title="Store" style={fsel(!!storeFilter)}>
            <option value="">All stores</option>{storesForFilter.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
          )}
          <select value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)} title="Product type" style={fsel(!!typeFilter)}>
            <option value="">All types</option><option value="__none__">— No product type —</option>{typeOptions.map((t) => <option key={t} value={t}>{t}</option>)}
          </select>
          <select value={categoryFilter} onChange={(e) => setCategoryFilter(e.target.value)} title="Category" style={fsel(!!categoryFilter)}>
            <option value="">All categories</option><option value="__none__">— No category —</option>{categoryOptions.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
          <select value={collectionFilter} onChange={(e) => setCollectionFilter(e.target.value)} title="Collection" style={fsel(!!collectionFilter)}>
            <option value="">All collections</option><option value="__none__">— Not in any collection —</option>{collectionOptions.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
          </>)}
          <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} title="Shopify status" style={fsel(!!statusFilter)}>
            <option value="">All status</option>
            {(statusOptions.length ? statusOptions : ["ACTIVE", "DRAFT", "ARCHIVED"]).map((st) => (
              <option key={st} value={st}>{st.charAt(0) + st.slice(1).toLowerCase()}</option>
            ))}
          </select>
          {isAdmin && (<>
          <select value={aiFilter} onChange={(e) => setAiFilter(e.target.value as "" | "todo" | "done" | "unpushed" | "stale")} title="AI Optimize status — pick 'Not optimized yet' so you never pay to rewrite the same listing twice" style={fsel(!!aiFilter, "#5B3FBF", "#C9B8F5", "#F8F6FF")}>
            <option value="">AI: all</option>
            <option value="todo">✦ Not optimized yet</option>
            <option value="done">✦ AI optimized</option>
            <option value="unpushed">✦ Optimized · not pushed</option>
            <option value="stale">✦ AI older than 24h / failed</option>
          </select>
          <select value={feedFilter} onChange={(e) => setFeedFilter(e.target.value as "" | "todo" | "done" | "stale")} title="Google Merchant feed copy — pick 'No feed copy yet' to see exactly which listings Export supplemental feed would skip" style={fsel(!!feedFilter, "#1F6F45", "#BFE3CD", "#F3FBF6")}>
            <option value="">Feed: all</option>
            <option value="todo">No feed copy yet</option>
            <option value="done">Feed copy ready</option>
            <option value="stale">Feed older than last AI run</option>
          </select>
          {/* v127: lọc đúng những listing còn thiếu SKU / alt để chỉ chạy lại đúng chỗ đó,
              khỏi bắn cả 135 con qua vision lần nữa. */}
          <select value={prepFilter} onChange={(e) => setPrepFilter(e.target.value as "" | "sku" | "alt" | "done")} title="Google prep status — pick 'Missing image alt' to select only the listings that still need a vision run" style={fsel(!!prepFilter, "#1F6F45", "#BFE3CD", "#F3FBF6")}>
            <option value="">Prep: all</option>
            <option value="sku">Missing SKU</option>
            <option value="alt">Missing image alt</option>
            <option value="done">SKU + alt complete</option>
          </select>
          {/* v177: policy scan — HIGH bị chặn ở Push cho tới khi sửa sạch */}
          <select value={riskFilter} onChange={(e) => setRiskFilter(e.target.value as "" | "high" | "medium" | "clean" | "unchecked")} title="Trademark & policy scan result — run 'Scan trademark & policy risks' in More actions first" style={fsel(!!riskFilter, "#B42318", "#F3C9C9", "#FEF3F2")}>
            <option value="">Risk: all</option>
            <option value="high">⛔ High risk</option>
            <option value="medium">⚠ Medium</option>
            <option value="clean">✓ Clean</option>
            <option value="unchecked">Not scanned yet</option>
          </select>
          {/* Lọc listing có / không có video */}
          <select value={videoFilter} onChange={(e) => setVideoFilter(e.target.value as "" | "has" | "no")} title="Video attached to the listing" style={fsel(!!videoFilter, "#4338CA", "#C7CFF5", "#F1F3FF")}>
            <option value="">Video: all</option>
            <option value="has">Has video</option>
            <option value="no">No video</option>
          </select>
          {/* v456 · lọc theo Meta ads — "not" = chưa từng export/push ads kit (không có 📣 ADS) */}
          <select value={adsFilter} onChange={(e) => setAdsFilter(e.target.value as "" | "ran" | "not")} title="Meta ads status — pick 'Not advertised yet' to find the next batch for the Ads Kit" style={fsel(!!adsFilter, "#1D4ED8", "#BFD3F5", "#F2F7FF")}>
            <option value="">Ads: all</option>
            <option value="not">Not advertised yet</option>
            <option value="ran">📣 Advertised</option>
          </select>
          </>)}
        </div>

        <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center", marginTop: 10, paddingTop: 10, borderTop: "1px dashed var(--line)" }}>
          <span style={{ fontSize: 12.5, fontWeight: 700 }}>{filtered.length}</span>
          <span style={{ fontSize: 12.5, color: "var(--muted)" }}>{anyFilter ? `of ${rows.length} products match` : "products"}</span>
          {/* v184: đang xem đúng 1 listing nhảy từ Manage Products · Etsy qua — bấm × để xem lại tất cả */}
          {pidFilter && (
            <button onClick={() => setPidFilter("")} title="Showing only the listing linked from Manage Products · Etsy — click to show all"
              style={{ display: "inline-flex", alignItems: "center", gap: 5, border: "1px solid #DCE6FB", background: "#F8FAFF", color: "var(--blue)", borderRadius: 999, padding: "3px 10px", fontSize: 11.5, fontWeight: 700, cursor: "pointer" }}>🔗 Linked listing ×</button>
          )}
          {anyFilter && <button onClick={clearFilters} style={{ ...linkBtn("var(--blue)"), fontSize: 12, whiteSpace: "nowrap", flex: "0 0 auto" }}>Clear filters</button>}
          <div style={{ flex: 1 }} />
          {isAdmin && sel.size > 0 && <span style={{ fontSize: 12.5, fontWeight: 700, color: SHOP_GREEN }}>{sel.size} selected</span>}
          {isAdmin && <button onClick={() => setSel(new Set(filtered.map((r) => r.id)))} disabled={!filtered.length} title="Select every product matching the filters above — not just this page" style={{ ...ghost, padding: "7px 12px", fontSize: 12.5, opacity: filtered.length ? 1 : .5 }}>Select all {filtered.length}</button>}
          {isAdmin && sel.size > 0 && <button onClick={() => setSel(new Set())} style={{ ...ghost, padding: "7px 12px", fontSize: 12.5 }}>Clear selection</button>}
        </div>
      </div>

      {/* ── ACTION BAR ── xếp theo đúng thứ tự làm việc: ① viết nội dung → ② đẩy lên Shopify → ③ sửa khác */}
      {sel.size > 0 && (
        <div style={{ ...card, padding: "10px 12px", marginBottom: 12, display: "flex", gap: 6, flexWrap: "nowrap", alignItems: "center", background: "#F3FBF6", borderColor: "#CDEFD8" }}>
          <span style={{ fontSize: 13, fontWeight: 800, color: SHOP_GREEN, whiteSpace: "nowrap", flexShrink: 0 }}>{sel.size} selected</span>

          {canEdit && (
            <span style={grp}>
              {/* Ô này là NGUỒN DUY NHẤT cho mọi hành động AI của trang: AI Optimize, feed copy, alt text.
                  Model nào đọc được ảnh thì có dấu 👁 — alt text chỉ dùng được model có dấu đó. */}
              <select value={aiModel} onChange={(e) => chooseModel(e.target.value)} title="AI model for every AI action on this page (Optimize, feed copy, image alt). 👁 = can read images, required for image alt text. Avoid ':free' models, they get rate-limited." style={{ ...fctl, maxWidth: 145 }}>
                <option value="">Model: Default</option>{aiModels.map((m) => <option key={m.id} value={m.id}>{visionIds.has(m.id) ? "👁 " : ""}{m.name}</option>)}
              </select>
              {selDone > 0 && (
                <button disabled={busy} title="Deselect listings AI has already rewritten — don't pay to write the same content twice" onClick={() => setSel(new Set(rows.filter((r) => sel.has(r.id) && !r.aiAt).map((r) => r.id)))} style={{ ...ghost, padding: "8px 11px", fontSize: 12.5, borderColor: "#D7CCF5", color: "#5B3FBF" }}>Skip {selDone} done</button>
              )}
              <button disabled={busy} onClick={() => doAiOptimize()} style={{ ...pill("linear-gradient(135deg,#7C5CFF,#6D48C9)", "#fff"), padding: "8px 11px", opacity: busy ? .6 : 1 }}>✦ AI Optimize{selTodo !== sel.size ? ` (${sel.size})` : ""}</button>
            </span>
          )}

          {canEdit && (
            <span style={grp}>
              <button disabled={busy || !selDirty} title={selDirty ? `Push ${selDirty} edited listing(s) to Shopify` : "Nothing edited in this selection — run AI Optimize or Edit first"} onClick={() => {
                const ids = rows.filter((r) => sel.has(r.id) && r.dirty).map((r) => r.id);
                if (!ids.length) return flash("✗ No edited (unpushed) products in selection", false);
                doPush(ids);
              }} style={{ ...pill("linear-gradient(135deg,#B7791F,#96610F)", "#fff"), padding: "8px 11px", opacity: busy || !selDirty ? .45 : 1 }}>⬆ Push to Shopify{selDirty ? ` (${selDirty})` : ""}</button>
              {/* v286 · Stage sang Manage Products Amazon (như Etsy → Shopify). */}
              <button disabled={busy || !sel.size} title="Stage the selected listings into Manage Products Amazon (like Etsy → Shopify). Already-pushed listings are skipped. Nothing is written to Shopify." onClick={() => pushToAmazon(Array.from(sel))}
                style={{ ...pill("#FF9900", "#111"), padding: "8px 11px", opacity: busy || !sel.size ? .45 : 1 }}><AmazonLogo size={15} color="#111" /> Push to Amazon{sel.size ? ` (${sel.size})` : ""}</button>
              {/* v287 · Run pipeline: AI → Push → Google prep → Feed → Active → Amazon, một nút.
                  v289 · Update Template / Export Pinterest dọn vào More actions. */}
              <button disabled={busy || !sel.size} title="Run the whole finishing chain on the selection: AI Optimize → Push to Shopify → Google prep (SKU + fields + alt) → Feed copy → Set Active → Push to Amazon + AI Amazon copy. Steps are configurable; already-done items are skipped." onClick={() => setPipeOpen(true)}
                style={{ ...pill("linear-gradient(135deg,#1F6F45,#0E4429)", "#fff"), padding: "8px 11px", opacity: busy || !sel.size ? .45 : 1 }}>⚡ Run pipeline{sel.size ? ` (${sel.size})` : ""}</button>
            </span>
          )}

          {canEdit && (
            <span style={grp}>
              <div style={{ position: "relative" }}>
                <button disabled={busy} onClick={() => setActionsOpen((v) => !v)} style={{ ...ghost, padding: "8px 12px", fontSize: 12.5 }}>More actions ▾</button>
                {/* v118: 4 cột ngang → 1 cột DỌC. Bốn cột rộng hơn màn hình nên tràn sang phải,
                    phải kéo ngang mới thấy hết. Neo right:0 để menu mở về bên trái, không tràn mép. */}
                {actionsOpen && (
                  // v179: 1 cột hẹp phải cuộn → PANEL RỘNG 2 CỘT hiện trọn mọi lệnh, không cuộn,
                  // không bị viewport cắt (maxWidth theo màn hình, tự co về 1 cột khi quá hẹp).
                  <div style={{ position: "absolute", top: "calc(100% + 6px)", right: 0, zIndex: 30, width: "min(680px, calc(100vw - 48px))", background: "#fff", border: "1px solid var(--line)", borderRadius: 14, boxShadow: "0 12px 36px rgba(0,0,0,.14)", padding: 12, display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))", gap: "4px 16px" }} onMouseLeave={() => setActionsOpen(false)}>
                    {ACTION_GROUPS.map((g) => (
                      <div key={g.title} style={{ padding: 2, minWidth: 0 }}>
                        <div style={{ fontSize: 10.5, fontWeight: 800, letterSpacing: .6, textTransform: "uppercase", color: "var(--muted)", padding: "6px 8px 4px", borderBottom: "1px solid var(--line)", marginBottom: 3 }}>{g.title}</div>
                        {g.items.filter((a) => a.key !== "set_owner" || isAdmin).map((a) => (
                          <button key={a.key} disabled={busy} onClick={() => runAction(a.key)} style={{ display: "block", width: "100%", textAlign: "left", padding: "8px 10px", fontSize: 13, lineHeight: 1.35, border: "none", background: "none", borderRadius: 8, cursor: "pointer", color: a.danger ? "var(--red)" : "var(--ink)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }} onMouseEnter={(e) => (e.currentTarget.style.background = "#F3F5F8")} onMouseLeave={(e) => (e.currentTarget.style.background = "none")} title={a.label}>{a.label}</button>
                        ))}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </span>
          )}

        </div>
      )}

      {/* Thanh tiến độ — chạy theo lô nên phải thấy được đang tới đâu */}
      {prog && (
        <div style={{ ...card, padding: "12px 16px", marginBottom: 12, borderColor: "#D7CCF5", background: "#F8F6FF" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 10, fontSize: 13, fontWeight: 700, color: "#5B3FBF", marginBottom: 8 }}>
            <span style={{ display: "inline-block", width: 13, height: 13, border: "2px solid #C9B8F5", borderTopColor: "#7C5CFF", borderRadius: "50%", animation: "fusionSpin .7s linear infinite" }} />
            <span>{prog.label}… {prog.done}/{prog.total}</span>
            <div style={{ flex: 1 }} />
            {prog.fail > 0 && <span style={{ color: "#C0392B", fontWeight: 700 }}>{prog.fail} failed</span>}
            <span style={{ color: "var(--muted)", fontWeight: 600 }}>{Math.round((prog.done / Math.max(1, prog.total)) * 100)}%</span>
          </div>
          <div style={{ height: 7, borderRadius: 999, background: "#E7E0FB", overflow: "hidden" }}>
            <div style={{ height: "100%", width: `${Math.round((prog.done / Math.max(1, prog.total)) * 100)}%`, background: "linear-gradient(90deg,#7C5CFF,#6D48C9)", borderRadius: 999, transition: "width .3s ease" }} />
          </div>
          <div style={{ fontSize: 11.5, color: "var(--muted)", marginTop: 7 }}>Running in small batches — keep this tab open until it finishes.</div>
          <style>{"@keyframes fusionSpin{to{transform:rotate(360deg)}}"}</style>
        </div>
      )}

      {/* v445b · flash = toast nổi (zIndex trên mọi modal) — trước đây inline đầu trang, mở modal là bị che. */}
      {msg && <div style={{ position: "fixed", top: 16, left: "50%", transform: "translateX(-50%)", zIndex: 6000, maxWidth: "min(720px, 92vw)", fontSize: 13, fontWeight: 600, padding: "12px 18px", borderRadius: 12, boxShadow: "0 6px 24px rgba(16,24,40,.18)", background: msg.ok ? "#EAF7F0" : "#FDECEC", color: msg.ok ? "#158A57" : "#C0392B", border: `1px solid ${msg.ok ? "#C7EAD8" : "#F5CFCF"}` }}>{msg.text}</div>}

      {/* v689 · modal xem nhanh video (click thumbnail cột Video) — click nền tối hoặc ✕ để đóng */}
      {vidView && (
        <div onClick={() => setVidView(null)} style={{ position: "fixed", inset: 0, background: "rgba(10,14,20,.78)", zIndex: 5500, display: "flex", alignItems: "center", justifyContent: "center", padding: 24 }}>
          <div onClick={(e) => e.stopPropagation()} style={{ position: "relative", maxWidth: "min(480px, 92vw)", width: "100%" }}>
            <div style={{ color: "#fff", fontSize: 13, fontWeight: 700, marginBottom: 8, paddingRight: 36, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{vidView.title}</div>
            <video src={vidView.url} controls autoPlay playsInline style={{ width: "100%", maxHeight: "78vh", borderRadius: 14, background: "#000", display: "block" }} />
            <button onClick={() => setVidView(null)} title="Close" style={{ position: "absolute", top: -6, right: -6, width: 30, height: 30, borderRadius: 999, border: "none", background: "#fff", fontSize: 15, cursor: "pointer", boxShadow: "0 4px 14px rgba(0,0,0,.3)" }}>✕</button>
          </div>
        </div>
      )}

      {/* Sản phẩm AI viết hỏng + LÝ DO THẬT — không đoán mò nữa. Retry chỉ chạy lại đúng mấy con này. */}
      {/* v187: khung này dùng chung cho 2 loại nội dung — LỖI thật (đỏ) và KẾT QUẢ policy audit (vàng).
          Nhận diện: doPolicyAi ghi mọi finding với tiền tố "HIGH — " / "MEDIUM — ". Nếu TẤT CẢ các dòng
          đều là finding ⇒ đây là kết quả audit, KHÔNG phải lỗi: đổi tiêu đề, đổi nút (Re-check thay vì
          Retry chạy nhầm AI Optimize), bỏ đoạn hướng dẫn 429/402. */}
      {fails.length > 0 && !prog && (() => {
        const isPolicy = fails.every((f) => /^(HIGH|MEDIUM|LOW) — /.test(f.error));
        const hasHigh = fails.some((f) => f.error.startsWith("HIGH"));
        const bd = isPolicy && !hasHigh ? "#F0D897" : "#F5CFCF";
        const bg = isPolicy && !hasHigh ? "#FFFDF3" : "#FFF8F8";
        const fg = isPolicy && !hasHigh ? "#8A5A00" : "#C0392B";
        return (
        <div style={{ ...card, padding: "12px 16px", marginBottom: 12, borderColor: bd, background: bg }}>
          <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 8 }}>
            <b style={{ fontSize: 13, color: fg }}>
              {isPolicy
                ? `Policy audit — ${fails.length} listing(s) with findings (the check itself succeeded)`
                : `${fails.length} listing(s) failed after 3 attempts`}
            </b>
            <div style={{ flex: 1 }} />
            {canEdit && (isPolicy
              ? <button disabled={busy} onClick={() => doPolicyAi(fails.map((f) => f.id))} style={{ ...pill("linear-gradient(135deg,#B42318,#8E1A12)", "#fff"), padding: "7px 13px", fontSize: 12.5, opacity: busy ? .6 : 1 }}>↻ Re-check policy</button>
              : <button disabled={busy} onClick={() => doAiOptimize(fails.map((f) => f.id))} style={{ ...pill("linear-gradient(135deg,#7C5CFF,#6D48C9)", "#fff"), padding: "7px 13px", fontSize: 12.5, opacity: busy ? .6 : 1 }}>↻ Retry failed</button>)}
            <button onClick={() => setFails([])} style={{ ...ghost, padding: "7px 12px", fontSize: 12.5 }}>Dismiss</button>
          </div>
          <div style={{ maxHeight: 210, overflowY: "auto", display: "flex", flexDirection: "column", gap: 6 }}>
            {fails.map((f) => (
              <div key={f.id} style={{ fontSize: 12, lineHeight: 1.45, borderTop: `1px solid ${isPolicy && !hasHigh ? "#F0E4C0" : "#F5DEDE"}`, paddingTop: 6 }}>
                <div style={{ fontWeight: 700 }}>{f.title.slice(0, 70)}</div>
                <div style={{ color: f.error.startsWith("HIGH") ? "#C0392B" : isPolicy ? "#8A5A00" : "#C0392B", wordBreak: "break-word" }}>{f.error}</div>
              </div>
            ))}
          </div>
          {isPolicy ? (
            <div style={{ fontSize: 11.5, color: "var(--muted)", marginTop: 8 }}>
              <b>MEDIUM</b> = warning only, Push is NOT blocked — apply the fix via Edit if you agree with it.
              {" "}<b>HIGH</b> = Push is blocked until you apply the fixes and re-run the check.
              {" "}Listings not shown here came back <b>clean</b>.
            </div>
          ) : (
            <div style={{ fontSize: 11.5, color: "var(--muted)", marginTop: 8 }}>
              <b>429 / rate limit</b> → the AI model is throttling you: pick a paid model instead of a <code>:free</code> one, or retry in a few minutes.
              {" "}<b>402 / credit</b> → top up OpenRouter. <b>timeout</b> → the model is too slow, switch to a faster one.
              {" "}<b>server cut off mid-run</b> → not an AI error: the request ran past its time limit and was killed. Select fewer listings and press Retry failed.
            </div>
          )}
        </div>
        );
      })()}

      {/* Table */}
      <div style={{ ...card, overflow: "hidden" }}>
        {/* v182: tableLayout fixed — bảng LUÔN đúng 100% bề ngang, cột Actions không bao giờ bị cắt khuất.
            Cột Title là cột co giãn (không đặt width), các cột còn lại width cố định. */}
        <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13, tableLayout: "fixed" }}>
          <thead>
            <tr style={{ background: "#FAFBFC", color: "var(--muted)", fontSize: 11.5, textTransform: "uppercase" }}>
              {/* v194: cân lại cột — Title là cột auto ăn phần còn lại (to nhất), cột phụ chuyển sang %
                  nhỏ để không chèn ép Title như v182 (title từng bị bóp mỗi từ một dòng). */}
              {/* v631 · seller-lite: chỉ còn Image · Video · Title · Price · Status · Actions (6 cột) */}
              {isAdmin && <th style={{ padding: "10px 12px", textAlign: "left", width: 34 }}><input type="checkbox" checked={allChecked} onChange={toggleAll} /></th>}
              <th style={{ padding: "10px 6px", textAlign: "left", width: 54 }}>Image</th>
              <th style={{ padding: "10px 6px", textAlign: "left", width: 50 }} title="Has a video attached?">Video</th>
              <th style={{ padding: "10px 8px", textAlign: "left" }}>Title</th>
              {/* v682 · Store/Seller (kèm chip nguồn Etsy) + 2 cột Orders/Etsy mở cho CẢ SELLER —
                  seller cần biết mẫu nào bán chạy để chọn design chạy ads. */}
              <th style={{ padding: "10px 8px", textAlign: "left", width: "11%" }}>Store / Seller</th>
              {isAdmin && (<>
              <th style={{ padding: "10px 8px", textAlign: "left", width: "9%" }}>Type / Category</th>
              <th style={{ padding: "10px 8px", textAlign: "left", width: "8%" }}>Collections</th>
              <th style={{ padding: "10px 8px", textAlign: "left", width: "9%" }}>Template</th>
              <th style={{ padding: "10px 8px", textAlign: "center", width: 175 }} title="What has already been run on this listing — line 1 AI Optimize, line 2 Merchant Center feed copy, line 3 variant SKUs and image alt text">Pipeline</th>
              </>)}
              <th onClick={() => { setSortOrders((v) => !v); setSortEtsy(false); }} title="Orders sold · click to sort high → low" style={{ padding: "10px 8px", textAlign: "right", width: 66, cursor: "pointer", userSelect: "none", color: sortOrders ? "#2952B3" : undefined }}>Orders{sortOrders ? " ↓" : " ⇅"}</th>
              {/* v596 · đơn của listing ETSY gốc — tham khảo để chọn design đưa vào ads (khớp theo title) */}
              <th onClick={() => { setSortEtsy((v) => !v); setSortOrders(false); }} title="Orders of the ORIGINAL Etsy listing (reference, matched by title) · click to sort high → low" style={{ padding: "10px 8px", textAlign: "right", width: 56, cursor: "pointer", userSelect: "none", color: sortEtsy ? "#B45309" : "#C77B3B" }}>Etsy{sortEtsy ? " ↓" : " ⇅"}</th>
              <th style={{ padding: "10px 8px", textAlign: "right", width: 84 }}>Price</th>
              <th style={{ padding: "10px 8px", textAlign: "center", width: 70 }}>Status</th>
              <th style={{ padding: "10px 12px", textAlign: "right", width: 100 }}>Actions</th>
            </tr>
          </thead>
          <tbody>
            {loading && <tr><td colSpan={isAdmin ? 14 : 9} style={{ padding: 30, textAlign: "center", color: "var(--muted)" }}>Loading…</td></tr>}
            {!loading && paged.length === 0 && <tr><td colSpan={isAdmin ? 14 : 9} style={{ padding: 30, textAlign: "center", color: "var(--muted)" }}>{isAdmin ? <>No products. Pick a store, then hit <b>Sync from Shopify</b>.</> : <>No listings assigned to you yet — ask an admin to assign your listings (Assign owner).</>}</td></tr>}
            {paged.map((r) => (
              <tr key={r.id} style={{ borderTop: "1px solid var(--line)" }}>
                {isAdmin && <td style={{ padding: "10px 12px" }}><input type="checkbox" checked={sel.has(r.id)} onChange={() => toggle(r.id)} /></td>}
                <td style={{ padding: "8px 6px" }}><ThumbZoom src={r.mainImage} images={r.imageUrls} alt={r.title} size={42} radius={8} border /></td>
                <td style={{ padding: "8px 6px" }}>
                  {r.videoThumbUrl ? (
                    // v689 · click thumbnail → mở modal XEM video ngay (không phải mò vào Video Library)
                    <div title={`Video #${r.videoCode}${r.videoPushed ? " · pushed to Shopify" : ""} — click to watch`}
                      onClick={() => { if (r.videoPublicUrl) setVidView({ url: r.videoPublicUrl, title: `#${r.videoCode} · ${r.title}` }); else flash("✗ This video has no public URL yet — open it in the Video Library", false); }}
                      style={{ position: "relative", width: 42, height: 42, cursor: "pointer" }}>
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={r.videoThumbUrl} alt="" style={{ width: 42, height: 42, objectFit: "cover", borderRadius: 8, border: r.videoPushed ? "1px solid var(--line)" : "2px solid #E0A93B", display: "block", background: "#0B1220" }} />
                      <span style={{ position: "absolute", inset: 0, display: "flex", alignItems: "center", justifyContent: "center", pointerEvents: "none" }}>
                        <span style={{ width: 18, height: 18, borderRadius: 999, background: "rgba(0,0,0,.55)", display: "flex", alignItems: "center", justifyContent: "center" }}>
                          <svg width="9" height="9" viewBox="0 0 24 24" fill="#fff"><path d="M8 5v14l11-7z" /></svg>
                        </span>
                      </span>
                    </div>
                  ) : <span style={{ color: "var(--faint)", fontSize: 15 }}>–</span>}
                </td>
                <td style={{ padding: "8px", minWidth: 250 }}>
                  {/* v203 · click thẳng title để mở Edit (giống Shopify admin), bỏ nút Edit riêng */}
                  <div onClick={() => canEdit && openEdit(r.id)} title={canEdit ? "Click to edit" : undefined}
                    style={{ fontWeight: 600, display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap", minWidth: 0, cursor: canEdit ? "pointer" : "default", color: canEdit ? "var(--blue)" : "inherit" }}>{r.title.slice(0, 70)}{r.dirty && <span title="Has unsaved edits — not pushed yet" style={{ fontSize: 10, fontWeight: 800, color: "#B7791F", background: "#FFF6E6", padding: "1px 6px", borderRadius: 999 }}>EDITED</span>}</div>
                  <div style={{ fontSize: 11.5, color: "var(--muted)" }}>{r.variantCount} variants · {r.imageCount} images{r.totalInventory != null ? ` · inv ${r.totalInventory}` : ""}{r.optionsSummary ? ` · ${r.optionsSummary}` : ""}</div>
                  {/* v276 · Product ID để dán nhanh vào Video Library (attach listing bằng ID, khỏi search tên). Click = copy. */}
                  {/* v645 · GỌN 1 DÒNG: ID rút còn 8 ký tự (click vẫn copy FULL), GMC + nút copy variant
                      cùng hàng, không wrap — hết cảnh mỗi id chiếm 4 dòng làm vỡ layout bảng. */}
                  <div style={{ fontSize: 10.5, fontFamily: "monospace", marginTop: 2, display: "flex", alignItems: "center", gap: 10, whiteSpace: "nowrap" }}>
                    <span onClick={(e) => { e.stopPropagation(); navigator.clipboard?.writeText(r.id); flash("✓ Copied " + r.id, true); }}
                      title={`${r.id}\nClick to copy FUSION product ID`} style={{ color: "var(--muted)", cursor: "pointer" }}>
                      <span style={{ opacity: .55 }}>ID</span> {r.id.slice(0, 8)}…
                    </span>
                    {/* v647 · GMC chỉ hiện cho ADMIN — seller không làm việc với Merchant Center */}
                    {isAdmin && r.gmcGroupId && (
                      <span onClick={(e) => { e.stopPropagation(); navigator.clipboard?.writeText(r.gmcGroupId!); flash("✓ Copied " + r.gmcGroupId, true); }}
                        title={`${r.gmcGroupId}\nitem_group_id — click to copy`}
                        style={{ color: "var(--muted)", cursor: "pointer", textDecorationLine: "underline", textDecorationStyle: "dotted" }}>
                        <span style={{ opacity: .55, textDecorationLine: "none" }}>GMC</span> …{String(r.gmcGroupId).replace("shopify_ZZ_", "")}
                      </span>
                    )}
                  </div>
                </td>
                {/* v597 · fallback thêm seller của listing Etsy gốc (đồng bộ với filter Seller) — chỉ khi
                    cả created_by lẫn link Etsy đều mất mới rơi về chủ store · v682 mở cho cả seller */}
                <td style={{ padding: "8px", fontSize: 12 }}>{r.storeName ?? "—"}<div style={{ color: "var(--muted)" }}>{r.creatorName ?? r.etsyListing?.seller ?? r.sellerName ?? "—"}</div>
                  {/* v203 · chip Etsy giờ là LINK — click mở listing gốc bên Manage Products · Etsy (thay nút Etsy ở Actions) */}
                  {r.etsyListing && (r.etsyListing.store || r.etsyListing.seller) && (
                    <a href={`/etsy-products?pid=${encodeURIComponent(r.etsyListing.id)}`} target="_blank" rel="noreferrer"
                      title={`View source in Manage Products · Etsy — ${r.etsyListing.store || "—"} · ${r.etsyListing.title}`}
                      style={{ marginTop: 3, fontSize: 10.5, fontWeight: 700, color: "#B45309", background: "#FEF3E2", border: "1px solid #F5D9A8", borderRadius: 6, padding: "2px 6px", display: "block", wordBreak: "break-word", lineHeight: 1.35, textDecoration: "none", cursor: "pointer" }}>
                      ↗ Etsy: {r.etsyListing.store || "—"}{r.etsyListing.seller && r.etsyListing.seller !== r.etsyListing.store ? ` · ${r.etsyListing.seller}` : ""}
                    </a>
                  )}
                </td>
                {isAdmin && (<>
                <td style={{ padding: "8px", fontSize: 12, maxWidth: 150 }}>
                  <div title={r.productType || ""} style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{r.productType || "—"}</div>
                  <div title={r.categoryName || ""} style={{ color: "var(--muted)", fontSize: 11.5, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{r.categoryName || "—"}</div>
                </td>
                <td style={{ padding: "8px", fontSize: 12, maxWidth: 160 }}>
                  {(r.collectionTitles ?? []).length === 0 ? <span style={{ color: "var(--muted)" }}>—</span> : (
                    <span title={r.collectionTitles.join(", ")} style={{ display: "inline-flex", flexWrap: "wrap", gap: 4 }}>
                      {r.collectionTitles.slice(0, 2).map((c) => <span key={c} style={{ fontSize: 11, fontWeight: 600, padding: "1px 7px", borderRadius: 999, background: "#EEF3FF", color: "#3A5BC7" }}>{c.length > 18 ? c.slice(0, 18) + "…" : c}</span>)}
                      {r.collectionTitles.length > 2 && <span style={{ fontSize: 11, color: "var(--muted)", fontWeight: 600 }}>+{r.collectionTitles.length - 2}</span>}
                    </span>
                  )}
                </td>
                <td style={{ padding: "8px", fontSize: 12, maxWidth: 150 }}>
                  {r.templateName ? (
                    <span title={r.templatePinned ? "Pinned manually — AI Optimize always uses this template" : "Auto-matched by Product type — pin it with More actions → Set AI template"} style={{ display: "inline-flex", alignItems: "center", gap: 5, maxWidth: "100%" }}>
                      <span style={{ fontSize: 11, fontWeight: 700, padding: "2px 8px", borderRadius: 999, background: r.templatePinned ? "#F1EBFF" : "#F1F1F4", color: r.templatePinned ? "#5B3FBF" : "#66788E", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        {r.templatePinned ? "📌 " : "≈ "}{r.templateName.length > 16 ? r.templateName.slice(0, 16) + "…" : r.templateName}
                      </span>
                      {!r.templateHasFacts && <span title="This template has no Product info / Product Details / Shipping info filled in — AI will only write the Description" style={{ color: "#B7791F", fontWeight: 800 }}>⚠</span>}
                    </span>
                  ) : <span title="No template matched — AI Optimize writes the Description only (no 3 tabs)" style={{ color: "var(--muted)" }}>—</span>}
                </td>
                {/* AI: đã viết lại chưa + cách đây bao lâu. Chấm cam = đã viết nhưng chưa Push lên Shopify. */}
                <td style={{ padding: "8px", textAlign: "center" }}>
                  {r.aiAt ? (
                    <span title={`AI Optimize last run ${new Date(r.aiAt).toLocaleString()}${r.dirty ? " — not pushed to Shopify yet" : ""}`} style={{ display: "inline-flex", alignItems: "center", gap: 4, fontSize: 11, fontWeight: 700, padding: "2px 8px", borderRadius: 999, background: "#F1EBFF", color: "#5B3FBF" }}>
                      ✦ {ago(r.aiAt)}{r.dirty && <span style={{ color: "#B7791F" }}>●</span>}
                    </span>
                  ) : (
                    <span title="Never optimized — select it and run ✦ AI Optimize" style={{ fontSize: 11, fontWeight: 700, padding: "2px 8px", borderRadius: 999, background: "#F1F1F4", color: "#8794A5" }}>not yet</span>
                  )}
                  {/* v119: dòng 2 = feed Merchant Center. Xanh lá = đủ điều kiện Export, vàng = có nhưng cụt. */}
                  <div style={{ marginTop: 3 }}>
                    {feedOk(r) ? (
                      <span title={`Feed copy written ${new Date(r.feedAt as string).toLocaleString()} — title ${r.feedTitleLen} chars, description ${r.feedDescLen} chars`} style={{ fontSize: 10.5, fontWeight: 700, padding: "1px 7px", borderRadius: 999, background: "#E9F7EF", color: "#1F6F45" }}>feed {r.feedDescLen}</span>
                    ) : r.feedAt ? (
                      <span title={`Feed copy is too short to export — title ${r.feedTitleLen} chars, description ${r.feedDescLen} chars, needs 600+`} style={{ fontSize: 10.5, fontWeight: 700, padding: "1px 7px", borderRadius: 999, background: "#FEF6E7", color: "#B7791F" }}>feed {r.feedDescLen}</span>
                    ) : (
                      <span title="No feed copy — Export supplemental feed skips this listing" style={{ fontSize: 10.5, fontWeight: 700, padding: "1px 7px", borderRadius: 999, background: "#F1F1F4", color: "#8794A5" }}>no feed</span>
                    )}
                    {/* v286: đã đẩy sang Manage Products Amazon. */}
                    {r.amz && (
                      <span title="Pushed to Manage Products Amazon — finish the Amazon copy there" style={{ fontSize: 10.5, fontWeight: 800, padding: "1px 7px", borderRadius: 999, background: "#FFF0DB", color: "#B5661A", marginLeft: 4 }}>AMZ</span>
                    )}
                    {/* v441: đã chạy Meta ads (đánh dấu khi export Meta bulk file). */}
                    {r.adsAt && (
                      <span title={`Meta ads exported ${new Date(r.adsAt).toLocaleString()}`} style={{ fontSize: 10.5, fontWeight: 800, padding: "1px 7px", borderRadius: 999, background: "#E7F0FF", color: "#1D4ED8", marginLeft: 4 }}>📣 ADS</span>
                    )}
                    {/* v179c: chip policy audit — hiện CẢ 3 trạng thái để nhìn phát biết đã check hay chưa.
                        Không có chip nào = CHƯA audit. */}
                    {r.policyRisk === "high" && (
                      <span onClick={() => setRiskView(r)} title="Click to view the full policy audit report" style={{ marginLeft: 4, fontSize: 10.5, fontWeight: 800, padding: "1px 7px", borderRadius: 999, background: "#FEE4E2", color: "#B42318", cursor: "pointer" }}>⛔ risk</span>
                    )}
                    {r.policyRisk === "medium" && (
                      <span onClick={() => setRiskView(r)} title="Click to view the full policy audit report" style={{ marginLeft: 4, fontSize: 10.5, fontWeight: 800, padding: "1px 7px", borderRadius: 999, background: "#FEF6E7", color: "#B7791F", cursor: "pointer" }}>⚠ risk</span>
                    )}
                    {r.policyRisk === "clean" && (
                      <span onClick={() => setRiskView(r)} title="Click to view the full policy audit report" style={{ marginLeft: 4, fontSize: 10.5, fontWeight: 800, padding: "1px 7px", borderRadius: 999, background: "#E9F7EF", color: "#1F6F45", cursor: "pointer" }}>✓ policy</span>
                    )}
                  </div>
                  {/* v127: dòng 3 = 2 việc còn lại của google_prep. Đếm THẬT từ variants[].sku và
                      images[].altText đã ghi ngược về DB, nên không cần Sync mới thấy đúng.
                      Xanh = đủ, vàng = làm dở, xám = chưa chạy. */}
                  <div style={{ marginTop: 3, display: "flex", gap: 4, justifyContent: "center", flexWrap: "wrap" }}>
                    <span title={r.skuTotal === 0 ? "No variants" : r.skuDone === r.skuTotal ? `All ${r.skuTotal} variant(s) have a SKU` : `${r.skuTotal - r.skuDone} variant(s) still have no SKU — run Prepare for Google feed`}
                      style={{ fontSize: 10, fontWeight: 700, padding: "1px 6px", borderRadius: 999, ...chipTone(r.skuDone, r.skuTotal) }}>sku {r.skuDone}/{r.skuTotal}</span>
                    <span title={r.altTotal === 0 ? "No images" : r.altDone === r.altTotal ? `All ${r.altTotal} image(s) have alt text` : `${r.altTotal - r.altDone} image(s) still have no alt text — run Prepare for Google feed with a vision model`}
                      style={{ fontSize: 10, fontWeight: 700, padding: "1px 6px", borderRadius: 999, ...chipTone(r.altDone, r.altTotal) }}>alt {r.altDone}/{r.altTotal}</span>
                    {/* v141: đã tự đặt Custom options chưa. Xanh = bộ riêng của listing này,
                        xám = còn ăn theo template (Push template fields vẫn ghi đè được). */}
                    <span title={r.persOwn ? `${r.persCount} custom option field(s) set on this listing` : r.persCount ? `Following the template — ${r.persCount} field(s)` : "No custom options"}
                      style={{ fontSize: 10, fontWeight: 700, padding: "1px 6px", borderRadius: 999, ...(r.persOwn ? { background: "#E9F7EF", color: "#1F6F45" } : { background: "#F1F1F4", color: "#8794A5" }) }}>opt {r.persCount}</span>
                  </div>
                </td>
                </>)}
                <td style={{ padding: "8px", textAlign: "right", whiteSpace: "nowrap", fontSize: 13, fontWeight: r.orders > 0 ? 800 : 400, color: r.orders > 0 ? "#14213D" : "var(--faint)" }} title="Orders sold">{r.orders > 0 ? r.orders : "–"}</td>
                {/* v596 · đơn Etsy gốc — tone cam, số NHẠT (chỉ tham khảo, không phải doanh số Shopify) */}
                <td style={{ padding: "8px", textAlign: "right", whiteSpace: "nowrap", fontSize: 12.5, fontWeight: r.etsyOrders > 0 ? 600 : 400, color: r.etsyOrders > 0 ? "#C77B3B" : "var(--faint)", opacity: r.etsyOrders > 0 ? 0.85 : 1 }} title="Orders of the original Etsy listing (reference)">{r.etsyOrders > 0 ? r.etsyOrders : "–"}</td>
                <td style={{ padding: "8px", textAlign: "right", whiteSpace: "nowrap", fontSize: 12 }}>{r.minPrice != null && r.maxPrice != null && r.minPrice !== r.maxPrice ? `${money(r.minPrice)}–${money(r.maxPrice)}` : money(r.minPrice)}</td>
                <td style={{ padding: "8px", textAlign: "center" }}>
                  {statusBadge(r.status)}
                  {/* v763 · seller tự bật Active / đưa về Draft listing của mình (v765: không cần bật gì ở store; admin cũng có nút này) */}
                  {canEdit && (isAdmin || r.canSetStatus) && (String(r.status).toUpperCase() === "ACTIVE" || String(r.status).toUpperCase() === "DRAFT") && (
                    <div style={{ marginTop: 6 }}>
                      {String(r.status).toUpperCase() === "ACTIVE"
                        ? <button onClick={() => setListingStatus(r, "DRAFT")} disabled={busy} title="Hide this listing from the store (back to Draft)" style={{ ...linkBtn("var(--muted)"), fontSize: 11.5 }}>Set Draft</button>
                        : <button onClick={() => setListingStatus(r, "ACTIVE")} disabled={busy} title="Make this listing visible on the store. It is pushed first if needed." style={{ ...linkBtn(SHOP_GREEN), fontSize: 11.5 }}>Set Active</button>}
                    </div>
                  )}
                </td>
                {/* v203 · Actions gọn như Shopify admin: 👁 = xem trên storefront · Push (khi có sửa).
                    Edit chuyển sang click title · Etsy chuyển sang click chip nguồn ở cột Store/Seller. */}
                <td style={{ padding: "8px 12px", textAlign: "right", whiteSpace: "nowrap" }}>
                  {/* v762 · hành động bằng ICON (rê chuột hiện tên): xem trên store · copy link · copy listing · Push khi có sửa */}
                  <span style={{ display: "inline-flex", flexDirection: "column", alignItems: "flex-end", gap: 6 }}>
                    <span style={{ display: "inline-flex", alignItems: "center", gap: 3 }}>
                      {r.onlineStoreUrl && <a href={r.onlineStoreUrl} target="_blank" rel="noreferrer" title="View on the storefront" aria-label="View on the storefront" style={{ ...rowIcon, color: SHOP_GREEN }}><IconEyeOpen width={14} height={14} /></a>}
                      {r.onlineStoreUrl && <button onClick={() => copyProductLink(r.onlineStoreUrl as string)} title="Copy product link" aria-label="Copy product link" style={{ ...rowIcon, color: SHOP_GREEN }}><IconLink width={13} height={13} /></button>}
                      {!r.onlineStoreUrl && !!r.gmcGroupId && String(r.status).toUpperCase() === "ACTIVE" && canEdit && (isAdmin || r.canSetStatus) && <button onClick={() => fetchStoreLink(r)} disabled={busy} title="Get the store link (also puts the product on every sales channel of the store)" aria-label="Get the store link" style={{ ...rowIcon, color: "#8794A5" }}><IconLink width={13} height={13} /></button>}
                      {canEdit && <button onClick={() => openCopy(r)} disabled={busy} title="Copy listing — make a new draft from this one" aria-label="Copy listing" style={{ ...rowIcon, color: "#3A5BC7" }}><IconCopy width={13} height={13} /></button>}
                    </span>
                    {canEdit && r.dirty && <button onClick={() => doPush([r.id])} title="Push edits to Shopify" style={linkBtn("#B7791F")}>Push</button>}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Pagination */}
      {filtered.length > 0 && (
        <div style={{ display: "flex", alignItems: "center", gap: 10, marginTop: 12, fontSize: 13, color: "var(--muted)" }}>
          <span>Page {pageC}/{totalPages} · {filtered.length} products</span>
          <div style={{ flex: 1 }} />
          <select value={pageSize} onChange={(e) => setPageSize(Number(e.target.value))} style={{ ...ctl, padding: "6px 8px" }}>{[20, 50, 100].map((n) => <option key={n} value={n}>{n}/page</option>)}</select>
          <Pager page={pageC} totalPages={totalPages} onPage={setPage} accent="#1E8E4E" />
        </div>
      )}

      {/* v202 · Lightbox xem ảnh to — click ảnh trong Edit modal; click nền / Esc để đóng */}
      {imgZoom && (
        <div onClick={() => setImgZoom(null)}
          style={{ position: "fixed", inset: 0, zIndex: 4000, background: "rgba(0,0,0,.8)", display: "flex", alignItems: "center", justifyContent: "center", cursor: "zoom-out", padding: 24 }}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={imgZoom} alt="" style={{ maxWidth: "min(94vw, 1100px)", maxHeight: "90vh", objectFit: "contain", borderRadius: 10, boxShadow: "0 20px 60px rgba(0,0,0,.5)" }} />
        </div>
      )}

      {/* v191 · POLICY AUDIT REPORT MODAL — click chip ⛔/⚠/✓ trong bảng để mở */}
      {riskView && (() => {
        const rv = riskView;
        const hits = rv.policyHits ?? [];
        const tone = rv.policyRisk === "high" ? { bg: "#FEE4E2", fg: "#B42318", label: isAdmin ? "HIGH — confirm to Push (admin override)" : "HIGH — needs an admin to Push" }
          : rv.policyRisk === "medium" ? { bg: "#FEF6E7", fg: "#B7791F", label: "MEDIUM — warning only, Push allowed" }
          : { bg: "#E9F7EF", fg: "#1F6F45", label: "CLEAN — no issues found" };
        return (
          <div style={{ position: "fixed", inset: 0, background: "rgba(10,14,20,.45)", zIndex: 3000, display: "flex", alignItems: "center", justifyContent: "center", padding: 20 }} onClick={() => setRiskView(null)}>
            <div style={{ ...card, width: 640, maxWidth: "96vw", maxHeight: "88vh", overflowY: "auto", padding: 22 }} onClick={(e) => e.stopPropagation()}>
              <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                <div style={{ fontWeight: 800, fontSize: 16, flex: 1 }}>AI policy audit</div>
                <button onClick={() => setRiskView(null)} style={{ ...ghost, padding: "6px 11px", fontSize: 12.5 }}>✕</button>
              </div>
              <div style={{ fontSize: 13, fontWeight: 600, marginTop: 8 }}>{rv.title}</div>
              <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 10, flexWrap: "wrap" }}>
                <span style={{ fontSize: 12, fontWeight: 800, padding: "3px 12px", borderRadius: 999, background: tone.bg, color: tone.fg }}>{tone.label}</span>
                {rv.policyCheckedAt && <span style={{ fontSize: 12, color: "var(--muted)" }}>checked {new Date(rv.policyCheckedAt).toLocaleString()}</span>}
              </div>
              {hits.length > 0 ? (
                <div style={{ display: "flex", flexDirection: "column", gap: 10, marginTop: 14 }}>
                  {hits.map((h, i) => (
                    <div key={i} style={{ border: "1px solid var(--line)", borderRadius: 12, padding: "10px 13px" }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 5 }}>
                        <span style={{ fontSize: 10.5, fontWeight: 800, padding: "1px 8px", borderRadius: 999, ...(h.severity === "high" ? { background: "#FEE4E2", color: "#B42318" } : { background: "#FEF6E7", color: "#B7791F" }) }}>{String(h.severity).toUpperCase()}</span>
                        <span style={{ fontSize: 11, fontWeight: 700, color: "var(--muted)", background: "#F1F1F4", padding: "1px 8px", borderRadius: 999 }}>{h.field}</span>
                      </div>
                      <div style={{ fontSize: 13, lineHeight: 1.5 }}>{h.term}</div>
                      {h.fix && <div style={{ fontSize: 12.5, lineHeight: 1.5, marginTop: 6, padding: "7px 10px", borderRadius: 9, background: "#EAF7F0", color: "#14683F" }}><b>Fix:</b> {h.fix}</div>}
                    </div>
                  ))}
                </div>
              ) : (
                <div style={{ fontSize: 13, color: "var(--muted)", marginTop: 14 }}>No trademark or policy issues were found in this listing (images, title, tags, description, SEO and feed fields).</div>
              )}
              <div style={{ display: "flex", gap: 10, marginTop: 16, justifyContent: "flex-end" }}>
                {canEdit && <button disabled={busy} onClick={() => { setRiskView(null); openEdit(rv.id); }} style={{ ...ghost, padding: "8px 14px", fontSize: 12.5 }}>Edit listing</button>}
                {canEdit && <button disabled={busy} onClick={() => { setRiskView(null); doPolicyAi([rv.id]); }} style={{ ...pill("linear-gradient(135deg,#B42318,#8E1A12)", "#fff"), padding: "8px 14px", fontSize: 12.5, opacity: busy ? .6 : 1 }}>↻ Re-check policy</button>}
              </div>
            </div>
          </div>
        );
      })()}

      {/* v756 · NEW PRODUCT */}
      {newP && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(10,14,20,.45)", zIndex: 2950, display: "flex", alignItems: "center", justifyContent: "center", padding: 20 }} onClick={() => !busy && setNewP(null)}>
          <div style={{ ...card, width: 560, maxWidth: "96vw", maxHeight: "90vh", overflowY: "auto", padding: 22 }} onClick={(e) => e.stopPropagation()}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 14 }}>
              <b style={{ fontSize: 16 }}>New product</b>
              <button onClick={() => !busy && setNewP(null)} style={{ background: "none", border: "none", fontSize: 18, cursor: "pointer", color: "var(--muted)" }}>✕</button>
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10, marginBottom: 12 }} className="m-stack-sm">
              <div>
                <label style={lab}>Store</label>
                <select value={newP.storeId} disabled={busy} onChange={(e) => { const sid = e.target.value; setNewP({ ...newP, storeId: sid, templateId: "none" }); loadNewTpls(sid); }} style={{ ...ctl, width: "100%" }}>
                  {stores.map((st) => <option key={st.id} value={st.id}>{st.name}</option>)}
                </select>
              </div>
              <div>
                <label style={lab}>Template (optional)</label>
                <select value={newP.templateId} disabled={busy} onChange={(e) => setNewP({ ...newP, templateId: e.target.value })} style={{ ...ctl, width: "100%" }}>
                  <option value="none">{newTplsLoading ? "No template (loading templates…)" : "No template"}</option>
                  {newTpls.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                </select>
              </div>
            </div>
            <label style={lab}>Title <span style={{ fontWeight: 700, color: newP.title.length > 255 ? "var(--red)" : "var(--muted)" }}>({newP.title.length}/255)</span></label>
            <input value={newP.title} autoFocus maxLength={255} disabled={busy} onChange={(e) => setNewP({ ...newP, title: e.target.value })} placeholder="Product title customers will see" style={{ ...ctl, width: "100%", marginBottom: 12 }} />
            {/* v769 · ảnh ngay trong hộp tạo — có ảnh thì Publish được luôn, không cần sang màn Edit */}
            <label style={lab}>Photos <span style={{ fontWeight: 600, color: "var(--muted)" }}>{newP.images.length ? `(${newP.images.length})` : "(needed to publish now)"}</span></label>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginBottom: 12 }}>
              {newP.images.map((src, i) => (
                <div key={src} style={{ position: "relative", width: 72, height: 72, borderRadius: 10, overflow: "hidden", border: "1px solid var(--line)", background: "#F7F9FC" }}>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={src} alt="" style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }} />
                  {i === 0 && <span style={{ position: "absolute", left: 0, right: 0, bottom: 0, fontSize: 9, fontWeight: 800, background: "rgba(0,0,0,.62)", color: "#fff", padding: "1px 0", textAlign: "center", pointerEvents: "none" }}>MAIN</span>}
                  <button type="button" title="Remove photo" aria-label="Remove photo" disabled={busy} onClick={() => setNewP({ ...newP, images: newP.images.filter((x) => x !== src) })}
                    style={{ position: "absolute", top: 3, right: 3, border: "none", background: "rgba(0,0,0,.6)", color: "#fff", borderRadius: 6, width: 18, height: 18, fontSize: 11, lineHeight: "18px", padding: 0, cursor: "pointer" }}>×</button>
                </div>
              ))}
              {newP.images.length < 20 && (
                <label style={{ width: 72, height: 72, borderRadius: 10, border: `1.5px dashed ${SHOP_GREEN}88`, background: "#fff", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 1, color: SHOP_GREEN, fontSize: 10.5, fontWeight: 700, cursor: busy ? "default" : "pointer", opacity: busy ? .6 : 1, textAlign: "center" }}>
                  <span style={{ fontSize: 19, lineHeight: 1 }}>+</span>{newUp > 0 ? "Uploading…" : "Add photos"}
                  <input type="file" accept="image/*" multiple hidden disabled={busy} aria-label="Add photos" onChange={(e) => { uploadNewImgs(e.target.files); e.currentTarget.value = ""; }} />
                </label>
              )}
            </div>
            {newP.templateId === "none" && (<>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10, marginBottom: 12 }} className="m-stack-sm">
                <div>
                  <label style={lab}>Price (USD)</label>
                  <input value={newP.price} inputMode="decimal" disabled={busy} onChange={(e) => setNewP({ ...newP, price: e.target.value })} placeholder="0.00" aria-label="Price" style={{ ...ctl, width: "100%" }} />
                </div>
                <div>
                  <label style={lab}>Product type (optional)</label>
                  <input value={newP.productType} maxLength={255} disabled={busy} onChange={(e) => setNewP({ ...newP, productType: e.target.value })} placeholder="T-Shirt, Book, Calendar" aria-label="Product type" style={{ ...ctl, width: "100%" }} />
                </div>
              </div>
              <label style={lab}>Options (optional) <span style={{ fontWeight: 600 }}>— one variant per combination{newOptRows.length > 0 ? ` · ${newVariantCount} variant${newVariantCount === 1 ? "" : "s"}` : ""}</span></label>
              {newP.opts.map((o, i) => (
                <div key={i} style={{ display: "grid", gridTemplateColumns: "150px 1fr 30px", gap: 8, marginBottom: 8 }}>
                  <input value={o.name} maxLength={255} disabled={busy} onChange={(e) => setNewP({ ...newP, opts: newP.opts.map((x, k) => k === i ? { ...x, name: e.target.value } : x) })} placeholder={i === 0 ? "Size" : i === 1 ? "Color" : "Style"} aria-label={`Option ${i + 1} name`} style={{ ...ctl, width: "100%" }} />
                  <input value={o.values} disabled={busy} onChange={(e) => setNewP({ ...newP, opts: newP.opts.map((x, k) => k === i ? { ...x, values: e.target.value } : x) })} placeholder={i === 0 ? "S, M, L, XL" : "Values separated by commas"} aria-label={`Option ${i + 1} values`} style={{ ...ctl, width: "100%" }} />
                  <button type="button" disabled={busy} onClick={() => setNewP({ ...newP, opts: newP.opts.length > 1 ? newP.opts.filter((_, k) => k !== i) : [{ name: "", values: "" }] })} title="Remove this option" style={{ border: "1px solid var(--line)", background: "#fff", borderRadius: 10, cursor: "pointer", color: "var(--muted)", fontSize: 14 }}>✕</button>
                </div>
              ))}
              <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 12 }}>
                {newP.opts.length < 3 && <button type="button" disabled={busy} onClick={() => setNewP({ ...newP, opts: newP.opts.concat([{ name: "", values: "" }]) })} style={{ ...ghost, padding: "6px 12px", fontSize: 12.5 }}>+ Add option</button>}
                {newVariantCount > 100 && <span style={{ fontSize: 12.5, fontWeight: 700, color: "var(--red)" }}>{newVariantCount} variants — the limit is 100 per listing. Remove some values.</span>}
              </div>
              {/* v762 · GIÁ THEO OPTION: chọn option quyết định giá rồi gõ giá cho từng giá trị; ô trống dùng Price chung. */}
              {newOptRows.length > 0 && (
                <div style={{ border: "1px solid var(--line)", borderRadius: 12, padding: "10px 12px", marginBottom: 12, background: "#FAFBFC" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                    <span style={{ fontSize: 12, fontWeight: 700, color: "var(--muted)" }}>Variant prices</span>
                    <select aria-label="Variant prices" value={newPriceRow ? newPriceRow.name : ""} disabled={busy} onChange={(e) => setNewP({ ...newP, priceBy: e.target.value })} style={{ ...ctl, padding: "6px 10px", fontSize: 13 }}>
                      <option value="">Same price for every variant</option>
                      {newOptRows.map((o) => <option key={o.name} value={o.name}>Different price per {o.name}</option>)}
                    </select>
                  </div>
                  {newPriceRow && (<>
                    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(118px, 1fr))", gap: 8, marginTop: 10 }}>
                      {newPriceRow.values.map((val) => (
                        <div key={val}>
                          <div title={val} style={{ fontSize: 11.5, fontWeight: 700, color: "var(--ink)", marginBottom: 3, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{val}</div>
                          <input value={newP.priceMap[val.toLowerCase()] ?? ""} inputMode="decimal" disabled={busy} aria-label={`Price for ${val}`} placeholder={newP.price.trim() || "0.00"}
                            onChange={(e) => { const m: Record<string, string> = {}; for (const k of Object.keys(newP.priceMap)) m[k] = newP.priceMap[k]; m[val.toLowerCase()] = e.target.value; setNewP({ ...newP, priceMap: m }); }}
                            style={{ ...ctl, width: "100%", padding: "7px 10px", fontSize: 13 }} />
                        </div>
                      ))}
                    </div>
                    <div style={{ fontSize: 12, color: "var(--muted)", marginTop: 8, lineHeight: 1.5 }}>An empty box uses the Price above. Single variants can still be changed in the next screen.</div>
                  </>)}
                </div>
              )}
            </>)}
            <label style={lab}>Description (optional)</label>
            <textarea value={newP.description} disabled={busy} onChange={(e) => setNewP({ ...newP, description: e.target.value })} rows={3} placeholder="Plain text or HTML. Leave empty if the description will be written later." style={{ ...ctl, width: "100%", resize: "vertical", marginBottom: 12 }} />
            <label style={lab}>Tags (optional, comma-separated)</label>
            <input value={newP.tags} disabled={busy} onChange={(e) => setNewP({ ...newP, tags: e.target.value })} placeholder="christmas, family, pajamas" style={{ ...ctl, width: "100%", marginBottom: 12 }} />
            <div style={{ fontSize: 12.5, color: "var(--muted)", lineHeight: 1.55 }}>
              {newP.templateId === "none"
                ? "Create draft opens the next screen for per-variant prices and custom options. Publish creates the listing, pushes it to Shopify and sets it Active on every sales channel of the store right away. For the next product, use Copy listing on this one."
                : "Options, variants, prices and custom options come from the template. Create draft opens the next screen; Publish pushes the listing to Shopify and sets it Active right away."}
            </div>
            <div style={{ display: "flex", justifyContent: "flex-end", alignItems: "center", gap: 8, marginTop: 16, flexWrap: "wrap" }}>
              <button onClick={() => setNewP(null)} disabled={busy} style={ghost}>Cancel</button>
              {(() => {
                const blocked = busy || newUp > 0 || !newP.title.trim() || (newP.templateId === "none" && newVariantCount > 100);
                const noPub = blocked || newPubMissing.length > 0;
                return (<>
                  <button onClick={() => createProduct(false)} disabled={blocked} title="Save it in FUSION as a draft and open the next screen" style={{ ...ghost, opacity: blocked ? .55 : 1 }}>{busy ? "Working…" : "Create draft"}</button>
                  <button onClick={() => createProduct(true)} disabled={noPub} title={newPubMissing.length ? "To publish now, add " + newPubMissing.join(", ") : "Create the listing, push it to Shopify and set it Active"} style={{ ...pill(SHOP_GREEN, "#fff"), opacity: noPub ? .55 : 1 }}>{busy ? "Working…" : "Publish"}</button>
                </>);
              })()}
            </div>
            {newPubMissing.length > 0 && <div style={{ fontSize: 12, color: "var(--muted)", textAlign: "right", marginTop: 6 }}>To publish right away, add {newPubMissing.join(", ")}.</div>}
          </div>
        </div>
      )}

      {/* v761 · COPY LISTING */}
      {copyP && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(10,14,20,.45)", zIndex: 2950, display: "flex", alignItems: "center", justifyContent: "center", padding: 20 }} onClick={() => !busy && setCopyP(null)}>
          <div style={{ ...card, width: 520, maxWidth: "96vw", maxHeight: "90vh", overflowY: "auto", padding: 22 }} onClick={(e) => e.stopPropagation()}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 6 }}>
              <b style={{ fontSize: 16 }}>Copy listing</b>
              <button onClick={() => !busy && setCopyP(null)} style={{ background: "none", border: "none", fontSize: 18, cursor: "pointer", color: "var(--muted)" }}>✕</button>
            </div>
            <div style={{ fontSize: 12.5, color: "var(--muted)", marginBottom: 14, lineHeight: 1.5 }}>From: {copyP.srcTitle}</div>
            <label style={lab}>New title <span style={{ fontWeight: 700, color: "var(--muted)" }}>({copyP.title.length}/255)</span></label>
            <input value={copyP.title} autoFocus maxLength={255} disabled={busy} onFocus={(e) => e.target.select()} onChange={(e) => setCopyP({ ...copyP, title: e.target.value })} onKeyDown={(e) => { if (e.key === "Enter") doCopy(); }} aria-label="New title" style={{ ...ctl, width: "100%", marginBottom: 12 }} />
            {stores.length > 1 && (<>
              <label style={lab}>Store</label>
              <select value={copyP.storeId} disabled={busy} aria-label="Destination store"
                onChange={(e) => { const sid = e.target.value; const auto = copyP.title === ("Copy of " + copyP.srcTitle).slice(0, 255) || copyP.title === copyP.srcTitle; setCopyP({ ...copyP, storeId: sid, title: auto ? (sid === copyP.srcStoreId ? ("Copy of " + copyP.srcTitle).slice(0, 255) : copyP.srcTitle) : copyP.title }); }}
                style={{ ...ctl, width: "100%", marginBottom: 12 }}>
                {stores.map((st) => <option key={st.id} value={st.id}>{st.name}{st.id === copyP.srcStoreId ? " (same store)" : ""}</option>)}
              </select>
            </>)}
            <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13, fontWeight: 600, cursor: "pointer", marginBottom: 12 }}>
              <input type="checkbox" checked={copyP.images} disabled={busy} onChange={(e) => setCopyP({ ...copyP, images: e.target.checked })} /> Copy the photos too
            </label>
            <div style={{ fontSize: 12.5, color: "var(--muted)", lineHeight: 1.55 }}>
              Options, variants, prices, description, tags and custom options are copied. The copy is a new draft in FUSION that belongs to you: change what differs, then Save and Push.
            </div>
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 16 }}>
              <button onClick={() => setCopyP(null)} disabled={busy} style={ghost}>Cancel</button>
              <button onClick={doCopy} disabled={busy || !copyP.title.trim()} style={{ ...pill(SHOP_GREEN, "#fff"), opacity: busy || !copyP.title.trim() ? .55 : 1 }}>{busy ? "Copying…" : "Copy listing"}</button>
            </div>
          </div>
        </div>
      )}

      {/* EDIT MODAL */}
      {editId && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(10,14,20,.45)", zIndex: 3000, display: "flex", alignItems: "center", justifyContent: "center", padding: 20 }} onClick={() => !busy && setEditId(null)}>
          <div style={{ ...card, width: 900, maxWidth: "97vw", maxHeight: "92vh", overflowY: "auto", padding: 22 }} onClick={(e) => e.stopPropagation()}>
            {editLoading || !edit ? <div style={{ padding: 40, textAlign: "center", color: "var(--muted)" }}>Loading…</div> : (
              <>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 14 }}>
                  <b style={{ fontSize: 16 }}>Edit Shopify product {edit.dirty && <span style={{ fontSize: 11, color: "#B7791F" }}>· unsaved edits</span>}</b>
                  <button onClick={() => setEditId(null)} style={{ background: "none", border: "none", fontSize: 18, cursor: "pointer", color: "var(--muted)" }}>✕</button>
                </div>
                <div style={{ display: "grid", gridTemplateColumns: "360px 1fr", gap: 20 }} className="m-stack-sm">
                  {/* LEFT: images + status — v631 · seller chỉ thấy phần ẢNH (status/video/SEO/feed là việc admin) */}
                  <div>
                    {isAdmin && (<>
                    <label style={lab}>Status</label>
                    <select value={edit.status} onChange={(e) => setEdit({ ...edit, status: e.target.value })} style={{ ...ctl, width: "100%", marginBottom: 14 }}>
                      {["ACTIVE", "DRAFT", "ARCHIVED"].map((s) => <option key={s} value={s}>{s}</option>)}
                    </select>
                    </>)}
                    {/* v200 · UI ảnh giống Edit listing bên Etsy: thumbnail lớn xếp ngang, KÉO-THẢ đổi thứ tự,
                        × ở góc, ô "Add photo" ngay trong lưới. Ảnh đầu là ảnh chính (feed GMC). */}
                    <label style={lab}>Images ({edit.images.length}) · drag to reorder · the first photo is the main image</label>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                      {edit.images.map((im, i) => (
                        <div key={i} draggable
                          onDragStart={() => setDragImg(i)}
                          onDragOver={(e) => e.preventDefault()}
                          onDrop={() => { if (dragImg !== null) moveImgTo(dragImg, i); setDragImg(null); }}
                          onDragEnd={() => setDragImg(null)}
                          style={{ position: "relative", width: 94, height: 94, borderRadius: 10, overflow: "hidden", background: "#fff", cursor: "grab", opacity: dragImg === i ? .45 : 1, border: dragImg === i ? `2px dashed ${SHOP_GREEN}` : "1px solid var(--line)" }}>
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img src={im.src} alt="" draggable={false} onClick={() => setImgZoom(im.src)} title="Click to view large · drag to reorder" style={{ width: "100%", height: "100%", objectFit: "cover", display: "block", cursor: "zoom-in" }} />
                          {i === 0 && <span style={{ position: "absolute", left: 0, right: 0, bottom: 0, fontSize: 9.5, fontWeight: 800, background: "rgba(0,0,0,.62)", color: "#fff", padding: "2px 0", textAlign: "center", letterSpacing: .2, pointerEvents: "none" }}>MAIN</span>}
                          {!im.id && <span style={{ position: "absolute", top: 3, left: 3, fontSize: 9, fontWeight: 800, background: "#B7791F", color: "#fff", padding: "1px 5px", borderRadius: 6, pointerEvents: "none" }}>NEW</span>}
                          <button title="Remove photo" onClick={(e) => { e.stopPropagation(); delImg(i); }}
                            style={{ position: "absolute", top: 3, right: 3, border: "none", background: "rgba(0,0,0,.6)", color: "#fff", borderRadius: 6, width: 20, height: 20, fontSize: 12, lineHeight: "20px", padding: 0, cursor: "pointer" }}>×</button>
                        </div>
                      ))}
                      <label style={{ width: 94, height: 94, borderRadius: 10, border: `1.5px dashed ${SHOP_GREEN}88`, background: "#fff", display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 2, color: SHOP_GREEN, fontSize: 11, fontWeight: 700, cursor: busy ? "default" : "pointer", opacity: busy ? .5 : 1 }}>
                        <span style={{ fontSize: 21, lineHeight: 1 }}>+</span>{busy ? "Uploading…" : "Add photos"}
                        <input type="file" accept="image/*" multiple hidden disabled={busy} onChange={(e) => { uploadImg(e.target.files); e.currentTarget.value = ""; }} />
                      </label>
                    </div>
                    <button onClick={addImg} disabled={busy} style={{ ...linkBtn("var(--blue)"), fontSize: 12, marginTop: 10 }}>+ Add by URL</button>
                    <div style={{ fontSize: 11, color: "var(--muted)", marginTop: 6 }}>Store: {edit.storeName} · handle: {edit.handle}</div>
                    {/* v224 · Video from Video Library — paste #Video ID to attach.
                        v676 · attach KHÔNG đẩy vào media gallery nữa (video dọc làm lệch layout) —
                        video vào listing qua "+ Vào mô tả"; có nút gỡ bản đang nằm trong gallery.
                        v677 · mở cho SELLER + nút Upload video thẳng tại đây (browser → R2). */}
                    <div style={{ border: "1px solid #C9D8F0", borderRadius: 10, padding: "12px 14px", marginTop: 14, background: "#F7FAFF" }}>
                      <div style={{ fontSize: 12.5, fontWeight: 800, color: "#2952B3", marginBottom: 8 }}>Video</div>
                      {edit.videoCode ? (
                        <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          {edit.videoThumbUrl && <img src={edit.videoThumbUrl} alt="" width={40} height={40} style={{ width: 40, height: 40, objectFit: "cover", borderRadius: 8, border: "1px solid var(--line)" }} />}
                          <span style={{ fontWeight: 800 }}>#{edit.videoCode}</span>
                          <span style={{ flex: 1, minWidth: 100, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontSize: 12.5, color: "var(--muted)" }}>{edit.videoTitle}</span>
                          {/* v681 · UI tiếng Anh + nút gỡ: video ĐANG nằm trong mô tả → hiện "– Remove from description" */}
                          {edit.videoPublicUrl && (edit.bodyHtml ?? "").includes(edit.videoPublicUrl) ? (
                            <button disabled={busy} title="Remove the embedded video from the Description (then Save)" onClick={removeVideoFromDesc} style={{ ...ghost, padding: "6px 12px", fontSize: 12.5, color: "#B45309", borderColor: "#F3D08A" }}>– Remove from description</button>
                          ) : (
                            <button disabled={busy || !edit.videoPublicUrl} title={edit.videoPublicUrl ? "Insert the video into the Description section (then Save)" : "Re-attach the video to get its URL, then insert"} onClick={addVideoToDesc} style={{ ...pill("#2952B3", "#fff"), padding: "6px 12px", fontSize: 12.5, opacity: (busy || !edit.videoPublicUrl) ? .6 : 1 }}>+ Add to description</button>
                          )}
                          {/* v676 · video đang nằm trong MEDIA GALLERY Shopify (đẩy từ trước) → gỡ ra cho hết lệch layout */}
                          {edit.videoMediaId && (
                            <button disabled={busy} title="Delete the video from the Shopify media gallery (keeps it attached here & in the Description)"
                              onClick={async () => {
                                setBusy(true);
                                try {
                                  const j = await postJSON("/api/shopify-products/set-video", { id: edit.id, action: "removeShopifyMedia" });
                                  if (j.ok) { setEdit({ ...edit, videoMediaId: null }); flash("✓ Removed the video from the Shopify media gallery"); }
                                  else flash("✗ " + (j.error ?? "failed"), false);
                                } catch (e) { flash("✗ " + String((e as Error)?.message ?? e), false); }
                                setBusy(false);
                              }}
                              style={{ ...ghost, padding: "6px 12px", fontSize: 12.5, color: "#B45309", borderColor: "#F3D08A" }}>Remove from gallery</button>
                          )}
                          {/* v680 · listing ĐÃ có video chính → upload thêm là video CHẠY ADS
                              (vào Video Library + hiện trong Meta Ads kit), KHÔNG đụng listing */}
                          <label title="Upload an extra video for ADS only — it goes to the Video Library and shows as a ▶ tile in the Meta Ads kit. The listing & description stay unchanged."
                            style={{ display: "inline-flex", alignItems: "center", gap: 6, border: "1.5px dashed #7C3AED", borderRadius: 10, padding: "5px 12px", fontSize: 12.5, fontWeight: 700, color: "#7C3AED", background: "#fff", cursor: busy ? "default" : "pointer", opacity: busy ? .6 : 1 }}>
                            <input type="file" accept="video/*" hidden disabled={busy}
                              onChange={(e) => { uploadVideoFile(e.target.files?.[0] ?? null, true); e.currentTarget.value = ""; }} />
                            {busy ? "Uploading…" : "⬆ Upload ads video"}
                          </label>
                          <button disabled={busy} title="Detach the video from this listing (it stays in the Video Library)" onClick={() => setVideo(true)} style={{ ...ghost, padding: "6px 12px", fontSize: 12.5, color: "#B42318" }}>Detach video</button>
                        </div>
                      ) : (
                        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                          <input value={vidCode} onChange={(e) => setVidCode(e.target.value.toUpperCase().replace(/[^A-Z0-9.\-]/g, ""))} placeholder="#123 or QT-XX-01.1" style={{ ...ctl, width: 160, padding: "8px 11px" }} />
                          <button disabled={busy || !vidCode} onClick={() => setVideo(false)} style={{ ...pill("#2952B3", "#fff"), padding: "7px 14px", fontSize: 12.5, opacity: (busy || !vidCode) ? .6 : 1 }}>Attach</button>
                          {/* v677 · upload file video thẳng tại listing — tự tạo bản ghi Video Library + gắn luôn */}
                          <label title="Upload a video file (mp4/mov) — goes straight to storage, auto-creates a Video Library entry and attaches it here"
                            style={{ display: "inline-flex", alignItems: "center", gap: 6, border: "1.5px dashed #2952B3", borderRadius: 10, padding: "7px 14px", fontSize: 12.5, fontWeight: 700, color: "#2952B3", background: "#fff", cursor: busy ? "default" : "pointer", opacity: busy ? .6 : 1 }}>
                            <input type="file" accept="video/*" hidden disabled={busy}
                              onChange={(e) => { uploadVideoFile(e.target.files?.[0] ?? null); e.currentTarget.value = ""; }} />
                            {busy ? "Uploading…" : "⬆ Upload video"}
                          </label>
                        </div>
                      )}
                      {/* v690 · TẤT CẢ video thuộc listing này (video ads upload từ modal / Video Library trỏ về).
                          Click thumb để XEM; ★ Use = đặt làm video LISTING (dùng cho + Add to description). */}
                      {edVids.filter((v) => v.code !== edit.videoCode).length > 0 && (
                        <div style={{ marginTop: 10, borderTop: "1px dashed #C9D8F0", paddingTop: 8 }}>
                          <div style={{ fontSize: 11.5, fontWeight: 700, color: "var(--muted)", marginBottom: 6 }}>Other videos on this listing (ads)</div>
                          <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                            {edVids.filter((v) => v.code !== edit.videoCode).map((v) => (
                              <div key={v.code} style={{ display: "inline-flex", alignItems: "center", gap: 6, border: "1px solid var(--line)", borderRadius: 10, padding: "4px 8px", background: "#fff" }}>
                                {v.thumbUrl ? (
                                  // eslint-disable-next-line @next/next/no-img-element
                                  <img src={v.thumbUrl} alt="" onClick={() => setVidView({ url: v.publicUrl, title: `#${v.code} · ${v.title}` })} title="Click to watch"
                                    style={{ width: 30, height: 30, objectFit: "cover", borderRadius: 6, cursor: "pointer", background: "#0B1220" }} />
                                ) : (
                                  <span onClick={() => setVidView({ url: v.publicUrl, title: `#${v.code} · ${v.title}` })} title="Click to watch"
                                    style={{ width: 30, height: 30, borderRadius: 6, background: "#0B1220", color: "#fff", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 13, cursor: "pointer" }}>▶</span>
                                )}
                                <b style={{ fontSize: 12 }}>#{v.code}</b>
                                <button disabled={busy} title="Make this the LISTING video (used by + Add to description)" onClick={() => setVideo(false, String(v.code))}
                                  style={{ border: "1px solid var(--line)", background: "#fff", borderRadius: 7, fontSize: 11, fontWeight: 700, color: "#2952B3", padding: "2px 7px", cursor: "pointer" }}>★ Use</button>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                    {isAdmin && (<>
                    {/* SEO — đây chính là dòng Google hiển thị. Bỏ trống thì Shopify tự lấy title + đoạn đầu mô tả,
                        thường bị cụt và không có từ khoá. Có preview thật để thấy trước khi Save. */}
                    <div style={{ border: "1px solid var(--line)", borderRadius: 10, padding: "12px 14px", marginBottom: 14, background: "#FAFBFD" }}>
                      <div style={{ fontSize: 12.5, fontWeight: 800, color: "#334155", marginBottom: 8 }}>Search engine listing (Google)</div>
                      {/* Preview y như kết quả tìm kiếm */}
                      <div style={{ background: "#fff", border: "1px solid var(--line)", borderRadius: 8, padding: "10px 12px", marginBottom: 12 }}>
                        <div style={{ fontSize: 11.5, color: "#4d5156", marginBottom: 2 }}>
                          {(edit.onlineStoreUrl ?? "").replace(/^https?:\/\//, "").split("/")[0] || "your-store.com"} <span style={{ color: "#70757a" }}>› products › {edit.handle ?? ""}</span>
                        </div>
                        <div style={{ fontSize: 16, color: "#1a0dab", lineHeight: 1.3, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                          {(edit.seoTitle ?? "").trim() || edit.title || "Page title"}
                        </div>
                        <div style={{ fontSize: 12.5, color: "#4d5156", lineHeight: 1.45, marginTop: 2 }}>
                          {((edit.seoDescription ?? "").trim() || (edit.bodyHtml ?? "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim() || "Meta description shown under the link on Google.").slice(0, 160)}
                          {(((edit.seoDescription ?? "").trim() || (edit.bodyHtml ?? "")).length > 160) && "…"}
                        </div>
                      </div>
                      <label style={lab}>Page title <span style={{ fontWeight: 700, color: (edit.seoTitle ?? "").length > 60 ? "var(--red)" : "var(--muted)" }}>({(edit.seoTitle ?? "").length}/60)</span></label>
                      <input value={edit.seoTitle ?? ""} onChange={(e) => setEdit({ ...edit, seoTitle: e.target.value })} maxLength={70} placeholder="Blue link on Google — keyword first, ≤60 chars" style={{ ...ctl, width: "100%", marginBottom: 10, borderColor: (edit.seoTitle ?? "").length > 60 ? "#F3C9C9" : "var(--line)" }} />
                      <label style={lab}>Meta description <span style={{ fontWeight: 700, color: (edit.seoDescription ?? "").length > 155 ? "var(--red)" : "var(--muted)" }}>({(edit.seoDescription ?? "").length}/155)</span></label>
                      <textarea value={edit.seoDescription ?? ""} onChange={(e) => setEdit({ ...edit, seoDescription: e.target.value })} maxLength={320} rows={3} placeholder="One persuasive sentence under the link — keyword + benefit + call to action" style={{ ...ctl, width: "100%", resize: "vertical", borderColor: (edit.seoDescription ?? "").length > 155 ? "#F3C9C9" : "var(--line)" }} />
                    </div>
                    {/* v119: 2 field feed Merchant Center — trước đây viết xong không có chỗ nào xem được.
                        Nút Save feed copy đi route riêng: không set dirty, không Push lên Shopify. */}
                    <div style={{ border: "1px solid #C9B8F5", borderRadius: 10, padding: "12px 14px", marginBottom: 14, background: "#FBFAFF" }}>
                      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, marginBottom: 8 }}>
                        <div style={{ fontSize: 12.5, fontWeight: 800, color: "#4B3A8F" }}>Google Merchant feed (supplemental)</div>
                        <div style={{ fontSize: 11, color: "var(--muted)" }}>{edit.feedAt ? `written ${ago(edit.feedAt)}` : "never generated"}</div>
                      </div>
                      <label style={lab}>Feed title <span style={{ fontWeight: 700, color: (edit.feedTitle ?? "").length > 150 ? "var(--red)" : "var(--muted)" }}>({(edit.feedTitle ?? "").length}/150)</span></label>
                      <input value={edit.feedTitle ?? ""} onChange={(e) => setEdit({ ...edit, feedTitle: e.target.value })} maxLength={150} placeholder="110-150 chars — keyword first, no size or finish suffix" style={{ ...ctl, width: "100%", marginBottom: 10, borderColor: (edit.feedTitle ?? "").length > 150 ? "#F3C9C9" : "var(--line)" }} />
                      <label style={lab}>Feed description <span style={{ fontWeight: 700, color: (edit.feedDescription ?? "").length > 0 && ((edit.feedDescription ?? "").length < 600 || (edit.feedDescription ?? "").length > 1400) ? "var(--red)" : "var(--muted)" }}>({(edit.feedDescription ?? "").length} chars · target 800-1200)</span></label>
                      <textarea value={edit.feedDescription ?? ""} onChange={(e) => setEdit({ ...edit, feedDescription: e.target.value })} rows={7} placeholder="Plain text, no HTML, no line breaks" style={{ ...ctl, width: "100%", resize: "vertical", borderColor: (edit.feedDescription ?? "").length > 0 && ((edit.feedDescription ?? "").length < 600 || (edit.feedDescription ?? "").length > 1400) ? "#F3C9C9" : "var(--line)" }} />
                    </div>
                    </>)}
                  </div>
                  {/* RIGHT: fields + variants — v631 · seller chỉ thấy CUSTOM OPTIONS (title/mô tả/giá là việc admin) */}
                  <div>
                    {/* v756 · bản nháp thô do chính người này tạo (canEditText) → hiện Title / Tags / Description cho cả seller;
                        Vendor / Type vẫn chỉ admin. */}
                    {!isAdmin && !edit.canEditText && <div style={{ fontSize: 12.5, fontWeight: 600, color: "var(--muted)", marginBottom: 12, lineHeight: 1.5 }}>{edit.title}</div>}
                    {(isAdmin || !!edit.canEditText) && (<>
                    <label style={lab}>Title</label>
                    <input value={edit.title} maxLength={255} onChange={(e) => setEdit({ ...edit, title: e.target.value })} style={{ ...ctl, width: "100%", marginBottom: 12 }} />
                    {isAdmin && (
                    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10, marginBottom: 12 }}>
                      <div><label style={lab}>Vendor</label><input value={edit.vendor ?? ""} onChange={(e) => setEdit({ ...edit, vendor: e.target.value })} style={{ ...ctl, width: "100%" }} /></div>
                      <div><label style={lab}>Type</label><input value={edit.productType ?? ""} onChange={(e) => setEdit({ ...edit, productType: e.target.value })} style={{ ...ctl, width: "100%" }} /></div>
                    </div>
                    )}
                    <label style={lab}>Tags (comma-separated)</label>
                    <input value={edit.tags ?? ""} onChange={(e) => setEdit({ ...edit, tags: e.target.value })} style={{ ...ctl, width: "100%", marginBottom: 12 }} />
                    <label style={lab}>Description (HTML)</label>
                    <textarea value={edit.bodyHtml ?? ""} onChange={(e) => setEdit({ ...edit, bodyHtml: e.target.value })} rows={4} style={{ ...ctl, width: "100%", resize: "vertical", marginBottom: 14 }} />
                    </>)}
                    {/* v142 · Custom options ngay trong listing — trước đây chỉ sửa được qua action hàng loạt.
                        Nút riêng như Save feed copy: ô cá nhân hoá nằm ở metafield, không đi cùng Save chính. */}
                    <div style={{ border: `1px solid ${SHOP_GREEN}44`, borderRadius: 10, padding: "12px 14px", marginBottom: 14, background: "#F7FAF5" }}>
                      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, marginBottom: 8 }}>
                        <div style={{ fontSize: 12.5, fontWeight: 800, color: SHOP_GREEN }}>Custom options ({edPers.length}/10)</div>
                        <div style={{ fontSize: 11, color: "var(--muted)" }}>
                          {edPersOwn ? "this listing only" : edPersTpl ? `following template “${edPersTpl}”` : "no template match"}
                        </div>
                      </div>
                      <CustomOptions fields={edPers} onChange={setEdPers} accent={SHOP_GREEN} onEditingChange={setEdPersEditing} max={10} />
                      <div style={{ display: "flex", alignItems: "center", gap: 10, marginTop: 10, flexWrap: "wrap" }}>
                        {edPersOwn && <button disabled={busy} onClick={clearEdPers} style={{ ...ghost, padding: "7px 14px", fontSize: 12.5 }}>Use the template instead</button>}
                      </div>
                    </div>
                    {/* v264 · OPTIONS builder — gõ option/giá trị là TỰ xổ lại variants.
                        v669 · mở cho cả SELLER: chỉnh giá bán, thêm variants — Save tự push lên Shopify. */}
                    <label style={lab}>Options</label>
                    <div style={{ border: "1px solid var(--line)", borderRadius: 10, padding: 10, marginBottom: 10 }}>
                      {(edit.options ?? []).map((o, i) => (
                        <div key={`opt-${i}`} style={{ display: "flex", gap: 8, alignItems: "center", marginBottom: 8, flexWrap: "wrap" }}>
                          <input value={o.name} onChange={(e) => setOptName(i, e.target.value)} placeholder="Size" style={{ ...ctl, width: 120, padding: "6px 8px" }} />
                          <input defaultValue={(o.values ?? []).join(", ")} key={`vals-${i}`} onChange={(e) => setOptValues(i, e.target.value)} placeholder="12x4, 16x12" style={{ ...ctl, flex: 1, minWidth: 150, padding: "6px 8px" }} />
                          <button onClick={() => delOption(i)} style={{ ...ghost, padding: "6px 10px", fontSize: 12 }}>✕</button>
                        </div>
                      ))}
                      {(edit.options ?? []).length < 3 && <button onClick={addOption} style={{ ...ghost, padding: "6px 12px", fontSize: 12.5 }}>+ Add option</button>}
                    </div>
                    {editFix && <div style={{ fontSize: 12.5, color: "#8A5A00", background: "#FFF7E6", border: "1px solid #F3DDAF", borderRadius: 8, padding: "8px 10px", marginBottom: 10 }}>{editFix}</div>}
                    {!editFix && !variantsMatchOptions(edit.options, edit.variants) && (
                      <div style={{ fontSize: 12.5, color: "#8A5A00", background: "#FFF7E6", border: "1px solid #F3DDAF", borderRadius: 8, padding: "8px 10px", marginBottom: 10, display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
                        <span>Options and variants do not match, so Shopify will reject this listing.</span>
                        <button onClick={() => recompute(edit.options ?? [])} style={{ ...ghost, padding: "5px 12px", fontSize: 12.5 }}>Rebuild variants</button>
                      </div>
                    )}
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
                      <label style={lab}>Variants ({edit.variants.length}) — price / compare-at / SKU</label>
                      <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                        <span style={{ fontSize: 11, color: "var(--muted)" }}>Set price for all:</span>
                        <input type="number" step="0.01" min="0" placeholder="0.00" onBlur={(e) => setAllPrices(e.target.value)} style={{ ...ctl, width: 90, padding: "5px 8px", textAlign: "right" }} />
                      </div>
                    </div>
                    <div style={{ border: "1px solid var(--line)", borderRadius: 10, overflow: "hidden" }}>
                      <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12.5 }}>
                        <thead><tr style={{ background: "#FAFBFC", color: "var(--muted)", fontSize: 11 }}>
                          <th style={{ padding: "6px 8px", textAlign: "left" }}>Variant</th>
                          <th style={{ padding: "6px 8px", textAlign: "right" }}>Price</th>
                          <th style={{ padding: "6px 8px", textAlign: "right" }}>Compare-at</th>
                          <th style={{ padding: "6px 8px", textAlign: "left" }}>SKU</th>
                          <th style={{ padding: "6px 8px", textAlign: "right" }}>Inv</th>
                        </tr></thead>
                        <tbody>
                          {edit.variants.map((v, i) => (
                            <tr key={v.id || i} style={{ borderTop: "1px solid var(--line)" }}>
                              <td style={{ padding: "6px 8px" }}>{(v.selectedOptions ?? []).map((o) => o.value).join(" / ") || v.title || "Default"}</td>
                              <td style={{ padding: "4px 8px", textAlign: "right" }}><input type="number" step="0.01" min="0" value={v.price} onChange={(e) => setV(i, "price", e.target.value)} style={{ ...ctl, width: 82, padding: "6px 8px", textAlign: "right" }} /></td>
                              <td style={{ padding: "4px 8px", textAlign: "right" }}><input type="number" step="0.01" min="0" value={v.compareAtPrice ?? ""} onChange={(e) => setV(i, "compareAtPrice", e.target.value)} placeholder="—" style={{ ...ctl, width: 82, padding: "6px 8px", textAlign: "right" }} /></td>
                              {/* v671 · seller thấy SKU nhưng KHÔNG sửa được (SKU là chìa khoá map nhà in) — server cũng chặn */}
                              <td style={{ padding: "4px 8px" }}><input value={v.sku} readOnly={!isAdmin} title={isAdmin ? undefined : "SKU is managed by admin (used for supplier mapping)"} onChange={(e) => { if (isAdmin) setV(i, "sku", e.target.value); }} style={{ ...ctl, width: 120, padding: "6px 8px", ...(isAdmin ? {} : { background: "#F2F4F7", color: "var(--muted)", cursor: "not-allowed" }) }} /></td>
                              <td style={{ padding: "6px 8px", textAlign: "right", color: "var(--muted)" }}>{v.inventoryQty ?? "—"}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    <div style={{ display: "flex", justifyContent: "flex-end", alignItems: "center", gap: 10, marginTop: 16, flexWrap: "wrap" }}>
                      {edit.shopifyProductId && <button disabled={busy} onClick={reloadFromShopify} title="Discard the edits saved in FUSION and load this product again from Shopify" style={{ ...linkBtn("var(--muted)"), fontSize: 12.5, marginRight: "auto" }}>Reload from Shopify</button>}
                      <button onClick={() => setEditId(null)} style={ghost}>Cancel</button>
                      {/* v765 · chưa Active: hai nút như Shopify — lưu ở trạng thái nháp, hoặc Publish (lưu + push + bật Active) */}
                      {(() => {
                        const canPublish = (isAdmin || !!edit.canSetStatus) && String(edit.status).toUpperCase() !== "ACTIVE" && String(edit.status).toUpperCase() !== "ARCHIVED";
                        const saveLabel = !edit.shopifyProductId ? "Save draft" : canPublish ? "Save as draft" : "Save (auto-updates Shopify)";
                        return (<>
                          <button disabled={busy} onClick={() => saveEdit(false)} title={!edit.shopifyProductId ? "Keep it as a draft in FUSION — nothing is sent to Shopify yet" : "Save and update the product on Shopify"} style={canPublish ? { ...ghost, opacity: busy ? .6 : 1 } : { ...pill(SHOP_GREEN, "#fff"), opacity: busy ? .6 : 1 }}>{busy ? "Saving…" : saveLabel}</button>
                          {canPublish && <button disabled={busy} onClick={() => saveEdit(true)} title="Save, push to Shopify, set the listing Active and put it on every sales channel of the store" style={{ ...pill(SHOP_GREEN, "#fff"), opacity: busy ? .6 : 1 }}>{busy ? "Working…" : "Publish"}</button>}
                        </>);
                      })()}
                    </div>
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* BULK ACTION MODAL (tags / collection / channels / catalogs) */}
      {act && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(10,14,20,.45)", zIndex: 3000, display: "flex", alignItems: "center", justifyContent: "center", padding: 20 }} onClick={() => !busy && setAct(null)}>
          <div style={{ ...card, width: 440, maxWidth: "96vw", maxHeight: "90vh", overflowY: "auto", padding: 22 }} onClick={(e) => e.stopPropagation()}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 6 }}>
              <b style={{ fontSize: 16 }}>{act.title}</b>
              <button onClick={() => setAct(null)} style={{ background: "none", border: "none", fontSize: 18, cursor: "pointer", color: "var(--muted)" }}>✕</button>
            </div>
            <div style={{ fontSize: 12.5, color: "var(--muted)", marginBottom: 14 }}>
              {act.key === "set_template"
                ? <>Applies to <b>{sel.size}</b> selected product(s) — links the facts source for ✦ AI Optimize only. Nothing is sent to Shopify and the current description is not touched.</>
                : act.kind === "owner"
                ? <>Applies to <b>{sel.size}</b> selected listing(s) — sets the FUSION owner (seller) only. Nothing is sent to Shopify. Seller visibility, the seller filter and Meta Ads &quot;Spend by seller&quot; all follow this owner.</>
                : act.kind === "gprep"
                ? <>Applies to <b>{sel.size}</b> selected product(s). Writes SKU / metafields / image alt only — title, description, price and images are untouched, so this does not restart the Merchant Center review, and no Push is needed afterwards.</>
                : <>Applies to <b>{sel.size}</b> selected product(s) — runs on Shopify.</>}
            </div>

            {/* Công tắc chiều Add ↔ Remove — thay cho việc có 2 mục riêng trong menu. */}
            {(act.kind === "tags" || act.kind === "collection" || act.kind === "publication") && (
              <div style={{ display: "flex", gap: 0, marginBottom: 14, border: "1px solid var(--line)", borderRadius: 12, overflow: "hidden" }}>
                {(["add", "remove"] as const).map((m) => {
                  const on = actMode === m;
                  const label = act.kind === "publication" ? (m === "add" ? "Include in" : "Exclude from") : m === "add" ? "Add" : "Remove";
                  return (
                    <button key={m} onClick={() => setActMode(m)}
                      style={{ flex: 1, border: "none", padding: "9px 0", fontSize: 13, fontWeight: 700, cursor: "pointer", background: on ? (m === "add" ? "#E7F6EC" : "#FCEBEB") : "#fff", color: on ? (m === "add" ? "#15803d" : "#D14343") : "var(--muted)" }}>{label}</button>
                  );
                })}
              </div>
            )}

            {/* Hai lệnh gộp: tick bước nào chạy bước đó, chạy tuần tự trên MỘT thanh tiến độ. */}
            {(act.kind === "pushtpl" || act.kind === "gprep") && (
              <div style={{ display: "grid", gap: 2, marginBottom: 14 }}>
                {(act.kind === "pushtpl"
                  ? [
                      { k: "full", t: "Template preset", d: "Product type, vendor, theme template, category + metafields, options + variants + prices, delivery times, sales channels. ⚠ Rebuilds variants — any variant not in the template is deleted on Shopify.", off: false },
                      { k: "delivery", t: "Delivery times only", d: parts.full ? "Already included in Template preset." : "Writes metafield fusion.delivery only — no variant rebuild, safe on clean listings.", off: !!parts.full },
                      { k: "personalization", t: "Personalization fields", d: "Writes metafield fusion.options. If the template has no fields, the listing's fields are cleared.", off: false },
                    ]
                  : [
                      { k: "sku", t: "Generate missing SKUs", d: "Empty variants only — a variant that already has a SKU is never changed.", off: false },
                      { k: "fields", t: "Google feed fields", d: "Custom Product = true, Target audience narrowed to \"Kids\".", off: false },
                      { k: "alt", t: "Image alt text (AI vision)", d: `Images without alt only. Model: ${aiModel && visionIds.has(aiModel) ? (aiModels.find((m) => m.id === aiModel)?.name ?? aiModel) : `server default${aiModel ? " — the model picked on the toolbar cannot read images" : ""}`}.`, off: false },
                    ]
                ).map((s) => (
                  <label key={s.k} style={{ display: "flex", gap: 10, padding: "9px 10px", borderRadius: 10, cursor: s.off ? "default" : "pointer", opacity: s.off ? .45 : 1, background: parts[s.k] && !s.off ? "#F3FBF6" : "transparent" }}>
                    <input type="checkbox" disabled={s.off} checked={!!parts[s.k] && !s.off} onChange={(e) => setParts((p) => ({ ...p, [s.k]: e.target.checked }))} style={{ marginTop: 3 }} />
                    <span>
                      <span style={{ fontSize: 13.5, fontWeight: 700 }}>{s.t}</span>
                      <span style={{ display: "block", fontSize: 12, color: "var(--muted)", lineHeight: 1.5 }}>{s.d}</span>
                    </span>
                  </label>
                ))}
              </div>
            )}

            {act.kind === "pushtpl" && <label style={lab}>Template source</label>}

            {act.kind === "tags" && (
              <div>
                <label style={lab}>Tags (comma-separated)</label>
                <input autoFocus value={tagInput} onChange={(e) => setTagInput(e.target.value)} placeholder="e.g. summer, sale, tshirt" style={{ ...ctl, width: "100%" }} />
              </div>
            )}

            {act.kind === "replace" && (
              <div style={{ display: "grid", gap: 12 }}>
                <div>
                  <label style={lab}>Field</label>
                  <div style={{ display: "flex", gap: 16 }}>
                    <label style={{ display: "flex", alignItems: "center", gap: 7, fontSize: 13.5, cursor: "pointer" }}>
                      <input type="radio" name="frField" checked={frField === "body"} onChange={() => setFrField("body")} /> Description
                    </label>
                    <label style={{ display: "flex", alignItems: "center", gap: 7, fontSize: 13.5, cursor: "pointer" }}>
                      <input type="radio" name="frField" checked={frField === "title"} onChange={() => setFrField("title")} /> Title
                    </label>
                  </div>
                </div>
                <div>
                  <label style={lab}>Find (exact text — no wildcards)</label>
                  <textarea autoFocus value={frFind} onChange={(e) => setFrFind(e.target.value)} rows={4} style={{ ...ctl, width: "100%", resize: "vertical", fontFamily: "ui-monospace, monospace", fontSize: 12.5 }} />
                </div>
                <div>
                  <label style={lab}>Replace with (leave empty to delete)</label>
                  <textarea value={frReplace} onChange={(e) => setFrReplace(e.target.value)} rows={4} style={{ ...ctl, width: "100%", resize: "vertical", fontFamily: "ui-monospace, monospace", fontSize: 12.5 }} />
                </div>
              </div>
            )}

            {act.kind !== "tags" && act.kind !== "replace" && act.kind !== "gprep" && (
              act.loading ? <div style={{ padding: "24px 0", textAlign: "center", color: "var(--muted)" }}>Loading…</div>
              : act.items.length === 0 ? <div style={{ padding: "20px 0", textAlign: "center", color: "var(--muted)" }}>{act.kind === "collection" ? "No manual collections on this store." : act.kind === "template" ? "No templates for this store — create one in Manage Templates · Shopify." : act.kind === "owner" ? "No sellers found — add sellers in Manage Users first." : "None available on this store."}</div>
              : <div style={{ display: "grid", gap: 4, maxHeight: 320, overflowY: "auto" }}>
                  {act.items.map((it) => (act.kind === "collection" || act.kind === "template" || act.kind === "pushtpl" || act.kind === "owner") ? (
                    <label key={it.id} style={{ display: "flex", alignItems: "center", gap: 10, padding: "8px 10px", borderRadius: 10, cursor: "pointer", background: pickOne === it.id ? "#F3FBF6" : "transparent" }}>
                      <input type="radio" name="pickCol" checked={pickOne === it.id} onChange={() => setPickOne(it.id)} />
                      <span style={{ fontSize: 13.5 }}>{it.label}</span>
                    </label>
                  ) : (
                    <label key={it.id} style={{ display: "flex", alignItems: "center", gap: 10, padding: "8px 10px", borderRadius: 10, cursor: "pointer", background: pickMany.has(it.id) ? "#F3FBF6" : "transparent" }}>
                      <input type="checkbox" checked={pickMany.has(it.id)} onChange={() => setPickMany((s) => { const n = new Set(s); n.has(it.id) ? n.delete(it.id) : n.add(it.id); return n; })} />
                      <span style={{ fontSize: 13.5 }}>{it.label}</span>
                    </label>
                  ))}
                </div>
            )}

            <div style={{ display: "flex", justifyContent: "flex-end", gap: 10, marginTop: 18 }}>
              <button onClick={() => setAct(null)} style={ghost}>Cancel</button>
              <button disabled={busy || act.loading} onClick={submitAct} style={{ ...pill(SHOP_GREEN, "#fff"), opacity: (busy || act.loading) ? .6 : 1 }}>{busy ? "Working…" : "Apply"}</button>
            </div>
          </div>
        </div>
      )}

      {/* v141 · CUSTOM OPTIONS — bố cục theo đúng trình soạn listing của Etsy:
          danh sách field (Edit / Delete) + nút Add field, tối đa 5 field. */}
      {persOpen && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(10,14,20,.45)", zIndex: 3000, display: "flex", alignItems: "center", justifyContent: "center", padding: 20 }} onClick={() => !busy && setPersOpen(false)}>
          <div style={{ ...card, width: 560, maxWidth: "96vw", maxHeight: "90vh", overflowY: "auto", padding: 22 }} onClick={(e) => e.stopPropagation()}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 6 }}>
              <b style={{ fontSize: 16 }}>Custom options</b>
              <button onClick={() => setPersOpen(false)} style={{ background: "none", border: "none", fontSize: 18, cursor: "pointer", color: "var(--muted)" }}>✕</button>
            </div>
            <div style={{ fontSize: 12.5, color: "var(--muted)", marginBottom: 14, lineHeight: 1.5 }}>
              {persInfo.count > 1
                ? <><b>{persInfo.count}</b> listings selected — loaded from <b>{persInfo.title}</b>. Saving writes the same fields to all {persInfo.count}.</>
                : <><b>{persInfo.title}</b>{persInfo.source === "template" ? <> — currently following the template <b>{persInfo.templateName}</b>. Saving makes it this listing&apos;s own.</> : persInfo.source === "product" ? <> — this listing has its own fields.</> : <> — no fields yet.</>}</>}
            </div>

            {persLoading ? <div style={{ padding: "28px 0", textAlign: "center", color: "var(--muted)" }}>Loading…</div> : (
              <>
                <CustomOptions fields={persFields} onChange={setPersFields} accent={SHOP_GREEN} onEditingChange={setPersEditing} />

                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, marginTop: 18 }}>
                  <button onClick={clearPers} disabled={busy || persInfo.source !== "product"} style={{ ...linkBtn("var(--muted)"), opacity: persInfo.source === "product" ? 1 : .4, cursor: persInfo.source === "product" ? "pointer" : "default" }}>Use the template instead</button>
                  <div style={{ display: "flex", gap: 10 }}>
                    <button onClick={() => setPersOpen(false)} style={ghost}>Cancel</button>
                    <button disabled={busy || persEditing} onClick={savePers} style={{ ...pill(SHOP_GREEN, "#fff"), opacity: (busy || persEditing) ? .6 : 1 }}>{busy ? "Working…" : "Save & push"}</button>
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* EXPORT PINTEREST — chỉ tạo file CSV, không chạm Shopify. */}
      {/* v297 · Push to Amazon — chọn TEMPLATE trước rồi mới stage. */}
      {amzPushOpen && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(10,14,20,.45)", zIndex: 3000, display: "flex", alignItems: "center", justifyContent: "center", padding: 20 }} onClick={() => !busy && setAmzPushOpen(false)}>
          <div style={{ ...card, width: "min(460px, 100%)", padding: 22 }} onClick={(e) => e.stopPropagation()}>
            <b style={{ fontSize: 16, display: "flex", alignItems: "center", gap: 8 }}><AmazonLogo size={20} /> Push to Amazon ({sel.size} selected)</b>
            <div style={{ fontSize: 12.5, color: "var(--muted)", margin: "6px 0 14px" }}>
              Pick the Amazon template for these listings — it decides variations, prices and the customization set. It is pinned on each staged product (changeable later in its detail).
            </div>
            <label style={lab}>Amazon template</label>
            <select value={amzTplPick} onChange={(e) => setAmzTplPick(e.target.value)} style={{ ...ctl, width: "100%", marginBottom: 16 }}>
              <option value="">Auto — match by Product type</option>
              {amzTpls.map((t) => <option key={t.id} value={t.id}>Pinned: {t.name}{t.productType ? ` — ${t.productType}` : ""}</option>)}
            </select>
            <div style={{ display: "flex", gap: 10, justifyContent: "flex-end" }}>
              <button disabled={busy} onClick={() => setAmzPushOpen(false)} style={{ ...pill("#EEF1F5", "#333"), padding: "8px 14px" }}>Cancel</button>
              <button disabled={busy} onClick={doPushAmazon} style={{ ...pill("#FF9900", "#111"), padding: "8px 16px" }}>Push</button>
            </div>
          </div>
        </div>
      )}

      {/* v287 · Run pipeline — tick bước → Start. Skip done tự bỏ qua con đã xong ở từng bước. */}
      {pipeOpen && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(10,14,20,.45)", zIndex: 3000, display: "flex", alignItems: "center", justifyContent: "center", padding: 20 }} onClick={() => !busy && setPipeOpen(false)}>
          <div style={{ ...card, width: "min(560px, 100%)", padding: 22 }} onClick={(e) => e.stopPropagation()}>
            <b style={{ fontSize: 16, display: "flex", alignItems: "center", gap: 8 }}>⚡ Run pipeline ({sel.size} selected)</b>
            <div style={{ fontSize: 12.5, color: "var(--muted)", margin: "6px 0 14px" }}>
              Runs the finishing chain in order, one progress bar per step. Model: {aiModel || "server default"}.
            </div>
            {([
              ["ai", "1 · AI Optimize", "Writes title/SEO/description — skips listings already optimized"],
              ["push", "2 · Push to Shopify", "Pushes edited (dirty) listings only"],
              ["gprep", "3 · Google prep", "SKU + Google fields + image alt — skips what's already filled"],
              ["feed", "4 · Feed copy (AI)", "Merchant Center title + long description — skips listings with feed"],
              ["active", "5 · Set as Active", "Publishes listings still in Draft"],
              ["amazon", "6 · Amazon", "Push to Manage Products Amazon + AI Amazon copy"],
            ] as [string, string, string][]).map(([k, t, d]) => (
              <label key={k} style={{ display: "flex", gap: 10, alignItems: "flex-start", padding: "8px 10px", borderRadius: 10, cursor: "pointer", background: pipeSteps[k] ? "#F3FBF6" : "transparent", marginBottom: 4 }}>
                <input type="checkbox" checked={!!pipeSteps[k]} onChange={() => setPipeSteps((p) => ({ ...p, [k]: !p[k] }))} style={{ marginTop: 3 }} />
                <span><b style={{ fontSize: 13 }}>{t}</b><br /><span style={{ fontSize: 11.5, color: "var(--muted)" }}>{d}</span></span>
              </label>
            ))}
            <label style={{ display: "flex", gap: 8, alignItems: "center", margin: "10px 0 16px", fontSize: 12.5, cursor: "pointer" }}>
              <input type="checkbox" checked={pipeSkipDone} onChange={() => setPipeSkipDone((v) => !v)} />
              Skip items already done at each step (recommended)
            </label>
            <div style={{ display: "flex", gap: 10, justifyContent: "flex-end" }}>
              <button disabled={busy} onClick={() => setPipeOpen(false)} style={{ ...pill("#EEF1F5", "#333"), padding: "8px 14px" }}>Cancel</button>
              <button disabled={busy || !Object.values(pipeSteps).some(Boolean)} onClick={runPipeline} style={{ ...pill("linear-gradient(135deg,#1F6F45,#0E4429)", "#fff"), padding: "8px 16px" }}>Start pipeline</button>
            </div>
          </div>
        </div>
      )}

      {/* v440 · META ADS KIT — click any element to copy it (no buttons, no captions, English only).
          Green flash = copied. Primary/headline stay editable; clicking copies the current value. */}
      {adsKitOpen && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(10,14,20,.45)", zIndex: 3000, display: "flex", alignItems: "flex-start", justifyContent: "center", padding: "4vh 16px", overflowY: "auto" }} onClick={() => setAdsKitOpen(false)}>
          <div style={{ ...card, width: 860, maxWidth: "97vw", padding: 22 }} onClick={(e) => e.stopPropagation()}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 10 }}>
              <b style={{ fontSize: 16 }}>🎯 Meta Ads Kit — {Object.keys(kitTexts).length} products</b>
              <button onClick={() => setAdsKitOpen(false)} style={{ background: "none", border: "none", fontSize: 18, cursor: "pointer", color: "var(--muted)" }}>✕</button>
            </div>
            {/* v446 · Config panel — style đồng bộ kiểu Ads Manager. */}
            <div style={{ background: "#F6F7F9", border: "1px solid #E6E9EE", borderRadius: 16, padding: 16, marginBottom: 16 }}>
              {/* v558 · 2 truc chon tuong minh: Campaign (moi / co san) + Ad set (moi / co san) */}
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr 1fr", gap: 12, marginBottom: 12 }}>
                <div><span style={kitLab}>Campaign</span>
                  {kitTargets?.camps.length ? (
                    <select value={kitCampId} style={{ ...kitIn, padding: "9px 8px" }}
                      onChange={(e) => {
                        const id = e.target.value; setKitCampId(id);
                        const c = kitTargets.camps.find((x) => x.id === id); if (id && c) setKitCampaign(c.name);
                        // v559 · ad set đang chọn không thuộc campaign mới → quay về Create NEW ad set
                        if (kitMode === "existing" && kitAdsetId) { const cur = kitTargets.adsets.find((x) => x.id === kitAdsetId); if (!cur || cur.campId !== id) { setKitAdsetId(""); setKitMode("single"); } }
                      }}>
                      <option value="">➕ Create NEW campaign</option>
                      {kitTargets.camps.map((c) => <option key={c.id} value={c.id}>{(c.status === "ACTIVE" ? "🟢 " : "⏸ ") + c.name}</option>)}
                    </select>
                  ) : (
                    <input value={kitCampaign} onChange={(e) => setKitCampaign(e.target.value)} style={kitIn} />
                  )}</div>
                {!kitCampId ? (
                  <div><span style={kitLab}>New campaign name</span>
                    <input value={kitCampaign} onChange={(e) => setKitCampaign(e.target.value)} style={kitIn} /></div>
                ) : <div />}
                <div><span style={kitLab}>Ad set</span>
                  {kitTargets?.adsets.length ? (
                    <select value={kitMode === "existing" ? kitAdsetId : ""} style={{ ...kitIn, padding: "9px 8px" }}
                      onChange={(e) => {
                        const id = e.target.value;
                        if (!id) { setKitAdsetId(""); if (kitMode === "existing") setKitMode("single"); return; }
                        setKitAdsetId(id); setKitMode("existing");
                        const a = kitTargets.adsets.find((x) => x.id === id);
                        if (a) { setKitAdset(a.name); if (a.campId) { setKitCampId(a.campId); const c = kitTargets.camps.find((x) => x.id === a.campId); if (c) setKitCampaign(c.name); } }
                      }}>
                      <option value="">➕ Create NEW ad set(s)</option>
                      {/* v559 · chỉ liệt kê ad set THUỘC campaign đang chọn — campaign mới thì chưa có ad set nào */}
                      {kitTargets.adsets.filter((a) => (!!kitCampId && a.campId === kitCampId) || a.id === kitAdsetId).map((a) => (
                        <option key={a.id} value={a.id}>{(a.status === "ACTIVE" ? "🟢 " : "⏸ ") + a.name + (a.budget ? ` · $${a.budget}/d` : "")}</option>
                      ))}
                    </select>
                  ) : (
                    <input value={kitAdset} onChange={(e) => setKitAdset(e.target.value)} style={kitIn} />
                  )}</div>
                {kitMode !== "existing" ? (
                  <div><span style={kitLab}>{kitMode === "per_ad" ? "New ad set name prefix" : "New ad set name"}</span>
                    <input value={kitAdset} onChange={(e) => setKitAdset(e.target.value)} style={kitIn} /></div>
                ) : <div />}
              </div>
              {kitMode === "custom" && (
                <div style={{ marginBottom: 12 }}>
                  <span style={kitLab}>Ad sets (name + own $/day) — assign each product in the dropdown next to its images</span>
                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 4 }}>
                    {kitAdsets.map((a, i) => (
                      <span key={i} style={{ display: "inline-flex", gap: 6, alignItems: "center", background: "#fff", border: "1px solid #E6E9EE", borderRadius: 10, padding: "6px 8px" }}>
                        <input value={a.name} placeholder="Ad set name (vd Halloween)" onChange={(e) => setKitAdsets((l) => l.map((x, xi) => xi === i ? { ...x, name: e.target.value } : x))} style={{ ...kitIn, width: 170, padding: "6px 8px" }} />
                        <span style={{ fontSize: 12 }}>$</span>
                        <input value={a.budget} onChange={(e) => setKitAdsets((l) => l.map((x, xi) => xi === i ? { ...x, budget: e.target.value.replace(/[^\d.]/g, "") } : x))} style={{ ...kitIn, width: 56, padding: "6px 8px", textAlign: "center" }} />
                        <span style={{ fontSize: 11, color: "var(--muted)" }}>/day</span>
                        <button onClick={() => setKitAdsets((l) => l.filter((_, xi) => xi !== i))} style={{ border: "none", background: "transparent", cursor: "pointer", color: "var(--muted)", fontSize: 13 }}>✕</button>
                      </span>
                    ))}
                    <button onClick={() => setKitAdsets((l) => [...l, { name: "", budget: "25" }])} style={{ border: "1px dashed #C9D2DE", background: "transparent", borderRadius: 10, padding: "6px 12px", fontSize: 12, cursor: "pointer", color: "#1D4ED8", fontWeight: 700 }}>+ Ad set</button>
                  </div>
                </div>
              )}
              <div style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "flex-end" }}>
                <div style={{ width: 140 }}><span style={kitLab}>Ad name prefix</span>
                  <input value={kitPrefix} onChange={(e) => setKitPrefix(e.target.value)} style={kitIn} /></div>
                {kitMode !== "existing" && (
                  <div style={{ width: 235 }}><span style={kitLab}>Structure</span>
                    <select value={kitMode} onChange={(e) => setKitMode(e.target.value as "per_ad" | "single" | "custom" | "existing")} style={{ ...kitIn, padding: "9px 8px" }}>
                      <option value="per_ad">1 ad set per ad — $X each (screening test)</option>
                      <option value="single">1 NEW ad set with all ads</option>
                      <option value="custom">Custom ad sets — assign each ad (TEST branches)</option>
                      {!kitTargets?.adsets.length && <option value="existing">Into EXISTING ad set (paste ID)</option>}
                    </select></div>
                )}
                {kitMode === "existing" && (
                  <div style={{ alignSelf: "center", fontSize: 12, color: "var(--muted)", fontWeight: 600 }}>→ ads will be pushed into the selected EXISTING ad set (PAUSED)</div>
                )}
                {(kitMode === "per_ad" || kitMode === "single") && (
                  <div style={{ width: 86 }}><span style={kitLab}>{kitMode === "single" ? "$ / day (ad set)" : "$ / day each"}</span>
                    <input value={kitBudget} onChange={(e) => setKitBudget(e.target.value.replace(/[^\d.]/g, ""))} style={{ ...kitIn, textAlign: "center" }} /></div>
                )}
                {kitMode !== "existing" && (
                  <div style={{ width: 150 }}><span style={kitLab}>Pixel ID</span>
                    <input value={kitPixel} onChange={(e) => setKitPixel(e.target.value.replace(/\D/g, ""))} style={kitIn} /></div>
                )}
                {!kitTargets?.camps.length && (
                  <div style={{ width: 150 }}><span style={kitLab}>Campaign ID</span>
                    <input value={kitCampId} onChange={(e) => setKitCampId(e.target.value.replace(/\D/g, ""))} placeholder="empty = create new" style={kitIn} /></div>
                )}
                {kitMode === "existing" && !kitTargets?.adsets.length && (
                  <div style={{ width: 170 }}><span style={kitLab}>Ad set ID (target) *</span>
                    <input value={kitAdsetId} onChange={(e) => setKitAdsetId(e.target.value.replace(/\D/g, ""))} placeholder="paste from Meta Ads Center" style={kitIn} /></div>
                )}
                {kitMode !== "existing" && (
                  <div style={{ width: 118 }}><span style={kitLab}>Age</span>
                    <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                      <input value={kitAgeMin} onChange={(e) => setKitAgeMin(e.target.value.replace(/\D/g, ""))} style={{ ...kitIn, width: 50, textAlign: "center", padding: "9px 4px" }} />
                      <span style={{ color: "var(--muted)" }}>–</span>
                      <input value={kitAgeMax} onChange={(e) => setKitAgeMax(e.target.value.replace(/\D/g, ""))} style={{ ...kitIn, width: 50, textAlign: "center", padding: "9px 4px" }} />
                    </div></div>
                )}
                {kitMode !== "existing" && (
                  <div style={{ width: 90 }}><span style={kitLab}>Countries</span>
                    <input value={kitCountries} onChange={(e) => setKitCountries(e.target.value.toUpperCase())} placeholder="US" style={{ ...kitIn, textAlign: "center" }} /></div>
                )}
                {kitMode !== "existing" && (
                  <div><span style={kitLab}>Start date · Vietnam time (your local)</span>
                    <div style={{ display: "flex", gap: 8 }}>
                      <span style={{ display: "inline-flex", alignItems: "center", gap: 7, background: "#EEF0F3", borderRadius: 10, padding: "0 12px" }}>
                        <span style={{ fontSize: 13 }}>🗓</span>
                        <input type="date" value={kitStartDate} onChange={(e) => setKitStartDate(e.target.value)}
                          style={{ border: "none", background: "transparent", font: "inherit", fontSize: 13, padding: "9px 0", outline: "none", width: 118 }} />
                      </span>
                      <span style={{ display: "inline-flex", alignItems: "center", gap: 7, background: "#EEF0F3", borderRadius: 10, padding: "0 12px" }}>
                        <span style={{ fontSize: 13 }}>🕐</span>
                        <input type="time" value={kitStartTime} onChange={(e) => setKitStartTime(e.target.value)}
                          style={{ border: "none", background: "transparent", font: "inherit", fontSize: 13, padding: "9px 0", outline: "none", width: 110 }} />
                      </span>
                    </div>
                    {/* v455 · chip chọn nhanh — không phải mò date picker; ✕ ASAP = chạy ngay khi Meta duyệt xong. */}
                    <div style={{ display: "flex", gap: 4, marginTop: 6, flexWrap: "wrap" }}>
                      <button onClick={() => { setKitStartDate(""); setKitStartTime(""); }} style={kitChip(!kitStartDate)}>⚡ ASAP</button>
                      <button onClick={() => setKitStartDate(kitDatePlus(0))} style={kitChip(!!kitStartDate && kitStartDate === kitDatePlus(0))}>Today</button>
                      <button onClick={() => setKitStartDate(kitDatePlus(1))} style={kitChip(kitStartDate === kitDatePlus(1))}>Tomorrow</button>
                      {(["00:00", "08:00", "20:00"] as const).map((tm) => (
                        <button key={tm} onClick={() => { setKitStartTime(tm); if (!kitStartDate) setKitStartDate(kitDatePlus(0)); }}
                          style={kitChip(!!kitStartDate && kitStartTime === tm)}>{tm}</button>
                      ))}
                    </div>
                    {/* v599 · quy đổi sang GIỜ AD ACCOUNT (Mỹ) — 20:00 VN hiện ngay là mấy giờ sáng bên Mỹ, kèm ngày */}
                    {(() => {
                      if (!kitStartCombined || !kitTz?.name) return null;
                      try {
                        const d = new Date(kitStartCombined);
                        if (isNaN(d.getTime())) return null;
                        const us = d.toLocaleString("en-US", { timeZone: kitTz.name, weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
                        return <div style={{ fontSize: 11, fontWeight: 700, color: "#B45309", marginTop: 6 }}>US ad-account time: {us} <span style={{ fontWeight: 600, color: "#8794A5" }}>· {kitTz.name}</span></div>;
                      } catch { return null; }
                    })()}</div>
                )}
                {/* v658/v664 · AUTO-POST — hiện ở MỌI chế độ (kể cả đẩy vào ad set CÓ SẴN; trước đây nằm trong
                    khối Start date nên mode "existing" bị giấu mất): lúc Push đăng mỗi ad thành BÀI CÔNG KHAI
                    trên page (ảnh + primary, link ở comment đầu) rồi ad chạy TRÊN bài đó. Dòng nào đã chọn/dán
                    post riêng thì vẫn dùng post đó. */}
                <label title="The post goes PUBLIC right at Push — scheduling the ad later gives the post time to gather engagement first."
                  style={{ display: "flex", alignItems: "center", gap: 7, alignSelf: "center", fontSize: 12.5, fontWeight: 700, cursor: "pointer", color: kitAutoPost ? "#2E7D46" : "var(--ink)" }}>
                  <input type="checkbox" checked={kitAutoPost} onChange={(e) => setKitAutoPost(e.target.checked)} style={{ accentColor: "#2E7D46" }} />
                  📣 Auto-post each ad as a PUBLIC page post &amp; run the ad on it
                </label>
                <span style={{ flex: 1 }} />
                <div style={{ display: "flex", gap: 8 }}>
                  {/* v455 · AI viết text quảng cáo cho cả lô — model chọn ngay đây (dùng chung model của trang). */}
                  <select value={aiModel} onChange={(e) => setAiModel(e.target.value)} title="AI model"
                    style={{ ...kitIn, width: 150, padding: "8px 8px", fontSize: 12 }}>
                    <option value="">Model: default</option>
                    {aiModels.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
                  </select>
                  <button onClick={() => kitAiGen(Object.keys(kitTexts))} disabled={!!kitAi.size || kitBusy}
                    style={{ ...ghost, padding: "9px 15px", fontSize: 12.5, borderRadius: 10, opacity: kitAi.size || kitBusy ? 0.55 : 1 }}>
                    {kitAi.size ? `✨ Writing… (${kitAi.size})` : "✨ AI copy"}
                  </button>
                  <button onClick={kitExport} disabled={kitBusy || !kitCampaign.trim() || !kitAdset.trim()}
                    style={{ ...ghost, padding: "9px 15px", fontSize: 12.5, borderRadius: 10, opacity: kitBusy || !kitCampaign.trim() || !kitAdset.trim() ? 0.55 : 1 }}>
                    {kitBusy ? "…" : "⬇ Import file"}
                  </button>
                  <button onClick={kitPush} disabled={kitBusy || (kitMode === "existing" ? !kitAdsetId : !(kitCampaign.trim() || kitCampId))}
                    style={{ ...pill(kitArm ? "#B45309" : "#16A34A", "#fff"), padding: "9px 18px", fontSize: 12.5, borderRadius: 10, opacity: kitBusy || (kitMode === "existing" ? !kitAdsetId : !(kitCampaign.trim() || kitCampId)) ? 0.55 : 1 }}>
                    {kitBusy ? "Working…" : kitArm ? "⚠ Click again to confirm" : "🚀 Push to Meta"}
                  </button>
                </div>
              </div>
            </div>
            {rows.filter((r) => kitTexts[r.id]).map((r, idx) => {
              const t = kitTexts[r.id];
              const adName = kitAdName(r.title, idx);
              const hit = (k: string) => kitCopied === r.id + k;
              const flash = (k: string) => (hit(k) ? { borderColor: "#16A34A", boxShadow: "0 0 0 2px rgba(22,163,74,.2)", background: "#F0FDF4" } : {});
              return (
                <div key={r.id} style={{ border: "1px solid var(--line)", borderRadius: 12, padding: 14, marginBottom: 12 }}>
                  <div style={{ display: "flex", gap: 12, alignItems: "flex-start" }}>
                    <div style={{ display: "flex", gap: 6, flexWrap: "wrap", width: 200, flexShrink: 0 }}>
                      {(r.imageUrls ?? (r.mainImage ? [r.mainImage] : [])).slice(0, 8).map((u, i) => {
                        const picked = (kitImg[r.id] || "") === u;
                        return (
                          <span key={i} style={{ position: "relative", display: "inline-block" }}>
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img src={u} alt="" onClick={() => setKitImg((m) => ({ ...m, [r.id]: u }))}
                              style={{ width: 92, height: 92, objectFit: "cover", borderRadius: 8, cursor: "pointer", display: "block",
                                border: picked ? "3px solid #16A34A" : "1px solid var(--line)", opacity: picked ? 1 : 0.75 }} />
                            {picked && <span style={{ position: "absolute", top: 4, left: 4, background: "#16A34A", color: "#fff", borderRadius: 999, fontSize: 10, fontWeight: 800, padding: "1px 6px" }}>✓</span>}
                            <a href={u} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()}
                              style={{ position: "absolute", bottom: 4, right: 4, background: "rgba(10,14,20,.55)", color: "#fff", borderRadius: 6, fontSize: 10.5, padding: "1px 5px", textDecoration: "none" }}>↗</a>
                          </span>
                        );
                      })}
                      {/* v674 · VIDEO thư viện của sản phẩm — bấm chọn làm creative như chọn ảnh.
                          Dòng có chọn post thì post thắng; bật Auto-post thì video được đăng thành
                          VIDEO POST công khai lúc Push rồi ad chạy trên bài đó (giống luồng ảnh). */}
                      {(() => {
                        const vids = (kitVids[r.id] ?? []).slice();
                        if (!vids.length && r.videoPublicUrl) vids.push({ code: r.videoCode ?? 0, title: "", thumbUrl: r.videoThumbUrl, publicUrl: r.videoPublicUrl });
                        return vids.map((v, i) => {
                          const picked = kitVideo[r.id]?.url === v.publicUrl;
                          return (
                            <span key={"v" + i} onClick={() => setKitVideo((m) => ({ ...m, [r.id]: picked ? undefined : { url: v.publicUrl, thumb: v.thumbUrl ?? "" } }))}
                              title={picked ? "VIDEO creative selected — click again to go back to image" : `Use video #${v.code} as the ad creative`}
                              style={{ position: "relative", display: "inline-block", cursor: "pointer" }}>
                              {v.thumbUrl ? (
                                // eslint-disable-next-line @next/next/no-img-element
                                <img src={v.thumbUrl} alt="" style={{ width: 92, height: 92, objectFit: "cover", borderRadius: 8, display: "block", border: picked ? "3px solid #7C3AED" : "1px solid var(--line)", opacity: picked ? 1 : 0.8, background: "#0B1220" }} />
                              ) : (
                                <span style={{ width: 92, height: 92, borderRadius: 8, background: "#0B1220", display: "flex", alignItems: "center", justifyContent: "center", color: "#fff", fontSize: 22, border: picked ? "3px solid #7C3AED" : "1px solid var(--line)" }}>🎬</span>
                              )}
                              <span style={{ position: "absolute", top: 4, left: 4, background: picked ? "#7C3AED" : "rgba(10,14,20,.6)", color: "#fff", borderRadius: 999, fontSize: 10, fontWeight: 800, padding: "1px 6px" }}>{picked ? "✓ VIDEO" : "▶"}</span>
                              <span style={{ position: "absolute", bottom: 4, left: 4, background: "#7C3AED", color: "#fff", borderRadius: 6, fontSize: 9, fontWeight: 800, padding: "1px 5px" }}>#{v.code}</span>
                            </span>
                          );
                        });
                      })()}
                      {/* v525 · ảnh ANGLE tự upload — chọn được như thumbnail thường */}
                      {(kitExtra[r.id] ?? []).map((u, i) => {
                        const picked = (kitImg[r.id] || "") === u;
                        return (
                          <span key={"x" + i} style={{ position: "relative", display: "inline-block" }}>
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img src={u} alt="" onClick={() => setKitImg((m) => ({ ...m, [r.id]: u }))}
                              style={{ width: 92, height: 92, objectFit: "cover", borderRadius: 8, cursor: "pointer", display: "block",
                                border: picked ? "3px solid #16A34A" : "1px dashed #7C3AED", opacity: picked ? 1 : 0.85 }} />
                            {picked && <span style={{ position: "absolute", top: 4, left: 4, background: "#16A34A", color: "#fff", borderRadius: 999, fontSize: 10, fontWeight: 800, padding: "1px 6px" }}>✓</span>}
                            <span style={{ position: "absolute", bottom: 4, left: 4, background: "#7C3AED", color: "#fff", borderRadius: 6, fontSize: 9, fontWeight: 800, padding: "1px 5px" }}>ANGLE</span>
                          </span>
                        );
                      })}
                      <label title="Upload a custom angle image for ads (does not touch the listing)"
                        style={{ width: 92, height: 92, borderRadius: 8, border: "1.5px dashed #C9D2DE", background: "#FAFBFC", display: "flex", alignItems: "center", justifyContent: "center", flexDirection: "column", gap: 2, cursor: "pointer", color: "#1D4ED8", fontSize: 11, fontWeight: 700 }}>
                        <span style={{ fontSize: 18 }}>{kitUpBusy === r.id ? "…" : "＋"}</span>
                        <span>{kitUpBusy === r.id ? "Uploading" : "Upload"}</span>
                        <input type="file" accept="image/*" hidden onChange={(e) => { kitUpload(r.id, e.target.files?.[0] ?? null); e.target.value = ""; }} />
                      </label>
                      {/* v525 · mode custom: ad này thuộc ad set nào */}
                      {kitMode === "custom" && (
                        <select value={kitItemAdset[r.id] ?? ""} onChange={(e) => setKitItemAdset((m) => ({ ...m, [r.id]: e.target.value }))}
                          style={{ width: "100%", border: "1px solid #C9D2DE", borderRadius: 8, padding: "6px 8px", fontSize: 12, background: "#fff" }}>
                          {kitAdsets.filter((x) => x.name.trim()).map((x) => <option key={x.name} value={x.name}>→ {x.name} (${x.budget}/day)</option>)}
                        </select>
                      )}
                    </div>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontWeight: 700, fontSize: 13.5, marginBottom: 6, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        {r.adsAt && <span title={`Meta ads exported ${new Date(r.adsAt).toLocaleString()}`} style={{ fontSize: 10, fontWeight: 800, padding: "1px 7px", borderRadius: 999, background: "#E7F0FF", color: "#1D4ED8", marginRight: 6, verticalAlign: "middle" }}>📣 ADS</span>}
                        {r.title}
                      </div>
                      <div style={{ display: "flex", gap: 8, alignItems: "center", marginBottom: 6, fontSize: 12, minWidth: 0 }}>
                        <code onClick={() => kitCopy(r.id + ":n", adName)} title="Click to copy"
                          style={{ background: "#F5F6F8", border: "1px solid var(--line)", borderRadius: 6, padding: "3px 8px", cursor: "pointer", ...flash(":n") }}>
                          {hit(":n") ? "✓ Copied" : adName}
                        </code>
                        <span style={{ flex: 1 }} />
                        {r.onlineStoreUrl
                          ? <span onClick={() => kitCopy(r.id + ":u", r.onlineStoreUrl!)} title="Click to copy"
                              style={{ maxWidth: 260, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", color: hit(":u") ? "#16A34A" : "#2563EB", border: "1px solid var(--line)", borderRadius: 6, padding: "3px 8px", cursor: "pointer", ...flash(":u") }}>
                              {hit(":u") ? "✓ Copied" : r.onlineStoreUrl.replace(/^https?:\/\//, "")}
                            </span>
                          : <span style={{ color: "var(--muted)" }}>No link</span>}
                      </div>
                      {/* v455 · ô sửa tự do (nhớ theo sản phẩm) + nút copy riêng — click vào ô không copy nữa. */}
                      <div style={{ display: "flex", gap: 6, alignItems: "stretch" }}>
                        <textarea value={t.primary} placeholder="Primary text" rows={3}
                          onChange={(e) => saveKitText(r.id, { primary: e.target.value })}
                          style={{ flex: 1, border: "1px solid var(--line)", borderRadius: 8, padding: "8px 10px", fontSize: 12.5, font: "inherit", resize: "vertical", boxSizing: "border-box", ...flash(":p") }} />
                        <button onClick={() => kitCopy(r.id + ":p", t.primary)} title="Copy primary text"
                          style={{ width: 34, border: "1px solid var(--line)", borderRadius: 8, background: hit(":p") ? "#DCFCE7" : "#fff", cursor: "pointer", fontSize: 13 }}>{hit(":p") ? "✓" : "📋"}</button>
                      </div>
                      <div style={{ display: "flex", gap: 6, marginTop: 6 }}>
                        <input value={t.headline} placeholder="Headline"
                          onChange={(e) => saveKitText(r.id, { headline: e.target.value })}
                          style={{ flex: 1, border: "1px solid var(--line)", borderRadius: 8, padding: "6px 10px", fontSize: 12.5, font: "inherit", boxSizing: "border-box", ...flash(":h") }} />
                        <button onClick={() => kitCopy(r.id + ":h", t.headline)} title="Copy headline"
                          style={{ width: 34, border: "1px solid var(--line)", borderRadius: 8, background: hit(":h") ? "#DCFCE7" : "#fff", cursor: "pointer", fontSize: 13 }}>{hit(":h") ? "✓" : "📋"}</button>
                        <button onClick={() => kitAiGen([r.id])} disabled={kitAi.has(r.id)} title="AI write this ad's copy (uses the selected model)"
                          style={{ width: 34, border: "1px solid var(--line)", borderRadius: 8, background: kitAi.has(r.id) ? "#FEF3C7" : "#fff", cursor: "pointer", fontSize: 13 }}>{kitAi.has(r.id) ? "…" : "✨"}</button>
                        <button onClick={() => saveKitText(r.id, kitDefaultText(r.title))} title="Reset to auto-generated text"
                          style={{ width: 34, border: "1px solid var(--line)", borderRadius: 8, background: "#fff", cursor: "pointer", fontSize: 13, color: "var(--muted)" }}>↺</button>
                      </div>
                      {/* v656 · Chạy ad TRÊN POST CÓ SẴN của page (giữ like/comment — social proof).
                          Chọn từ danh sách post gần đây (xếp theo tương tác) hoặc dán link/ID. Bỏ trống = dark post mới. */}
                      <div style={{ display: "flex", gap: 6, marginTop: 6, alignItems: "center" }}>
                        <div style={{ position: "relative" }}>
                          <button onClick={() => { loadPagePosts(); setKitPostPick(kitPostPick === r.id ? "" : r.id); }}
                            style={{ width: 220, textAlign: "left", border: "1px solid var(--line)", borderRadius: 8, padding: "6px 8px", fontSize: 12, background: "#fff", color: "var(--muted)", cursor: "pointer" }}>
                            ♻ Use existing page post… ▾
                          </button>
                          {/* v667 · panel có THUMBNAIL post — dễ nhận bài hơn dòng chữ trần */}
                          {kitPostPick === r.id && (
                            <div style={{ position: "absolute", top: "calc(100% + 4px)", left: 0, zIndex: 60, width: 380, maxHeight: 300, overflowY: "auto", background: "#fff", border: "1px solid var(--line)", borderRadius: 10, boxShadow: "0 10px 28px rgba(16,24,40,.16)", padding: 4 }}>
                              {pagePosts === null && <div style={{ padding: 10, fontSize: 12, color: "var(--muted)" }}>Loading page posts…</div>}
                              {pagePosts !== null && !pagePosts.length && <div style={{ padding: 10, fontSize: 12, color: "var(--muted)" }}>No posts found — check META_PAGE_ID / permissions</div>}
                              {(pagePosts ?? []).map((pp) => (
                                <div key={pp.id} onClick={() => { setKitPost((m) => ({ ...m, [r.id]: pp.id })); setKitPostPick(""); }}
                                  style={{ display: "flex", gap: 8, alignItems: "center", padding: "5px 6px", borderRadius: 8, cursor: "pointer", background: kitPost[r.id] === pp.id ? "#EAF3EA" : "transparent" }}>
                                  {pp.picture
                                    ? <img src={pp.picture} alt="" style={{ width: 44, height: 44, objectFit: "cover", borderRadius: 6, flexShrink: 0, border: "1px solid var(--line)" }} />
                                    : <div style={{ width: 44, height: 44, borderRadius: 6, background: "#EEF0F3", flexShrink: 0, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 16 }}>📝</div>}
                                  <span style={{ fontSize: 12, lineHeight: 1.35 }}>{pp.label}</span>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                        <input value={kitPost[r.id] ?? ""} onChange={(e) => setKitPost((m) => ({ ...m, [r.id]: e.target.value }))}
                          placeholder="…or paste post ID / facebook link (blank = new dark post)"
                          style={{ flex: 1, border: kitPost[r.id] ? "1px solid #16A34A" : "1px solid var(--line)", borderRadius: 8, padding: "6px 10px", fontSize: 12, boxSizing: "border-box" }} />
                        {kitPost[r.id] && <button onClick={() => setKitPost((m) => ({ ...m, [r.id]: "" }))} title="Clear — back to new dark post"
                          style={{ width: 34, border: "1px solid var(--line)", borderRadius: 8, background: "#fff", cursor: "pointer", fontSize: 13, color: "var(--red)" }}>✕</button>}
                        {/* v657 · mẫu mới chưa có post → đăng bài công khai NGAY từ ảnh + primary rồi dùng luôn */}
                        {!kitPost[r.id] && (
                          <button onClick={() => kitPostNow(r.id, r.title, kitImg[r.id] || r.mainImage || "", r.onlineStoreUrl)}
                            disabled={kitPosting.has(r.id)}
                            title="New design with no post yet? Publish a PUBLIC page post now (this image + primary text, link in first comment) and run the ad on it."
                            style={{ whiteSpace: "nowrap", border: "1px solid #BFE0BF", borderRadius: 8, padding: "6px 10px", fontSize: 12, fontWeight: 700, background: kitPosting.has(r.id) ? "#FEF3C7" : "#EAF3EA", color: "#2E7D46", cursor: "pointer" }}>
                            {kitPosting.has(r.id) ? "Posting…" : "📣 Post now & use"}
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {pinOpen && (() => {
        const picked = rows.filter((r) => sel.has(r.id));
        const pins = picked.reduce((n, r) => n + Math.min(r.imageCount || 0, pinPerProduct), 0);
        const noColl = picked.filter((r) => !r.collectionTitles?.length).length;
        const files = Math.max(1, Math.ceil(pins / Math.max(pinPerFile, 1)));
        return (
          <div style={{ position: "fixed", inset: 0, background: "rgba(10,14,20,.45)", zIndex: 3000, display: "flex", alignItems: "center", justifyContent: "center", padding: 20 }} onClick={() => !busy && setPinOpen(false)}>
            <div style={{ ...card, width: 440, maxWidth: "96vw", padding: 22 }} onClick={(e) => e.stopPropagation()}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 6 }}>
                <b style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 16 }}><PinLogo size={18} color={PIN_RED} /> Export Pinterest</b>
                <button onClick={() => setPinOpen(false)} style={{ background: "none", border: "none", fontSize: 18, cursor: "pointer", color: "var(--muted)" }}>✕</button>
              </div>
              <div style={{ fontSize: 12.5, color: "var(--muted)", marginBottom: 16 }}>
                <b>{pins}</b> pin(s) from <b>{picked.length}</b> product(s) → <b>{files}</b> file(s). Board = collection name. Upload in Pinterest → Settings → Import content.
              </div>

              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
                <div>
                  <label style={lab}>Images per product</label>
                  <select value={pinPerProduct} onChange={(e) => setPinPerProduct(Number(e.target.value))} style={{ ...ctl, width: "100%" }}>
                    {[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n}</option>)}
                  </select>
                </div>
                <div>
                  <label style={lab}>Pins per file (max 200)</label>
                  <input type="number" min={1} max={200} value={pinPerFile}
                    onChange={(e) => setPinPerFile(Math.min(200, Math.max(1, Number(e.target.value) || 1)))} style={{ ...ctl, width: "100%" }} />
                </div>
              </div>

              {noColl > 0 && (
                <div style={{ marginTop: 14, padding: "10px 12px", borderRadius: 10, background: "#FEF6E7", color: "#8A5B00", fontSize: 12.5, lineHeight: 1.5 }}>
                  {noColl} of {picked.length} product(s) are in no collection — their board falls back to the product type. Add them to a collection first if you want a specific board name.
                </div>
              )}

              <div style={{ display: "flex", justifyContent: "flex-end", gap: 10, marginTop: 18 }}>
                <button onClick={() => setPinOpen(false)} style={ghost}>Cancel</button>
                <button disabled={busy || pins === 0} onClick={doPinterest} style={{ ...pill(PIN_RED, "#fff"), opacity: (busy || pins === 0) ? .6 : 1 }}>{busy ? "Working…" : "Download CSV"}</button>
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
}
