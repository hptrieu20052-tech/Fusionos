/**
 * v696 · DAILY SELLER BRIEF — bản tin trending + sự kiện mỗi ngày cho seller (chỉ hiện trong FUSION).
 *
 * Kiến trúc: 1 call AI/ngày (model có web search — mặc định perplexity/sonar qua OpenRouter),
 * kết quả lưu R2 `briefs/YYYY-MM-DD.json` → mọi seller đọc chung, KHÔNG call AI mỗi lần xem.
 * Không thêm bảng DB — R2 có sẵn, lịch sử giữ tự nhiên theo file.
 *
 * YÊU CẦU CHỐT VỚI ANH TRIỀU: trend phải LIÊN QUAN POD và mỗi trend/sự kiện phải kèm Ý TƯỞNG
 * THIẾT KẾ cụ thể bán được bằng đúng danh mục sản phẩm của hệ thống (CATALOG bên dưới) —
 * không phải tin tức chung chung. Tuyệt đối không gợi ý nhân vật/brand có bản quyền.
 */
import { readFile, writeFile } from "@/lib/storage";
import { orChatJSON } from "@/lib/ai/openrouter";
import { upcomingGiftEvents, type GiftEvent } from "@/lib/gift-events";

export type BriefTrend = { title: string; what: string; source?: string; volume?: string; img?: string | null; products: string[]; ideas: string[]; keywords: string[] };
export type DailyBrief = {
  date: string;           // YYYY-MM-DD (UTC)
  generatedAt: string;
  model: string;
  trends: BriefTrend[];
  eventIdeas: { event: string; ideas: string[] }[];
};

// Danh mục sản phẩm THẬT của hệ thống — AI phải bám vào đây khi ra ý tưởng.
const CATALOG =
  "personalized children's storybooks (hardcover, child's name in the story), wooden name puzzles & photo-frame name puzzles, " +
  "DTF-printed tees / hoodies / sweatshirts, embroidered shirts & embroidered pillows, photo calendars, board books for toddlers";

const keyFor = (date: string) => `briefs/${date}.json`;
const todayUTC = () => new Date().toISOString().slice(0, 10);

const BRIEF_MODEL = () => (process.env.OPENROUTER_BRIEF_MODEL ?? "perplexity/sonar").trim();

export async function readDailyBrief(): Promise<DailyBrief | null> {
  // Hôm nay chưa có (cron chưa chạy / vừa deploy) → lùi tối đa 3 ngày, còn hơn trang trắng.
  for (let back = 0; back < 4; back++) {
    const date = new Date(Date.now() - back * 86400000).toISOString().slice(0, 10);
    try {
      const buf = await readFile(keyFor(date));
      const j = JSON.parse(buf.toString("utf8")) as DailyBrief;
      if (Array.isArray(j?.trends)) return j;
    } catch { /* chưa có file ngày đó → thử ngày trước */ }
  }
  return null;
}

// v704 · Kéo "Trending now" THẬT từ Google Trends (đúng app Thịnh hành user xem) qua feed RSS
// chính chủ geo=US — không cần key. AI chỉ còn việc LỌC (bỏ thể thao/chính trị/tin buồn) + sinh
// ý tưởng POD cho từ khoá khai thác được, kèm volume thật. Feed lỗi/đổi → bỏ qua, brief vẫn chạy như cũ.
// v705 · export: user chốt "cứ kéo về, seller tự chọn lọc" — /api/dashboard/trending trả NGUYÊN danh sách
// live cho client, không qua AI lọc. (AI brief vẫn dùng chung hàm này làm input gợi ý.)
// v706 · thêm img + source: hiển thị như app Thịnh hành (tiêu đề tin đầy đủ + thumbnail + nguồn)
export type GTrendItem = { q: string; traffic: string; news: string[]; img?: string | null; source?: string };

// v705b · Bộ lọc KHUNG GIỜ như app Thịnh hành (4h/24h/48h/tuần): dùng endpoint batchexecute của chính
// trang trends.google.com (không chính thức, không key). Parse PHÒNG HỜ tối đa — Google đổi format thì
// trả [] và caller rơi về feed RSS 24h (ổn định). Volume là số thô → format 500K+/2M+ như app.
const fmtVol = (v: number) => !Number.isFinite(v) || v <= 0 ? "" : v >= 1e6 ? `${Math.round(v / 1e6)}M+` : v >= 1e3 ? `${Math.round(v / 1e3)}K+` : `${v}+`;
// v718 · DEBUG: trả payload THÔ của batchexecute để giải mã đúng field volume/thứ tự như app
// (admin mở ?raw=1 rồi gửi kết quả — xong việc có thể giữ lại, vô hại vì chỉ admin gọi được).
export async function fetchTrendingNowRaw(hours: number): Promise<string> {
  try {
    const h = [4, 24, 48, 168].indexOf(hours) >= 0 ? hours : 24;
    const inner = JSON.stringify([null, null, "US", 0, "en-US", h, 1]);
    const body = new URLSearchParams({ "f.req": JSON.stringify([[["i0OFE", inner, null, "generic"]]]) }).toString();
    const res = await fetch("https://trends.google.com/_/TrendsUi/data/batchexecute?rpcids=i0OFE&hl=en-US", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8", "User-Agent": "Mozilla/5.0 (compatible; FusionOS/1.0)" },
      body, signal: AbortSignal.timeout(8000),
    });
    const text = await res.text();
    const line = text.split("\n").find((l) => l.startsWith('[["wrb.fr"'));
    return (line ?? text).slice(0, 120000);
  } catch (e) { return "ERR: " + String((e as Error)?.message ?? e); }
}

// v723 · NGUỒN CHUẨN khớp app Thịnh hành 100%: trang /trending NHÚNG SẴN dữ liệu trong HTML
// (AF_initDataCallback ds:0) — giải mã bằng trình duyệt tích hợp 04/12: data[1] = ~470 trend của
// khung giờ, ĐÚNG THỨ TỰ app, item[0]=query, item[6]=TỔNG lượt tìm (200000 → "200K+").
// batchexecute i0OFE đã bị Google khai tử (trả lỗi [7]) — không dùng nữa.
// v724 · TIN theo TỪNG từ khoá qua Google News RSS (chính chủ, không key) — nguồn nhúng của trang
// Trends không mang tin/ảnh, RSS trending chỉ phủ ~20 trend đang nổi → top trend lớn bị trống tin.
export async function fetchNewsHeadline(q: string): Promise<{ title: string; source: string } | null> {
  try {
    const r = await fetch(`https://news.google.com/rss/search?q=${encodeURIComponent(q)}&hl=en-US&gl=US&ceid=US:en`, {
      headers: { "User-Agent": "Mozilla/5.0 (compatible; FusionOS/1.0)" }, signal: AbortSignal.timeout(4000),
    });
    if (!r.ok) return null;
    const xml = await r.text();
    const item = xml.split("<item>")[1];
    if (!item) return null;
    const g = (t: string) => { const m = item.match(new RegExp("<" + t + "[^>]*>([\\s\\S]*?)</" + t + ">")); return m ? m[1].replace(/<!\[CDATA\[|\]\]>/g, "").trim() : ""; };
    const raw = g("title");
    const source = g("source");
    // Google News ghép " - Nguồn" vào cuối title → cắt ra
    const title = source && raw.endsWith(" - " + source) ? raw.slice(0, -(" - " + source).length) : raw;
    return title ? { title, source } : null;
  } catch { return null; }
}

// v725 · Bing News RSS theo từ khoá — nguồn ẢNH chính cho khối Trending: embed của Google không
// mang ảnh, còn RSS trending chỉ còn ~10 trend mới nổi nên khớp tên với top 25 của embed gần như
// bằng 0 (đây là lý do "Chưa có ảnh"). Mỗi item Bing có <News:Image> = URL thumbnail proxy ổn định
// (bing.com/th?id=...), kèm title + News:Source → khi item chưa có tin thì dùng luôn làm tin.
export async function fetchBingNews(q: string): Promise<{ title: string; source: string; img: string | null } | null> {
  try {
    const r = await fetch(`https://www.bing.com/news/search?q=${encodeURIComponent(q)}&format=rss`, {
      headers: { "User-Agent": "Mozilla/5.0 (compatible; FusionOS/1.0)" }, signal: AbortSignal.timeout(3500),
    });
    if (!r.ok) return null;
    const xml = await r.text();
    const item = xml.split("<item>")[1];
    if (!item) return null;
    const unc = (s: string) => s.replace(/<!\[CDATA\[|\]\]>/g, "").replace(/&amp;/g, "&")
      .replace(/&(?:apos|#0*39);/g, "'").replace(/&(?:quot|#0*34);/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").trim();
    const g = (t: string) => { const m = item.match(new RegExp("<" + t + "[^>]*>([\\s\\S]*?)</" + t + ">")); return m ? unc(m[1]) : ""; };
    const title = g("title");
    const img = g("News:Image");
    if (!title && !img) return null;
    return { title, source: g("News:Source"), img: img ? img.replace(/^http:/, "https:") : null };
  } catch { return null; }
}

export async function fetchTrendingEmbed(hours: number): Promise<GTrendItem[]> {
  try {
    const h = [4, 24, 48, 168].indexOf(hours) >= 0 ? hours : 24;
    const res = await fetch(`https://trends.google.com/trending?geo=US&hours=${h}&hl=en-US`, {
      headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36" },
      signal: AbortSignal.timeout(9000),
    });
    if (!res.ok) return [];
    const html = await res.text();
    const m = html.match(/AF_initDataCallback\(\{key: 'ds:0'[\s\S]*?data:(\[[\s\S]*?\]), sideChannel/);
    if (!m) return [];
    const data = JSON.parse(m[1]) as unknown[];
    const list = Array.isArray(data?.[1]) ? (data[1] as unknown[][]) : [];
    const out: GTrendItem[] = [];
    for (const it of list.slice(0, 25)) {
      const q = typeof it?.[0] === "string" ? (it[0] as string).trim() : "";
      if (!q) continue;
      out.push({ q, traffic: fmtVol(Number(it?.[6])), news: [], img: null, source: "" });
    }
    return out;
  } catch { return []; }
}

export async function fetchTrendingNow(hours: number): Promise<GTrendItem[]> {
  try {
    const h = [4, 24, 48, 168].indexOf(hours) >= 0 ? hours : 24;
    const inner = JSON.stringify([null, null, "US", 0, "en-US", h, 1]);
    const body = new URLSearchParams({ "f.req": JSON.stringify([[["i0OFE", inner, null, "generic"]]]) }).toString();
    const res = await fetch("https://trends.google.com/_/TrendsUi/data/batchexecute?rpcids=i0OFE&hl=en-US", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8", "User-Agent": "Mozilla/5.0 (compatible; FusionOS/1.0)" },
      body, signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return [];
    const text = await res.text();
    const line = text.split("\n").find((l) => l.startsWith('[["wrb.fr"'));
    if (!line) return [];
    const outer = JSON.parse(line) as unknown[][];
    const payloadStr = outer?.[0]?.[2];
    if (typeof payloadStr !== "string") return [];
    const payload = JSON.parse(payloadStr) as unknown[];
    const list = Array.isArray(payload?.[1]) ? (payload[1] as unknown[][]) : [];
    const out: GTrendItem[] = [];
    for (const it of list.slice(0, 25)) {
      const q = typeof it?.[0] === "string" ? (it[0] as string).trim() : "";
      if (!q) continue;
      out.push({ q, traffic: fmtVol(Number(it?.[6])), news: [], img: null, source: "" });
    }
    return out;
  } catch { return []; }
}

// v717 · Dịch nhanh sang tiếng Việt (endpoint gtx công khai của Google Translate, không key).
// Dùng cho TIN của Google Trends — lỗi/chậm (>4s) thì trả nguyên văn tiếng Anh, không chặn trang.
export async function viTranslate(texts: string[]): Promise<string[]> {
  return Promise.all(texts.map(async (t) => {
    if (!t || !t.trim()) return t;
    try {
      const u = "https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=vi&dt=t&q=" + encodeURIComponent(t);
      const r = await fetch(u, { signal: AbortSignal.timeout(4000), headers: { "User-Agent": "Mozilla/5.0 (compatible; FusionOS/1.0)" } });
      if (!r.ok) return t;
      const j = (await r.json()) as unknown[];
      const segs = Array.isArray(j?.[0]) ? (j[0] as unknown[][]) : [];
      let out = "";
      for (const sg of segs) if (sg && typeof sg[0] === "string") out += sg[0];
      return out || t;
    } catch { return t; }
  }));
}

export async function fetchGoogleTrends(): Promise<GTrendItem[]> {
  try {
    const res = await fetch("https://trends.google.com/trending/rss?geo=US", {
      headers: { "User-Agent": "Mozilla/5.0 (compatible; FusionOS/1.0)" },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return [];
    const xml = await res.text();
    // v707 · decode đủ entity (feed hay double-encode: &amp;#39; → &#39; → ') — trước chỉ decode &amp; nên UI lòi "&apos;"
    const unc = (s: string) => s.replace(/<!\[CDATA\[|\]\]>/g, "").replace(/&amp;/g, "&")
      .replace(/&(?:apos|#0*39);/g, "'").replace(/&(?:quot|#0*34);/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&#0*38;/g, "&").trim();
    const out: GTrendItem[] = [];
    const items = xml.split("<item>").slice(1, 21);
    for (const it of items) {
      const tag = (t: string) => { const m = it.match(new RegExp("<" + t + ">([\\s\\S]*?)</" + t + ">")); return m ? unc(m[1]) : ""; };
      const news: string[] = [];
      const re = /<ht:news_item_title>([\s\S]*?)<\/ht:news_item_title>/g;
      for (let m = re.exec(it); m && news.length < 2; m = re.exec(it)) news.push(unc(m[1]));
      const q = tag("title");
      // v706 · ht:picture = thumbnail của trend, ht:news_item_source = nguồn tin đầu tiên (như app)
      if (q) out.push({ q, traffic: tag("ht:approx_traffic"), news, img: tag("ht:picture") || null, source: tag("ht:news_item_source") });
    }
    return out;
  } catch { return []; }
}

export async function generateDailyBrief(events?: GiftEvent[], opts?: { timeoutMs?: number }): Promise<DailyBrief> {
  const date = todayUTC();
  const evs = (events ?? upcomingGiftEvents()).filter((e) => e.phase !== "radar").slice(0, 5);
  const model = BRIEF_MODEL();
  const gTrends = await fetchGoogleTrends();

  const system =
    "You are a trend researcher for a US print-on-demand (POD) personalized-gifts business. " +
    "Our product catalog (the ONLY products we can produce): " + CATALOG + ". " +
    "Return STRICT JSON only. Every trend MUST be directly actionable for selling these products to US gift shoppers " +
    "(parents, grandparents, pet owners, gift buyers) — skip general news, politics, tech, finance, celebrity gossip. " +
    "HARD RULES: never suggest trademarked or copyrighted characters, brands, logos, song lyrics, celebrities or sports teams " +
    "(no Disney/Pokemon/NFL/Taylor Swift etc.) — only original, generic themes we can legally print. Family-friendly only. " +
    // v716 · đội seller người Việt đọc: what/ideas viết TIẾNG VIỆT; title/products/keywords giữ tiếng Anh (từ khoá US).
    "LANGUAGE: write \"title\", \"what\", every item in \"ideas\" and every item in eventIdeas.ideas in VIETNAMESE (the sellers are Vietnamese; title ngắn gọn, hấp dẫn). Keep \"products\" and \"keywords\" in English (US search terms).";

  const user =
    `Today is ${date}. Research what is trending RIGHT NOW (this week) in: personalized gifts, Etsy searches, ` +
    `TikTok/Pinterest gift & home aesthetics, parenting/pet-owner communities, and seasonal shopping behavior in the US.\n\n` +
    `Return JSON exactly in this shape:\n` +
    `{"trends":[{"title":"short trend name","what":"1-2 sentences: what it is & where it's trending","source":"google for items taken from the Google Trends list below, else ai","volume":"approx search volume like 500K+ (only for google items, else empty)","products":["which of OUR catalog products fit"],"ideas":["3-4 CONCRETE design concepts we can produce: describe the visual + the text/slogan on it + the personalization (name/photo/date)"],"keywords":["4-8 search terms buyers type"]}],` +
    `"eventIdeas":[{"event":"event name from the list below","ideas":["3 concrete design concepts tailored to that event using OUR products"]}]}\n\n` +
    `Give 5-6 trends, ordered by sales potential for us.\n` +
    (gTrends.length
      ? `REAL Google Trends "Trending now" (US, last 24h) at this moment:\n` +
        gTrends.map((g) => `- ${g.q}${g.traffic ? ` (${g.traffic} searches)` : ""}${g.news.length ? ` — news: ${g.news.join(" · ")}` : ""}`).join("\n") +
        `\nFrom this list include ONLY entries we can ethically and legally exploit for personalized gifts (a viral animal/meme, a color/aesthetic, a seasonal shopping behavior...). SKIP sports games/teams, politics, deaths, tragedies, and anything requiring a real person's or brand's name. It is fine if only 0-2 items qualify — fill the rest with your own researched trends.\n\n` : "") +
    `Upcoming gift events to cover in eventIdeas (use these exact names):\n` +
    evs.map((e) => `- ${e.name} (${e.date}, ${e.daysLeft} days left) — angle: ${e.angle}`).join("\n");

  const j = await orChatJSON<{ trends?: BriefTrend[]; eventIdeas?: { event: string; ideas: string[] }[] }>(
    system, user,
    // v707 · plainFormat: Perplexity không nhận response_format json_object nữa (HTTP 400) — bỏ ép format
    // v715 · timeout mặc định 50s CHỈ cho nút Refresh (route riêng maxDuration 60). Cron PHẢI truyền
    // ngắn hơn — vụ 03/12: brief ở đầu tick ôm 50s → tick vượt trần 60s → Cloudflare 504.
    { model, maxTokens: 3500, temperature: 0.7, timeoutMs: opts?.timeoutMs ?? 50000, plainFormat: true },
  );

  const clean = (a?: string[]) => (Array.isArray(a) ? a.filter((x) => typeof x === "string" && x.trim()).slice(0, 8) : []);
  const brief: DailyBrief = {
    date, generatedAt: new Date().toISOString(), model,
    trends: (Array.isArray(j?.trends) ? j.trends : []).slice(0, 7).map((t) => ({
      title: String(t?.title ?? "").slice(0, 120),
      what: String(t?.what ?? "").slice(0, 400),
      source: String(t?.source ?? "") === "google" ? "google" : "ai",
      volume: String(t?.volume ?? "").slice(0, 20),
      products: clean(t?.products), ideas: clean(t?.ideas), keywords: clean(t?.keywords),
    })).filter((t) => t.title && t.ideas.length),
    eventIdeas: (Array.isArray(j?.eventIdeas) ? j.eventIdeas : []).slice(0, 6).map((e) => ({
      event: String(e?.event ?? "").slice(0, 80), ideas: clean(e?.ideas),
    })).filter((e) => e.event && e.ideas.length),
  };
  if (!brief.trends.length) throw new Error("Brief model returned no usable trends");
  await writeFile(keyFor(date), Buffer.from(JSON.stringify(brief)), "application/json");
  return brief;
}

/** Gọi từ cron: hôm nay có file rồi → thôi (rẻ, 1 R2 GET); chưa có → generate (1 lần/ngày). */
export async function ensureDailyBrief(opts?: { timeoutMs?: number }): Promise<{ ok: boolean; cached?: boolean; trends?: number; error?: string }> {
  const date = todayUTC();
  try {
    const buf = await readFile(keyFor(date));
    const j = JSON.parse(buf.toString("utf8")) as DailyBrief;
    if (Array.isArray(j?.trends) && j.trends.length) return { ok: true, cached: true, trends: j.trends.length };
  } catch { /* chưa có → generate */ }
  try {
    const b = await generateDailyBrief(undefined, opts);
    return { ok: true, trends: b.trends.length };
  } catch (e) {
    return { ok: false, error: String((e as Error)?.message ?? e).slice(0, 200) };
  }
}
