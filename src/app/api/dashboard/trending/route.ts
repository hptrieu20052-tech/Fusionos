import { NextRequest, NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { fetchGoogleTrends, fetchTrendingEmbed, fetchTrendingNowRaw, fetchNewsHeadline, viTranslate } from "@/lib/daily-brief";

export const dynamic = "force-dynamic";
export const maxDuration = 15;

/**
 * v705 · GET ?hours=4|24|48|168 — danh sách Google Trends "Trending now" (US) NGUYÊN BẢN, kéo LIVE
 * (user chốt: cứ kéo về, seller tự chọn lọc trend để bán — không để AI lọc hộ; mặc định 24h,
 * có bộ chọn khung giờ riêng như app Thịnh hành).
 * Nguồn: batchexecute của trang Trends (đủ 4 khung giờ, không chính thức) → hỏng/format đổi thì
 * fallback feed RSS 24h (chính chủ, ổn định, kèm tin liên quan). fallback=true để client ghi chú.
 */
export async function GET(req: NextRequest) {
  const session = await getSession();
  if (!session) return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });
  const hRaw = Number(req.nextUrl.searchParams.get("hours") ?? 24);
  const hours = [4, 24, 48, 168].indexOf(hRaw) >= 0 ? hRaw : 24;

  // v718 · ?raw=1 (CHỈ admin): trả payload thô batchexecute để giải mã field volume — phục vụ
  // đồng bộ danh sách/thứ tự/số liệu với app Thịnh hành.
  if (req.nextUrl.searchParams.get("raw") === "1") {
    if (session.role !== "admin") return NextResponse.json({ ok: false, error: "forbidden" }, { status: 403 });
    return NextResponse.json({ ok: true, hours, raw: await fetchTrendingNowRaw(hours) });
  }

  // v723 · NGUỒN CHUẨN cho MỌI khung giờ: dữ liệu nhúng của trang /trending — khớp app Thịnh hành
  // 100% (danh sách + thứ tự + volume thật 200K+/50K+). RSS chỉ còn 2 việc: fallback khi embed chết,
  // và cấp TIN + ẢNH + NGUỒN (embed không mang 3 thứ này) ghép theo query trùng tên.
  const rss = await fetchGoogleTrends().catch(() => [] as Awaited<ReturnType<typeof fetchGoogleTrends>>);
  let items = await fetchTrendingEmbed(hours);
  let fallback = false;
  if (!items.length) {
    items = rss; // embed chết → RSS (bản chất ~24h); khung khác 24h thì ghi chú cho client
    fallback = items.length > 0 && hours !== 24;
  } else {
    const nmap = new Map(rss.map((r) => [r.q.toLowerCase(), r]));
    items = items.map((x) => {
      const r = nmap.get(x.q.toLowerCase());
      return r ? { ...x, news: r.news, img: r.img ?? null, source: r.source } : x;
    });
  }
  // v724 · top 12 item còn trống tin → hỏi Google News RSS theo từng từ khoá (song song, 4s timeout)
  const need = items.filter((x) => !x.news.length).slice(0, 12);
  await Promise.all(need.map(async (x) => {
    const n = await fetchNewsHeadline(x.q);
    if (n) { x.news = [n.title]; if (!x.source) x.source = n.source; }
  }));
  // v717 · user chốt: TIN hiển thị bằng tiếng Việt (tên trend giữ tiếng Anh — là từ khoá để search).
  if (items.length) {
    const tr = await viTranslate(items.map((x) => x.news[0] ?? ""));
    items = items.map((x, i) => (x.news.length && tr[i] ? { ...x, news: [tr[i]].concat(x.news.slice(1)) } : x));
  }
  return NextResponse.json({ ok: true, hours, fallback, items });
}
