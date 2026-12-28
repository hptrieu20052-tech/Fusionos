// v756 · Bản nháp Shopify tạo TỪ ĐẦU (nút "New product" trên Manage Products · Shopify) — hàm THUẦN,
// không đụng DB / Shopify (test được). Trước đây listing chỉ sinh ra bằng 3 đường: Sync từ Shopify,
// Etsy → Push to Shopify, Woo → Copy to Shopify.
import type { Template } from "@/lib/shopify-template";
import type { SyncedOption, SyncedVariant } from "@/lib/shopify-products";

const key = (o: Record<string, string>) => Object.keys(o).sort().map((k) => `${k}=${o[k]}`).join("|");

/**
 * Options + variants của bản nháp theo TEMPLATE — cùng luật với Etsy → Shopify / Woo → Shopify:
 * tổ hợp theo tpl.variants, template chưa liệt kê thì nhân các option; giá + SKU theo từng tổ hợp.
 * Tối đa 100 variants (giới hạn hiện tại của template trong FUSION).
 */
export function draftFromTemplate(tpl: Pick<Template, "options" | "variants">): { options: SyncedOption[]; variants: SyncedVariant[] } {
  const tOpts = (Array.isArray(tpl.options) ? tpl.options : []).filter((o) => o && o.name && Array.isArray(o.values) && o.values.length);
  const tVars = Array.isArray(tpl.variants) ? tpl.variants : [];
  const options: SyncedOption[] = tOpts.map((o, i) => ({ name: o.name, position: i + 1, values: o.values.slice() }));
  let combos: Record<string, string>[] = [{}];
  if (tVars.length) combos = tVars.map((v) => v.options ?? {});
  else if (tOpts.length) {
    for (let i = 0; i < tOpts.length; i++) {
      const next: Record<string, string>[] = [];
      for (let c = 0; c < combos.length; c++) {
        for (let v = 0; v < tOpts[i].values.length; v++) {
          const row: Record<string, string> = {};
          for (const k of Object.keys(combos[c])) row[k] = combos[c][k];
          row[tOpts[i].name] = tOpts[i].values[v];
          next.push(row);
        }
      }
      combos = next;
    }
  }
  const byKey: Record<string, { price?: string; sku?: string }> = {};
  for (let i = 0; i < tVars.length; i++) byKey[key(tVars[i].options ?? {})] = tVars[i];
  const variants: SyncedVariant[] = combos.slice(0, 100).map((opts) => {
    const hit = byKey[key(opts)];
    const sel = tOpts.map((o) => ({ name: o.name, value: opts[o.name] ?? "" })).filter((x) => x.value);
    return {
      id: "", title: sel.map((s) => s.value).join(" / ") || "Default Title", selectedOptions: sel,
      price: hit?.price && /^\d/.test(String(hit.price)) ? String(hit.price) : "0.00",
      compareAtPrice: null, sku: String(hit?.sku ?? ""), barcode: "", inventoryItemId: null, inventoryQty: null,
    };
  });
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
