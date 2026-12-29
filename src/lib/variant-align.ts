// v764 · KHỚP variants VỚI options trước khi gửi productSet. Shopify đòi: mỗi variant có ĐÚNG MỘT giá trị cho MỖI
// option của sản phẩm, và giá trị đó phải nằm trong danh sách của option — sai là trả
// "Each variant must have exactly one option value for each product option" cho cả sản phẩm, không nói sai ở đâu.
// Dữ liệu bản nháp có thể lệch vì: tên option có dấu cách thừa / khác hoa thường giữa `options` và `selectedOptions`,
// variant của template khoá theo tên option cũ, variant thiếu hẳn một option… Hàm này (THUẦN, test được):
//   1. chuẩn hoá options: bỏ dấu cách thừa, bỏ option thiếu tên / không có giá trị, gộp option trùng tên, bỏ giá trị trùng;
//   2. với từng variant, tìm giá trị cho từng option: theo TÊN option (không phân biệt hoa thường) → theo vị trí trong
//      title "A / B" khi phần đó đúng là một giá trị của option → theo một selectedOption chưa dùng có giá trị thuộc option;
//   3. giá trị chưa có trong danh sách của option thì thêm vào danh sách (Shopify khỏi từ chối);
//   4. không tìm được, hoặc hai variant trùng tổ hợp → trả `problems` nói rõ variant nào, option nào. KHÔNG đoán bừa
//      (đoán sai là giá của variant này gắn nhầm sang variant khác).
export type AlignedOption = { name: string; position: number; values: { name: string }[] };
export type AlignResult = { options: AlignedOption[]; optionValues: { optionName: string; name: string }[][]; problems: string[] };

const clean = (v: unknown) => String(v ?? "").replace(/\s+/g, " ").trim();
const keyOf = (v: unknown) => clean(v).toLowerCase();

export function alignVariants(rawOptions: unknown, rawVariants: unknown): AlignResult {
  const problems: string[] = [];
  // ---- 1. options
  const opts: { name: string; values: string[] }[] = [];
  const src = (Array.isArray(rawOptions) ? rawOptions : []) as { name?: unknown; values?: unknown }[];
  for (let i = 0; i < src.length; i++) {
    const name = clean(src[i]?.name);
    const vals = (Array.isArray(src[i]?.values) ? (src[i].values as unknown[]) : []).map(clean).filter(Boolean);
    if (!name || !vals.length) continue;
    let o = opts.filter((x) => keyOf(x.name) === keyOf(name))[0];
    if (!o) { o = { name, values: [] }; opts.push(o); }
    for (let k = 0; k < vals.length; k++) if (!o.values.some((x) => keyOf(x) === keyOf(vals[k]))) o.values.push(vals[k]);
  }
  const variants = (Array.isArray(rawVariants) ? rawVariants : []) as { title?: unknown; selectedOptions?: { name?: unknown; value?: unknown }[] }[];
  const optionValues: { optionName: string; name: string }[][] = [];

  // ---- 1b. v765 · option mà MỌI variant đều mang nhưng danh sách options lại thiếu → bổ sung vào danh sách
  // (variant là thứ thật sự được bán; danh sách options chỉ là phần gộp lại). Tối đa 3 option như Shopify.
  if (variants.length) {
    const names: string[] = [];
    const first = (Array.isArray(variants[0]?.selectedOptions) ? variants[0].selectedOptions : []) as { name?: unknown; value?: unknown }[];
    for (let i = 0; i < first.length; i++) { const nm = clean(first[i]?.name); if (nm && clean(first[i]?.value) && !opts.some((x) => keyOf(x.name) === keyOf(nm)) && !names.some((x) => keyOf(x) === keyOf(nm))) names.push(nm); }
    for (let k = 0; k < names.length && opts.length < 3; k++) {
      const vals: string[] = [];
      let all = true;
      for (let i = 0; i < variants.length; i++) {
        const so = (Array.isArray(variants[i]?.selectedOptions) ? variants[i].selectedOptions : []) as { name?: unknown; value?: unknown }[];
        const hit = so.filter((x) => keyOf(x?.name) === keyOf(names[k]) && clean(x?.value))[0];
        if (!hit) { all = false; break; }
        const val = clean(hit.value);
        if (!vals.some((x) => keyOf(x) === keyOf(val))) vals.push(val);
      }
      if (all && vals.length) opts.push({ name: names[k], values: vals });
    }
  }

  if (!opts.length) {
    if (variants.length > 1) problems.push(`the listing has ${variants.length} variants but no options`);
    for (let i = 0; i < variants.length; i++) optionValues.push([]);
    return { options: [], optionValues, problems };
  }

  // ---- 2. từng variant
  const seen: Record<string, number> = {};
  for (let i = 0; i < variants.length; i++) {
    const v = variants[i] ?? {};
    const so = (Array.isArray(v.selectedOptions) ? v.selectedOptions : []).map((s) => ({ name: keyOf(s?.name), value: clean(s?.value), used: false }));
    const title = clean(v.title);
    const parts = title.split(" / ").map(clean);
    const label = title && keyOf(title) !== "default title" ? `"${title.slice(0, 60)}"` : `#${i + 1}`;
    const row: { optionName: string; name: string }[] = [];
    for (let j = 0; j < opts.length; j++) {
      const o = opts[j];
      let val = "";
      const byName = so.filter((s) => !s.used && s.name === keyOf(o.name) && s.value)[0];
      if (byName) { byName.used = true; val = byName.value; }
      if (!val && parts.length === opts.length && parts[j] && o.values.some((x) => keyOf(x) === keyOf(parts[j]))) val = parts[j];
      if (!val) {
        const byValue = so.filter((s) => !s.used && s.value && !opts.some((x) => keyOf(x.name) === s.name) && o.values.some((x) => keyOf(x) === keyOf(s.value)))[0];
        if (byValue) { byValue.used = true; val = byValue.value; }
      }
      if (!val) { problems.push(`variant ${label} has no value for option "${o.name}"`); continue; }
      const canon = o.values.filter((x) => keyOf(x) === keyOf(val))[0];
      if (canon) val = canon; else o.values.push(val);          // 3. giá trị mới → thêm vào danh sách của option
      row.push({ optionName: o.name, name: val });
    }
    if (row.length === opts.length) {
      const sig = row.map((r) => keyOf(r.optionName) + "=" + keyOf(r.name)).join("|");
      if (seen[sig] !== undefined) problems.push(`variants #${seen[sig] + 1} and #${i + 1} have the same options (${row.map((r) => r.name).join(" / ")})`);
      else seen[sig] = i;
    }
    optionValues.push(row);
  }
  return { options: opts.map((o, i) => ({ name: o.name, position: i + 1, values: o.values.map((n) => ({ name: n })) })), optionValues, problems };
}

/** Câu báo lỗi cho người dùng khi options và variants của bản nháp không khớp (tối đa 2 chỗ sai đầu tiên). */
export function alignError(problems: string[]): string {
  const more = problems.length > 2 ? ` (+${problems.length - 2} more)` : "";
  return `Options and variants of this listing do not match: ${problems.slice(0, 2).join("; ")}${more}. Open the listing, retype the values of that option under Options so the variants are rebuilt, check the prices, then Save.`;
}

// ---------------------------------------------------------------------------
// v765 · SỬA bản nháp có variant THIẾU giá trị của một option (lỗi thật gặp trên Lynapparel: Options = Size + Material,
// 4 variant chỉ mang Material). Nguồn gốc: template lưu tên option đã cắt khoảng trắng nhưng khoá trong từng variant
// thì giữ nguyên chữ người gõ ("Size " ≠ "Size") → lúc tạo nháp giá trị Size bị rơi mất. Thứ tự sửa, dừng ở bước đầu
// tiên lấp đủ:
//   single   · option chỉ có MỘT giá trị → variant nào thiếu thì lấy giá trị đó (không có lựa chọn nào khác);
//   template · bản nháp sinh từ template, số variant bằng nhau và mọi giá trị đang có trùng với variant CÙNG VỊ TRÍ
//              của template → lấy giá trị thiếu từ chính variant đó của template (so khoá không phân biệt hoa thường / dấu cách);
//   order    · số variant đúng bằng tích số giá trị các option và mọi giá trị đang có trùng với tổ hợp CÙNG VỊ TRÍ
//              (option đầu chạy ngoài cùng — đúng thứ tự mọi bộ sinh variant của FUSION) → lấp theo vị trí.
// Không bước nào khớp trọn vẹn → trả nguyên `problems`, KHÔNG sửa nửa vời. `fills` ghi option nào đã lấp bằng cách nào
// để người gọi báo lại (order = suy theo vị trí → nhắc kiểm tra giá).
export type RepairFill = { option: string; by: "single" | "template" | "order" };
export type RepairResult = AlignResult & { fills: RepairFill[] };

export function repairVariants(rawOptions: unknown, rawVariants: unknown, tplVariants?: unknown): RepairResult {
  const first = alignVariants(rawOptions, rawVariants);
  const none: RepairFill[] = [];
  if (!first.problems.length) return { options: first.options, optionValues: first.optionValues, problems: [], fills: none };
  const opts = first.options;
  const n = first.optionValues.length;
  if (!opts.length || !n) return { options: first.options, optionValues: first.optionValues, problems: first.problems, fills: none };

  let rows: string[][] = [];
  for (let i = 0; i < n; i++) {
    const row: string[] = [];
    for (let j = 0; j < opts.length; j++) {
      const hit = (first.optionValues[i] ?? []).filter((x) => keyOf(x.optionName) === keyOf(opts[j].name))[0];
      row.push(hit ? hit.name : "");
    }
    rows.push(row);
  }
  const hasGap = (rs: string[][]) => rs.some((r) => r.some((x) => !x));
  if (!hasGap(rows)) return { options: first.options, optionValues: first.optionValues, problems: first.problems, fills: none };

  const fills: RepairFill[] = [];
  const note = (option: string, by: RepairFill["by"]) => { if (!fills.some((f) => f.option === option)) fills.push({ option, by }); };

  // single
  for (let j = 0; j < opts.length; j++) {
    if (opts[j].values.length !== 1) continue;
    for (let i = 0; i < n; i++) if (!rows[i][j]) { rows[i][j] = opts[j].values[0].name; note(opts[j].name, "single"); }
  }

  // template (cùng vị trí)
  const tv = (Array.isArray(tplVariants) ? tplVariants : []) as { options?: Record<string, unknown> }[];
  if (hasGap(rows) && tv.length === n) {
    const recs: Record<string, string>[] = [];
    for (let i = 0; i < n; i++) {
      const o = (tv[i] && tv[i].options && typeof tv[i].options === "object" ? tv[i].options : {}) as Record<string, unknown>;
      const rec: Record<string, string> = {};
      const ks = Object.keys(o);
      for (let k = 0; k < ks.length; k++) rec[keyOf(ks[k])] = clean(o[ks[k]]);
      recs.push(rec);
    }
    let agree = true;
    for (let i = 0; i < n && agree; i++) for (let j = 0; j < opts.length; j++) {
      const t = recs[i][keyOf(opts[j].name)];
      if (rows[i][j] && t !== undefined && keyOf(t) !== keyOf(rows[i][j])) { agree = false; break; }
    }
    if (agree) {
      const cand = rows.map((r) => r.slice());
      const used: string[] = [];
      let ok = true;
      for (let j = 0; j < opts.length && ok; j++) for (let i = 0; i < n; i++) {
        if (cand[i][j]) continue;
        const t = recs[i][keyOf(opts[j].name)];
        if (!t) { ok = false; break; }
        cand[i][j] = t;
        if (used.indexOf(opts[j].name) < 0) used.push(opts[j].name);
      }
      if (ok) { rows = cand; for (let k = 0; k < used.length; k++) note(used[k], "template"); }
    }
  }

  // order (tích Descartes, option đầu ngoài cùng)
  if (hasGap(rows)) {
    let total = 1;
    for (let j = 0; j < opts.length; j++) total *= opts[j].values.length;
    if (total === n && total <= 2000) {
      let cart: string[][] = [[]];
      for (let j = 0; j < opts.length; j++) {
        const next: string[][] = [];
        for (let c = 0; c < cart.length; c++) for (let v = 0; v < opts[j].values.length; v++) next.push(cart[c].concat([opts[j].values[v].name]));
        cart = next;
      }
      let agree = true;
      for (let i = 0; i < n && agree; i++) for (let j = 0; j < opts.length; j++) if (rows[i][j] && keyOf(rows[i][j]) !== keyOf(cart[i][j])) { agree = false; break; }
      if (agree) for (let i = 0; i < n; i++) for (let j = 0; j < opts.length; j++) if (!rows[i][j]) { rows[i][j] = cart[i][j]; note(opts[j].name, "order"); }
    }
  }

  if (hasGap(rows)) return { options: first.options, optionValues: first.optionValues, problems: first.problems, fills: none };

  // Dựng lại kết quả + kiểm tra trùng tổ hợp; giá trị mới (từ template) chưa có trong danh sách option thì thêm vào.
  const outOpts = opts.map((o) => ({ name: o.name, position: o.position, values: o.values.map((x) => ({ name: x.name })) }));
  const optionValues: { optionName: string; name: string }[][] = [];
  const problems: string[] = [];
  const seen: Record<string, number> = {};
  for (let i = 0; i < n; i++) {
    const row: { optionName: string; name: string }[] = [];
    for (let j = 0; j < outOpts.length; j++) {
      const canon = outOpts[j].values.filter((x) => keyOf(x.name) === keyOf(rows[i][j]))[0];
      if (!canon) outOpts[j].values.push({ name: rows[i][j] });
      row.push({ optionName: outOpts[j].name, name: canon ? canon.name : rows[i][j] });
    }
    const sig = row.map((r) => keyOf(r.optionName) + "=" + keyOf(r.name)).join("|");
    if (seen[sig] !== undefined) problems.push(`variants #${seen[sig] + 1} and #${i + 1} have the same options (${row.map((r) => r.name).join(" / ")})`);
    else seen[sig] = i;
    optionValues.push(row);
  }
  if (problems.length) return { options: first.options, optionValues: first.optionValues, problems: first.problems, fills: none };
  return { options: outOpts, optionValues, problems: [], fills };
}

/** Câu nhắc sau khi tự sửa — chỉ nhắc khi có option lấp THEO VỊ TRÍ (suy ra, nên cần người xem lại giá). */
export function repairNote(fills: RepairFill[]): string {
  const byOrder = fills.filter((f) => f.by === "order").map((f) => f.option);
  if (!byOrder.length) return "";
  return `variants were missing ${byOrder.join(", ")} and were matched to it by their order — check each variant price`;
}
