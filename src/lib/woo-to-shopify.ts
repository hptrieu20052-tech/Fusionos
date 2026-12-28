// v752 · Chuyển một sản phẩm WooCommerce (JSON của Woo REST) thành dữ liệu bản nháp Shopify.
// Hàm thuần, không đụng DB / mạng — dùng trong api/woo-products/push-shopify.
import type { PQ } from "@/lib/personalization";
import type { SyncedOption, SyncedVariant } from "@/lib/shopify-products";

export const strv = (v: unknown) => (v == null ? "" : String(v)).trim();
export const deent = (s: string) => s
  .replace(/&amp;/g, "&").replace(/&#0?38;/g, "&")
  .replace(/&lt;/g, "<").replace(/&gt;/g, ">")
  .replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&#8217;/g, "\u2019").replace(/&nbsp;/g, " ");

// Meta _custom_options của Woo Custom Pro → PQ (cùng định dạng woo-products/route.ts đọc):
//   name=<label>,type=field|select|file,required=0|1[,max=<n>][,options=a;b;c] — nhiều field nối "|"
export function wooCustomToPQ(raw: string): PQ[] {
  const out: PQ[] = [];
  for (const part of String(raw ?? "").split("|")) {
    const attrs = new Map<string, string>();
    for (const kv of part.split(",")) {
      const i = kv.indexOf("=");
      if (i > 0) attrs.set(kv.slice(0, i).trim().toLowerCase(), kv.slice(i + 1).trim());
    }
    const label = deent(String(attrs.get("name") ?? "")).trim();
    if (!label) continue;
    const t = String(attrs.get("type") ?? "field").toLowerCase();
    const options = String(attrs.get("options") ?? "").split(";").map((s) => deent(s).trim()).filter(Boolean);
    out.push({
      type: t === "select" ? "dropdown" : t === "file" ? "upload" : "text",
      label, instructions: "", required: String(attrs.get("required") ?? "1") === "1",
      maxChars: Math.min(Math.max(Math.round(Number(attrs.get("max")) || 100), 1), 1024),
      options, maxFiles: 1,
    });
  }
  return out.slice(0, 10);
}

// Không template: 1 variant theo giá của sản phẩm Woo (giá sale nếu có, giá gốc thành giá gạch).
export function fromWoo(p: Record<string, unknown>): { options: SyncedOption[]; variants: SyncedVariant[] } {
  const num = (s: string) => (/^\d+(\.\d+)?$/.test(s) ? Number(s) : NaN);
  const regular = strv(p.regular_price), sale = strv(p.sale_price), cur = strv(p.price);
  const price = !isNaN(num(sale)) && num(sale) > 0 ? sale : !isNaN(num(cur)) ? cur : !isNaN(num(regular)) ? regular : "0.00";
  const compareAt = !isNaN(num(regular)) && !isNaN(num(price)) && num(regular) > num(price) ? regular : null;
  return {
    options: [],
    variants: [{
      id: "", title: "Default Title", selectedOptions: [],
      price, compareAtPrice: compareAt, sku: strv(p.sku), barcode: "", inventoryItemId: null, inventoryQty: null,
    }],
  };
}

// Tags của bản nháp = tags Woo + tên category (bỏ Uncategorized), không trùng, tối đa 250.
export function draftTags(p: Record<string, unknown>): string {
  const tags = ((Array.isArray(p.tags) ? p.tags : []) as Record<string, unknown>[]).map((t) => deent(strv(t.name)));
  const cats = ((Array.isArray(p.categories) ? p.categories : []) as Record<string, unknown>[])
    .filter((c) => strv(c.slug ?? c.name).toLowerCase() !== "uncategorized")
    .map((c) => deent(strv(c.name)));
  const out: string[] = [];
  const seen: Record<string, true> = {};
  for (const raw of tags.concat(cats)) {
    const t = raw.replace(/,/g, " ").replace(/\s+/g, " ").trim();
    const k = t.toLowerCase();
    if (!t || seen[k]) continue;
    seen[k] = true;
    out.push(t);
  }
  return out.slice(0, 250).join(", ");
}
