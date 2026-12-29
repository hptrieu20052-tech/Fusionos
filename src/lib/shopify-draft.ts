// v756 · Bản nháp Shopify tạo TỪ ĐẦU (nút "New product" trên Manage Products · Shopify) — hàm THUẦN,
// không đụng DB / Shopify (test được). Trước đây listing chỉ sinh ra bằng 3 đường: Sync từ Shopify,
// Etsy → Push to Shopify, Woo → Copy to Shopify.
import type { Template } from "@/lib/shopify-template";
import type { SyncedOption, SyncedVariant } from "@/lib/shopify-products";
import { repairVariants } from "@/lib/variant-align";


/**
 * Options + variants của bản nháp theo TEMPLATE — cùng luật với Etsy → Shopify / Woo → Shopify:
 * tổ hợp theo tpl.variants, template chưa liệt kê thì nhân các option; giá + SKU theo từng tổ hợp.
 * Tối đa 100 variants (giới hạn hiện tại của template trong FUSION).
 */
export function draftFromTemplate(tpl: Pick<Template, "options" | "variants">): { options: SyncedOption[]; variants: SyncedVariant[] } {
  const tOpts = (Array.isArray(tpl.options) ? tpl.options : []).filter((o) => o && o.name && Array.isArray(o.values) && o.values.length);
  const tVars = Array.isArray(tpl.variants) ? tpl.variants : [];
  let options: SyncedOption[] = tOpts.map((o, i) => ({ name: o.name, position: i + 1, values: o.values.slice() }));
  // v765 · khoá option trong từng variant của template so KHÔNG phân biệt hoa thường / dấu cách thừa. Template lưu tên
  // option đã cắt khoảng trắng nhưng khoá trong variant giữ nguyên chữ gõ ("Size " ≠ "Size") → trước đây giá trị của
  // option đó rơi mất, bản nháp ra variant thiếu option và Shopify từ chối cả sản phẩm.
  const nk = (v: unknown) => String(v ?? "").replace(/\s+/g, " ").trim().toLowerCase();
  const recOf = (o: Record<string, string> | null | undefined): Record<string, string> => {
    const out: Record<string, string> = {};
    const src = (o && typeof o === "object" ? o : {}) as Record<string, string>;
    const ks = Object.keys(src);
    for (let i = 0; i < ks.length; i++) out[nk(ks[i])] = String(src[ks[i]] ?? "").replace(/\s+/g, " ").trim();
    return out;
  };
  type Combo = { rec: Record<string, string>; hit: { price?: string; sku?: string } | null };
  let combos: Combo[] = [{ rec: {}, hit: null }];
  if (tVars.length) combos = tVars.map((v) => ({ rec: recOf(v.options), hit: v }));
  else if (tOpts.length) {
    for (let i = 0; i < tOpts.length; i++) {
      const next: Combo[] = [];
      for (let c = 0; c < combos.length; c++) {
        for (let v = 0; v < tOpts[i].values.length; v++) {
          const row: Record<string, string> = {};
          for (const k of Object.keys(combos[c].rec)) row[k] = combos[c].rec[k];
          row[nk(tOpts[i].name)] = tOpts[i].values[v];
          next.push({ rec: row, hit: null });
        }
      }
      combos = next;
    }
  }
  const variants: SyncedVariant[] = combos.slice(0, 100).map((c) => {
    const hit = c.hit;
    const sel = tOpts.map((o) => ({ name: o.name, value: c.rec[nk(o.name)] ?? "" })).filter((x) => x.value);
    return {
      id: "", title: sel.map((s) => s.value).join(" / ") || "Default Title", selectedOptions: sel,
      price: hit?.price && /^\d/.test(String(hit.price)) ? String(hit.price) : "0.00",
      compareAtPrice: null, sku: String(hit?.sku ?? ""), barcode: "", inventoryItemId: null, inventoryQty: null,
    };
  });
  // Còn lệch (variant thiếu option, giá trị chưa có trong danh sách…) → sửa bằng đúng luật của lúc Push; không sửa
  // được thì để nguyên, Push sẽ báo rõ variant nào thiếu gì.
  const al = repairVariants(options, variants);
  if (!al.problems.length && al.options.length) {
    options = al.options.map((o, i) => ({ name: o.name, position: i + 1, values: o.values.map((x) => x.name) }));
    for (let i = 0; i < variants.length; i++) {
      const sel = (al.optionValues[i] ?? []).map((x) => ({ name: x.optionName, value: x.name }));
      variants[i].selectedOptions = sel;
      variants[i].title = sel.map((x) => x.value).join(" / ") || "Default Title";
    }
  }
  return { options, variants };
}

/** Không chọn template: một variant mặc định, giá 0.00 — người tạo tự đặt giá / thêm option trong Edit. */
export function blankDraft(): { options: SyncedOption[]; variants: SyncedVariant[] } {
  return {
    options: [],
    variants: [{ id: "", title: "Default Title", selectedOptions: [], price: "0.00", compareAtPrice: null, sku: "", barcode: "", inventoryItemId: null, inventoryQty: null }],
  };
}

/** "a, B ,a,, c_d" → "a, B, c d" — bỏ trùng (không phân biệt hoa thường), bỏ rỗng, tối đa 250 tag (giới hạn Shopify). */
export function cleanTags(v: unknown): string {
  const seen: Record<string, boolean> = {};
  const out: string[] = [];
  const parts = String(v ?? "").split(/[,\n]/);
  for (let i = 0; i < parts.length; i++) {
    const t = parts[i].replace(/_/g, " ").replace(/\s+/g, " ").trim().slice(0, 255);
    const k = t.toLowerCase();
    if (!t || seen[k]) continue;
    seen[k] = true;
    out.push(t);
    if (out.length >= 250) break;
  }
  return out.join(", ");
}

/**
 * Mô tả người dùng gõ trong hộp New product → HTML cho Shopify.
 * Đã có thẻ HTML thì giữ nguyên; chữ thường thì mỗi đoạn (cách nhau 1 dòng trống) thành <p>, xuống dòng đơn thành <br>,
 * và escape & < > để chữ gõ vào không bị hiểu thành thẻ.
 */
export function descriptionToHtml(v: unknown): string {
  const s = String(v ?? "").replace(/\r\n?/g, "\n").trim().slice(0, 20000);
  if (!s) return "";
  if (/<\/?[a-z][a-z0-9]*(\s[^<>]*)?>/i.test(s)) return s;
  const esc = (x: string) => x.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return s.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean).map((p) => `<p>${esc(p).replace(/\n/g, "<br>")}</p>`).join("");
}

/**
 * Bản nháp THÔ của chính người đó: chưa lên Shopify, do mình tạo, không stage từ Etsy, AI chưa viết lại.
 * v631 khoá title / mô tả / tags với seller để khỏi đè nội dung admin + AI đã hoàn thiện; bản nháp thô thì
 * chưa có gì để đè — người tạo gõ sai tự sửa được. Lên Shopify (có GID) hoặc AI đã viết là khoá lại như cũ.
 */
export function isOwnRawDraft(row: { gid?: string | null; createdBy?: string | null; etsyPid?: string | null; aiAt?: unknown }, userId: string): boolean {
  return !row.gid && !!row.createdBy && row.createdBy === userId && !row.etsyPid && !row.aiAt;
}

// ---------------------------------------------------------------------------
// v761 · New product KHÔNG cần template: giá + options gõ ngay trong hộp tạo (như trang Add product của Shopify),
// và COPY LISTING: nhân một listing đã có thành bản nháp mới. Hàm THUẦN — test được.
// ---------------------------------------------------------------------------

/** "12.5" / "$12,50" / 12.5 → "12.50". Không đọc được / âm / quá 999999.99 → null. */
export function parsePrice(v: unknown): string | null {
  const s = String(v ?? "").trim().replace(/[$\s]/g, "").replace(/,(\d{1,2})$/, ".$1").replace(/,/g, "");
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  const n = Math.round(parseFloat(s) * 100) / 100;
  if (!(n >= 0) || n > 999999.99) return null;
  return n.toFixed(2);
}

/** Như parsePrice nhưng không đọc được thì trả "0.00". */
export function cleanPrice(v: unknown): string {
  return parsePrice(v) ?? "0.00";
}

/**
 * v762 · GIÁ THEO MỘT OPTION (vd theo Size: 2XL đắt hơn các size còn lại). Variant nào có giá trị của option đó nằm trong
 * bảng giá thì lấy giá ấy; còn lại giữ giá đang có (giá chung). Tên option và giá trị so không phân biệt hoa thường.
 * Ô để trống, không đọc được hoặc bằng 0 thì bỏ qua — không bao giờ đặt một variant về $0 từ bảng này.
 * Trả về mảng MỚI (không sửa mảng vào) + số variant đã đổi giá.
 */
export function applyOptionPrices<T extends { selectedOptions?: { name?: string; value?: string }[]; price?: string }>(
  variants: T[], optionName: unknown, prices: unknown,
): { variants: T[]; applied: number } {
  const want = String(optionName ?? "").replace(/\s+/g, " ").trim().toLowerCase();
  const raw = (prices && typeof prices === "object" && !Array.isArray(prices) ? prices : {}) as Record<string, unknown>;
  const table: Record<string, string> = {};
  for (const k of Object.keys(raw)) {
    const pr = parsePrice(raw[k]);
    const key2 = k.replace(/\s+/g, " ").trim().toLowerCase();
    if (key2 && pr && pr !== "0.00") table[key2] = pr;
  }
  if (!want || !Object.keys(table).length) return { variants, applied: 0 };
  let applied = 0;
  const out = variants.map((v) => {
    const so = Array.isArray(v?.selectedOptions) ? v.selectedOptions : [];
    let val = "";
    for (let i = 0; i < so.length; i++) if (String(so[i]?.name ?? "").trim().toLowerCase() === want) { val = String(so[i]?.value ?? "").replace(/\s+/g, " ").trim().toLowerCase(); break; }
    const pr = val ? table[val] : undefined;
    if (!pr) return v;
    const next = {} as T;
    for (const k of Object.keys(v) as (keyof T)[]) next[k] = v[k];
    (next as { price?: string }).price = pr;
    applied++;
    return next;
  });
  return { variants: out, applied };
}

/**
 * Các dòng option người dùng gõ ("Size" + "S, M, L") → tối đa 3 option hợp lệ.
 * values nhận mảng hoặc chuỗi cách nhau bằng dấu phẩy; bỏ trống / trùng (không phân biệt hoa thường);
 * dòng thiếu tên hoặc không có giá trị nào thì bỏ; tên option trùng nhau giữ dòng đầu.
 */
export function parseOptionRows(raw: unknown): { name: string; values: string[] }[] {
  const out: { name: string; values: string[] }[] = [];
  const rows = Array.isArray(raw) ? raw : [];
  const seenName: Record<string, boolean> = {};
  for (let i = 0; i < rows.length && out.length < 3; i++) {
    const r = (rows[i] && typeof rows[i] === "object" ? rows[i] : {}) as { name?: unknown; values?: unknown };
    const name = String(r.name ?? "").replace(/\s+/g, " ").trim().slice(0, 255);
    const parts: unknown[] = Array.isArray(r.values) ? r.values : String(r.values ?? "").split(",");
    const values: string[] = [];
    const seen: Record<string, boolean> = {};
    for (let k = 0; k < parts.length; k++) {
      const val = String(parts[k] ?? "").replace(/\s+/g, " ").trim().slice(0, 255);
      const key2 = val.toLowerCase();
      if (!val || seen[key2]) continue;
      seen[key2] = true;
      values.push(val);
    }
    const nk = name.toLowerCase();
    if (!name || !values.length || seenName[nk]) continue;
    seenName[nk] = true;
    out.push({ name, values });
  }
  return out;
}

/** Số variant mà bộ option sẽ tạo ra (tích số giá trị). Không có option → 1. */
export function comboCount(rows: { name: string; values: string[] }[]): number {
  let n = 1;
  for (let i = 0; i < rows.length; i++) n *= rows[i].values.length;
  return n;
}

/**
 * Options + variants từ các dòng option gõ tay, mọi variant cùng một giá. Không có option → 1 variant mặc định.
 * Người gọi phải tự chặn khi comboCount > 100 (giới hạn variant hiện tại của FUSION) — ở đây chỉ cắt cho an toàn.
 */
export function draftFromOptions(rows: { name: string; values: string[] }[], price: unknown): { options: SyncedOption[]; variants: SyncedVariant[] } {
  const p = cleanPrice(price);
  if (!rows.length) {
    const b = blankDraft();
    b.variants[0].price = p;
    return b;
  }
  const built = draftFromTemplate({ options: rows, variants: [] });
  for (let i = 0; i < built.variants.length; i++) built.variants[i].price = p;
  return built;
}

type DupVariant = { selectedOptions?: { name?: string; value?: string }[]; sku?: string };
const sigOf = (so: { name?: string; value?: string }[] | undefined) => (so ?? []).map((s) => `${String(s?.name ?? "")}=${String(s?.value ?? "")}`).sort().join("|");

/**
 * SKU của bản COPY. SKU sinh bằng "Generate missing SKUs" mang SỐ THỨ TỰ SẢN PHẨM (TLW-0007-…): giữ nguyên cho một
 * mẫu KHÁC là hai sản phẩm trùng mã (Google coi là một, đơn khớp nhầm nhà in). Luật:
 *   - sameProduct (chép sang store khác, GIỮ NGUYÊN title) → giữ hết SKU: vẫn là sản phẩm đó.
 *   - còn lại → chỉ giữ SKU nào TRÙNG với SKU của template cho đúng tổ hợp option (mã chung của phôi);
 *     SKU riêng của listing gốc thì để trống — admin bấm Generate missing SKUs để cấp số mới.
 */
export function copySkus<T extends DupVariant>(variants: T[], tplVariants: { options?: Record<string, string>; sku?: string }[] | null | undefined, sameProduct: boolean): T[] {
  if (sameProduct) return variants;
  const tplSku: Record<string, string> = {};
  const tv = Array.isArray(tplVariants) ? tplVariants : [];
  for (let i = 0; i < tv.length; i++) {
    const o = tv[i]?.options ?? {};
    const sig = Object.keys(o).map((k) => `${k}=${o[k]}`).sort().join("|");
    const sku = String(tv[i]?.sku ?? "").trim();
    if (sku) tplSku[sig] = sku;
  }
  return variants.map((v) => {
    const cur = String(v?.sku ?? "").trim();
    const keep = !!cur && tplSku[sigOf(v?.selectedOptions)] === cur;
    const next = {} as T;
    for (const k of Object.keys(v) as (keyof T)[]) next[k] = v[k];
    (next as DupVariant).sku = keep ? cur : "";
    return next;
  });
}

/** Kết quả policy audit mang sang bản copy: cờ rủi ro (high / medium) GIỮ để cổng chặn lúc Push còn hiệu lực; "clean" thì bỏ (title mới chưa được quét). */
export function copyPolicy(p: { policyRisk?: string | null; policyHits?: unknown; policyCheckedAt?: unknown }): { policyRisk: string | null; policyHits: unknown; policyCheckedAt: Date | null } {
  const risk = String(p.policyRisk ?? "").toLowerCase();
  if (risk === "high" || risk === "medium") {
    return { policyRisk: risk, policyHits: p.policyHits ?? null, policyCheckedAt: p.policyCheckedAt ? new Date(p.policyCheckedAt as string) : null };
  }
  return { policyRisk: null, policyHits: null, policyCheckedAt: null };
}
