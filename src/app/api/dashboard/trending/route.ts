import { NextRequest, NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { fetchGoogleTrends, fetchTrendingNow } from "@/lib/daily-brief";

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

  let items = await fetchTrendingNow(hours);
  let fallback = false;
  if (!items.length) {
    // batchexecute chết → RSS (bản chất ~24h); khung khác 24h thì đánh dấu fallback cho client ghi chú
    items = await fetchGoogleTrends();
    fallback = hours !== 24 && items.length > 0;
  } else {
    // v706 · RSS có TIN + ẢNH + NGUỒN (batchexecute không có) — ghép theo query trùng tên cho MỌI khung
    // giờ để hiển thị như app (query nào không nằm trong top RSS thì chịu, không có ảnh).
    const rss = await fetchGoogleTrends().catch(() => []);
    const nmap = new Map(rss.map((r) => [r.q.toLowerCase(), r]));
    items = items.map((x) => {
      const r = nmap.get(x.q.toLowerCase());
      return r ? { ...x, news: x.news.length ? x.news : r.news, img: x.img ?? r.img ?? null, source: x.source || r.source } : x;
    });
  }
  return NextResponse.json({ ok: true, hours, fallback, items });
}
