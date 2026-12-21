import { getSession } from "@/lib/auth";
import SpyClient from "./spy-client";

export const dynamic = "force-dynamic";

// v742 · SPY — trang riêng chuyên theo dõi & phân tích shop đối thủ (Etsy).
// v747 · TẠM ẨN: chưa có nguồn dữ liệu hợp lệ → menu đã gỡ, vào thẳng URL cũng chỉ thấy thông báo.
// Dữ liệu cũ (research_*) giữ nguyên. Bật lại: env SPY_ENABLED=1 + Redeploy.
export default async function SpyPage() {
  if (process.env.SPY_ENABLED !== "1") return <div className="panel empty">Spy is temporarily unavailable.</div>;
  const session = await getSession();
  const ok = !!session && ["admin", "seller"].indexOf(session.role) >= 0;
  if (!ok) return <div className="panel empty">You don&apos;t have permission to view Spy.</div>;
  return <SpyClient />;
}
