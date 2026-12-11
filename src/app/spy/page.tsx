import { getSession } from "@/lib/auth";
import SpyClient from "./spy-client";

export const dynamic = "force-dynamic";

// v742 · SPY — trang riêng chuyên theo dõi & phân tích shop đối thủ (Etsy).
export default async function SpyPage() {
  const session = await getSession();
  const ok = !!session && ["admin", "seller"].indexOf(session.role) >= 0;
  if (!ok) return <div className="panel empty">You don&apos;t have permission to view Spy.</div>;
  return <SpyClient />;
}
