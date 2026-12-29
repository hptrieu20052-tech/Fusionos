import { NextRequest, NextResponse } from "next/server";
import { orderTrackingWidget } from "@/lib/order-tracking-widget";

export const dynamic = "force-dynamic";

// v759 · GET /api/public/order-tracking/widget.js — mã JS của ô Track Your Order cho storefront Shopify.
// Trang "Track Your Order" (FUSION publish) và theme master đều nạp file này; widget tự chống chạy 2 lần.
export async function GET(req: NextRequest) {
  const host = process.env.CANONICAL_HOST || "os.fusiondn.com";
  const origin = process.env.VERCEL_ENV === "production" ? `https://${host}` : req.nextUrl.origin;
  return new NextResponse(orderTrackingWidget(origin), {
    status: 200,
    headers: {
      "Content-Type": "application/javascript; charset=utf-8",
      "Cache-Control": "public, max-age=300",
      "Access-Control-Allow-Origin": "*",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
