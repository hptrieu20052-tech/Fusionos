// v765 · DỰNG LẠI variants khi người dùng sửa Options trong màn Edit listing — hàm THUẦN (test được), dùng ở client.
//
// Trước đây (v264b) mỗi phím gõ trong ô giá trị là dựng lại toàn bộ tổ hợp và chỉ giữ variant nào TRÙNG KHÍT chữ ký
// "tên option=giá trị". Hậu quả thật trên Lynapparel: xoá một ký tự rồi gõ lại (hoặc sửa tên option) là variant cũ bị
// thay bằng variant mới — mất ID Shopify (Push báo "The variant … already exists"), mất SKU, và GIÁ bị đưa về giá của
// variant đầu tiên. Luật mới:
//   A. Chỉ đổi CHỮ (số option và số giá trị của từng option giữ nguyên) → variant đi theo VỊ TRÍ giá trị: sửa tên option,
//      sửa chính tả một giá trị, gõ dở… đều giữ nguyên id / giá / compare-at / SKU, chỉ đổi nhãn.
//   B. Đổi cấu trúc (thêm / bớt giá trị hoặc option) → tổ hợp nào trùng chữ ký (không phân biệt hoa thường, dấu cách)
//      thì giữ; tổ hợp mới lấy GIÁ của variant gần nhất (trùng nhiều cặp option=giá trị nhất) thay vì giá variant đầu.
//      Thêm một option chỉ có MỘT giá trị → mỗi variant cũ thành đúng một tổ hợp mới: giữ luôn SKU.
//   C. Tổ hợp chưa có ID mà TRÙNG chữ ký với một variant của bản gốc (lúc mở màn Edit) → trả lại nguyên variant gốc
//      (id, giá, SKU). Xoá nhầm một giá trị rồi gõ lại là mọi thứ về như cũ.
export type RbSel = { name: string; value: string };
export type RbOption = { name: string; values: string[] };
export type RbVariant = { id?: string; title?: string; selectedOptions?: RbSel[]; price?: string; compareAtPrice?: string | null; sku?: string };

const clean = (v: unknown) => String(v ?? "").replace(/\s+/g, " ").trim();
const nk = (v: unknown) => clean(v).toLowerCase();

/** Các dòng option đã đủ tên + giá trị: cắt khoảng trắng, bỏ giá trị trùng (không phân biệt hoa thường), tên option trùng giữ dòng đầu, tối đa 3. */
export function completeOptions(raw: unknown): RbOption[] {
  const out: RbOption[] = [];
  const rows = (Array.isArray(raw) ? raw : []) as { name?: unknown; values?: unknown }[];
  for (let i = 0; i < rows.length && out.length < 3; i++) {
    const name = clean(rows[i]?.name);
    const src = (Array.isArray(rows[i]?.values) ? (rows[i].values as unknown[]) : []);
    const values: string[] = [];
    for (let k = 0; k < src.length; k++) { const v = clean(src[k]); if (v && !values.some((x) => nk(x) === nk(v))) values.push(v); }
    if (!name || !values.length || out.some((o) => nk(o.name) === nk(name))) continue;
    out.push({ name, values });
  }
  return out;
}

const pairsOf = (so: RbSel[] | undefined) => (Array.isArray(so) ? so : []).map((x) => nk(x?.name) + "=" + nk(x?.value)).filter((x) => x !== "=");
const sigOf = (so: RbSel[] | undefined) => pairsOf(so).slice().sort().join("|");
const isGid = (v: RbVariant | undefined) => /^gid:\/\//.test(String(v?.id ?? ""));

/** Options và variants có khớp nhau không (mỗi variant đúng một giá trị hợp lệ cho mỗi option, không trùng tổ hợp). */
export function variantsMatchOptions(rawOptions: unknown, variants: RbVariant[]): boolean {
  const opts = completeOptions(rawOptions);
  const vs = Array.isArray(variants) ? variants : [];
  if (!opts.length) return vs.length <= 1;
  const seen: Record<string, boolean> = {};
  for (let i = 0; i < vs.length; i++) {
    const so = Array.isArray(vs[i]?.selectedOptions) ? (vs[i].selectedOptions as RbSel[]) : [];
    if (so.length !== opts.length) return false;
    for (let j = 0; j < opts.length; j++) {
      const hit = so.filter((x) => nk(x?.name) === nk(opts[j].name))[0];
      if (!hit || !opts[j].values.some((x) => nk(x) === nk(hit.value))) return false;
    }
    const sig = sigOf(so);
    if (seen[sig]) return false;
    seen[sig] = true;
  }
  return true;
}

export function rebuildVariants<V extends RbVariant>(args: {
  prevOptions: unknown; prevVariants: V[]; nextOptions: unknown; origVariants?: V[]; blank: (so: RbSel[]) => V;
}): { variants: V[]; fresh: boolean[] } {
  const prevOpts = completeOptions(args.prevOptions);
  const nextOpts = completeOptions(args.nextOptions);
  const prev = Array.isArray(args.prevVariants) ? args.prevVariants : [];
  const orig = Array.isArray(args.origVariants) ? args.origVariants : [];

  let combos: RbSel[][] = [[]];
  for (let j = 0; j < nextOpts.length; j++) {
    const next: RbSel[][] = [];
    for (let c = 0; c < combos.length; c++) for (let v = 0; v < nextOpts[j].values.length; v++) next.push(combos[c].concat([{ name: nextOpts[j].name, value: nextOpts[j].values[v] }]));
    combos = next;
  }
  combos = combos.slice(0, 100);
  const titleOf = (so: RbSel[]) => so.map((x) => x.value).join(" / ");
  const carry = (from: V, so: RbSel[]): V => {
    const out = {} as V;
    for (const k of Object.keys(from) as (keyof V)[]) out[k] = from[k];
    out.selectedOptions = so; out.title = titleOf(so);
    return out;
  };

  // ---- A. chỉ đổi chữ → theo vị trí giá trị
  const sameShape = prevOpts.length === nextOpts.length && prevOpts.length > 0 && prevOpts.every((o, j) => o.values.length === nextOpts[j].values.length);
  let byTuple: Record<string, V> | null = null;
  if (sameShape) {
    byTuple = {};
    for (let i = 0; i < prev.length && byTuple; i++) {
      const so = Array.isArray(prev[i]?.selectedOptions) ? (prev[i].selectedOptions as RbSel[]) : [];
      const idx: number[] = [];
      for (let j = 0; j < prevOpts.length; j++) {
        const hit = so.filter((x) => nk(x?.name) === nk(prevOpts[j].name))[0];
        let at = -1;
        if (hit) for (let v = 0; v < prevOpts[j].values.length; v++) if (nk(prevOpts[j].values[v]) === nk(hit.value)) { at = v; break; }
        idx.push(at);
      }
      const key = idx.join(",");
      if (so.length !== prevOpts.length || idx.some((x) => x < 0) || byTuple[key]) byTuple = null;   // variants cũ không khớp options cũ → không tin vị trí
      else byTuple[key] = prev[i];
    }
  }

  const prevBySig: Record<string, V> = {};
  for (let i = 0; i < prev.length; i++) { const s = sigOf(prev[i]?.selectedOptions); if (!(s in prevBySig)) prevBySig[s] = prev[i]; }
  const origBySig: Record<string, V> = {};
  for (let i = 0; i < orig.length; i++) { const s = sigOf(orig[i]?.selectedOptions); if (!(s in origBySig)) origBySig[s] = orig[i]; }

  const out: V[] = [];
  const fresh: boolean[] = [];
  const pend: { at: number; from: V; full: boolean }[] = [];      // tổ hợp mới lấy giá từ variant gần nhất
  for (let c = 0; c < combos.length; c++) {
    const so = combos[c];
    let hit: V | undefined;
    if (byTuple) {
      const idx: number[] = [];
      for (let j = 0; j < nextOpts.length; j++) { let at = -1; for (let v = 0; v < nextOpts[j].values.length; v++) if (nextOpts[j].values[v] === so[j].value) { at = v; break; } idx.push(at); }
      hit = byTuple[idx.join(",")];
    }
    if (!hit) hit = prevBySig[sigOf(so)];
    if (hit) { out.push(carry(hit, so)); fresh.push(false); continue; }
    // gần nhất: trùng nhiều cặp option=giá trị nhất (ít nhất 1)
    const want = pairsOf(so);
    let best: V | undefined; let bestN = 0; let bestFull = false;
    const pool = prev.concat(orig);
    for (let i = 0; i < pool.length; i++) {
      const have = pairsOf(pool[i]?.selectedOptions);
      let n = 0;
      for (let k = 0; k < have.length; k++) if (want.indexOf(have[k]) >= 0) n++;
      if (n > bestN) { best = pool[i]; bestN = n; bestFull = have.length > 0 && n === have.length; }
    }
    const nv = args.blank(so);
    nv.selectedOptions = so; nv.title = titleOf(so);
    if (best) { nv.price = best.price; nv.compareAtPrice = best.compareAtPrice ?? null; pend.push({ at: c, from: best, full: bestFull }); }
    out.push(nv); fresh.push(true);
  }
  // Thêm option một giá trị: variant cũ ↔ đúng một tổ hợp mới → giữ SKU (không sinh SKU mới làm lệch mapping nhà in).
  for (let p = 0; p < pend.length; p++) {
    if (!pend[p].full) continue;
    let n = 0;
    for (let q = 0; q < pend.length; q++) if (pend[q].from === pend[p].from) n++;
    if (n === 1 && clean(pend[p].from.sku)) { out[pend[p].at].sku = pend[p].from.sku; fresh[pend[p].at] = false; }
  }
  // ---- C. trả lại variant gốc cho tổ hợp chưa có ID Shopify mà trùng chữ ký với bản gốc
  const usedIds: Record<string, boolean> = {};
  for (let i = 0; i < out.length; i++) if (isGid(out[i])) usedIds[String(out[i].id)] = true;
  for (let i = 0; i < out.length; i++) {
    if (isGid(out[i])) continue;
    const o = origBySig[sigOf(out[i].selectedOptions)];
    if (!o) continue;
    if (isGid(o) && usedIds[String(o.id)]) continue;
    if (!isGid(o) && !fresh[i]) continue;                 // bản gốc cũng chưa lên Shopify: chỉ trả lại khi tổ hợp này vừa bị tạo mới
    out[i] = carry(o, combos[i]);
    fresh[i] = false;
    if (isGid(o)) usedIds[String(o.id)] = true;
  }
  return { variants: out, fresh };
}
