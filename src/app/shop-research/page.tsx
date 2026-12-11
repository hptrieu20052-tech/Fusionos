import { redirect } from "next/navigation";

// v742 · trang đã chuyển thành mục riêng /spy.
export default function ShopResearchRedirect() {
  redirect("/spy");
}
