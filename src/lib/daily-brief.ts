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

export type BriefTrend = { title: string; what: string; products: string[]; ideas: string[]; keywords: string[] };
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

export async function generateDailyBrief(events?: GiftEvent[]): Promise<DailyBrief> {
  const date = todayUTC();
  const evs = (events ?? upcomingGiftEvents()).filter((e) => e.phase !== "radar").slice(0, 5);
  const model = BRIEF_MODEL();

  const system =
    "You are a trend researcher for a US print-on-demand (POD) personalized-gifts business. " +
    "Our product catalog (the ONLY products we can produce): " + CATALOG + ". " +
    "Return STRICT JSON only. Every trend MUST be directly actionable for selling these products to US gift shoppers " +
    "(parents, grandparents, pet owners, gift buyers) — skip general news, politics, tech, finance, celebrity gossip. " +
    "HARD RULES: never suggest trademarked or copyrighted characters, brands, logos, song lyrics, celebrities or sports teams " +
    "(no Disney/Pokemon/NFL/Taylor Swift etc.) — only original, generic themes we can legally print. Family-friendly only. " +
    "All output in English.";

  const user =
    `Today is ${date}. Research what is trending RIGHT NOW (this week) in: personalized gifts, Etsy searches, ` +
    `TikTok/Pinterest gift & home aesthetics, parenting/pet-owner communities, and seasonal shopping behavior in the US.\n\n` +
    `Return JSON exactly in this shape:\n` +
    `{"trends":[{"title":"short trend name","what":"1-2 sentences: what it is & where it's trending","products":["which of OUR catalog products fit"],"ideas":["3-4 CONCRETE design concepts we can produce: describe the visual + the text/slogan on it + the personalization (name/photo/date)"],"keywords":["4-8 search terms buyers type"]}],` +
    `"eventIdeas":[{"event":"event name from the list below","ideas":["3 concrete design concepts tailored to that event using OUR products"]}]}\n\n` +
    `Give 5-6 trends, ordered by sales potential for us.\n` +
    `Upcoming gift events to cover in eventIdeas (use these exact names):\n` +
    evs.map((e) => `- ${e.name} (${e.date}, ${e.daysLeft} days left) — angle: ${e.angle}`).join("\n");

  const j = await orChatJSON<{ trends?: BriefTrend[]; eventIdeas?: { event: string; ideas: string[] }[] }>(
    system, user,
    { model, maxTokens: 3500, temperature: 0.7, timeoutMs: 50000 },
  );

  const clean = (a?: string[]) => (Array.isArray(a) ? a.filter((x) => typeof x === "string" && x.trim()).slice(0, 8) : []);
  const brief: DailyBrief = {
    date, generatedAt: new Date().toISOString(), model,
    trends: (Array.isArray(j?.trends) ? j.trends : []).slice(0, 7).map((t) => ({
      title: String(t?.title ?? "").slice(0, 120),
      what: String(t?.what ?? "").slice(0, 400),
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
export async function ensureDailyBrief(): Promise<{ ok: boolean; cached?: boolean; trends?: number; error?: string }> {
  const date = todayUTC();
  try {
    const buf = await readFile(keyFor(date));
    const j = JSON.parse(buf.toString("utf8")) as DailyBrief;
    if (Array.isArray(j?.trends) && j.trends.length) return { ok: true, cached: true, trends: j.trends.length };
  } catch { /* chưa có → generate */ }
  try {
    const b = await generateDailyBrief();
    return { ok: true, trends: b.trends.length };
  } catch (e) {
    return { ok: false, error: String((e as Error)?.message ?? e).slice(0, 200) };
  }
}
