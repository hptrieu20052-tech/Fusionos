// v755 · Chép template Shopify sang store khác — các hàm THUẦN (không đụng DB / Shopify, test được).
//
// Template gắn với 1 store vì hai thứ là ID RIÊNG của store đó: collection (gid://shopify/Collection/…)
// và kênh bán (gid://shopify/Publication/…). Chép nguyên ID sang store khác là ID chết ⇒ listing đẩy lên
// không vào collection nào và KHÔNG lên Online Store. Vì vậy khi chép phải khớp lại theo TÊN.

export type NamedRef = { id: string; name: string };

const norm = (s: string) => String(s ?? "").trim().toLowerCase().replace(/\s+/g, " ");

/**
 * Khớp các id của store NGUỒN sang id của store ĐÍCH theo tên ("Online Store" → "Online Store",
 * collection "Books" → "Books"). Không phân biệt hoa thường / khoảng trắng thừa.
 *  - ids     : id bên store đích (không trùng)
 *  - missed  : tên có ở store nguồn nhưng store đích không có
 *  - unknown : số id nguồn không còn tra được tên (đã bị xoá bên store nguồn, hoặc không đọc được danh sách)
 */
export function mapIdsByName(sourceIds: string[], sourceList: NamedRef[], targetList: NamedRef[]): { ids: string[]; missed: string[]; unknown: number } {
  const srcName: Record<string, string> = {};
  for (let i = 0; i < sourceList.length; i++) srcName[sourceList[i].id] = sourceList[i].name;
  const tgtByName: Record<string, string> = {};
  for (let i = 0; i < targetList.length; i++) {
    const k = norm(targetList[i].name);
    if (k && !tgtByName[k]) tgtByName[k] = targetList[i].id;
  }
  const ids: string[] = [];
  const missed: string[] = [];
  let unknown = 0;
  for (let i = 0; i < sourceIds.length; i++) {
    const name = srcName[sourceIds[i]];
    if (name === undefined) { unknown++; continue; }
    const hit = tgtByName[norm(name)];
    if (hit) { if (ids.indexOf(hit) < 0) ids.push(hit); }
    else if (missed.indexOf(name) < 0) missed.push(name);
  }
  return { ids, missed, unknown };
}

/**
 * Đổi tên store NGUỒN thành tên store ĐÍCH trong một đoạn nội dung của template.
 * Chỉ thay khi tên đứng thành một từ riêng (không thay giữa một từ khác) và giữ kiểu chữ:
 * "talewix.com" → "trendbn.com", "TALEWIX" → "TRENDBN", "Talewix" → "Trendbn".
 * Tên nguồn ngắn hơn 3 ký tự thì bỏ qua (dễ thay nhầm).
 */
export function swapStoreName(text: string | null | undefined, from: string, to: string): { text: string | null; n: number } {
  if (text === null || text === undefined) return { text: null, n: 0 };
  const f = String(from ?? "").trim();
  const t = String(to ?? "").trim();
  if (f.length < 3 || !t || f.toLowerCase() === t.toLowerCase()) return { text, n: 0 };
  const esc = f.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
  const re = new RegExp("(^|[^A-Za-z0-9])(" + esc + ")(?![A-Za-z0-9])", "gi");
  let n = 0;
  const out = text.replace(re, (_m: string, pre: string, hit: string) => {
    n++;
    const rep = hit === hit.toLowerCase() ? t.toLowerCase() : hit === hit.toUpperCase() ? t.toUpperCase() : t;
    return pre + rep;
  });
  return { text: out, n };
}

/** Tên template không trùng trong store đích: "Book" → "Book (2)" → "Book (3)"… */
export function uniqueTemplateName(name: string, taken: string[]): string {
  const has: Record<string, boolean> = {};
  for (let i = 0; i < taken.length; i++) has[norm(taken[i])] = true;
  const base = String(name ?? "").trim().slice(0, 110) || "Untitled template";
  if (!has[norm(base)]) return base;
  for (let i = 2; i < 200; i++) {
    const c = base + " (" + i + ")";
    if (!has[norm(c)]) return c;
  }
  return base + " (copy)";
}
