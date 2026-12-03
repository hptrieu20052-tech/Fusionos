import { NextRequest, NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { fetchGoogleTrends, fetchTrendingNow, fetchTrendingNowRaw, viTranslate } from "@/lib/daily-brief";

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

  // v712 · user soi thấy 24h KHÔNG khớp app (app 200K+, mình 1000+; thứ tự khác): field volume của
  // batchexecute không phải tổng lượt tìm kiếm. Chốt lại: 24h = RSS CHÍNH CHỦ làm nguồn chính (danh
  // sách + số "200,000+" khớp app Thịnh hành). batchexecute CHỈ cho 4h/48h/7d, và ẨN volume ở các
  // khung đó (số không đáng tin thì không show — tên trend vẫn đúng).
  let items: Awaited<ReturnType<typeof fetchGoogleTrends>> = [];
  let fallback = false;
  if (hours === 24) {
    items = await fetchGoogleTrends();
    if (!items.length) items = await fetchTrendingNow(24); // RSS chết mới dùng batchexecute đỡ đòn
  } else {
    items = (await fetchTrendingNow(hours)).map((x) => ({ ...x, traffic: "" }));
    const rss = await fetchGoogleTrends().catch(() => []);
    if (!items.length) {
      items = rss; // batchexecute chết → về ~24h, ghi chú cho client
      fallback = items.length > 0;
    } else {
      // ghép TIN + ẢNH + NGUỒN từ RSS theo query trùng tên (KHÔNG ghép volume — khác khung giờ)
      const nmap = new Map(rss.map((r) => [r.q.toLowerCase(), r]));
      items = items.map((x) => {
        const r = nmap.get(x.q.toLowerCase());
        return r ? { ...x, news: x.news.length ? x.news : r.news, img: x.img ?? r.img ?? null, source: x.source || r.source } : x;
      });
    }
  }
  // v717 · user chốt: TIN hiển thị bằng tiếng Việt (tên trend giữ tiếng Anh — là từ khoá để search).
  if (items.length) {
    const tr = await viTranslate(items.map((x) => x.news[0] ?? ""));
    items = items.map((x, i) => (x.news.length && tr[i] ? { ...x, news: [tr[i]].concat(x.news.slice(1)) } : x));
  }
  return NextResponse.json({ ok: true, hours, fallback, items });
}
