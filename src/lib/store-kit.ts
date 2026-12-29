import { db } from "@/lib/db";
import { sql } from "drizzle-orm";
import { shopifyApi, shopifyGraphQL, shopifyGrantedScopes, type ShopifyCred } from "@/lib/shopify";

// ============================================================================
//  v748 · STORE TEMPLATE (Store Kit) — dựng nhanh phần NỘI DUNG của 1 store Shopify mới:
//  5 policy (Settings → Policies) + 3 trang (Online Store → Pages) + 2 menu footer.
//  - "Template" = 1 bộ câu chữ có placeholder ({{brand}}, {{company}}…); có thể có NHIỀU bộ
//    (Sorawix có sẵn trong code; admin nhân bản/sửa thành bộ khác, lưu ở bảng store_kits).
//  - "Profile" = thông tin THẬT của từng store (thương hiệu, pháp nhân, địa chỉ, email…),
//    lưu ở stores.kit_profile. Policy luôn in đúng pháp nhân của store đó.
//  - KHÔNG đụng theme/logo: Shopify bắt app phải có ngoại lệ riêng mới được ghi theme.
//  - Mặc định KHÔNG ghi đè nội dung store đang có (overwrite phải bật tay).
// ============================================================================

export type KitItemKey = "terms" | "privacy" | "refund" | "shipping" | "contact_info" | "ip" | "about" | "contact" | "track";
export type KitItemDef = { key: KitItemKey; kind: "policy" | "page"; label: string; policyType?: string; handle?: string; templateSuffix?: string; path: string };

export const KIT_ITEMS: KitItemDef[] = [
  { key: "terms", kind: "policy", label: "Terms of Service", policyType: "TERMS_OF_SERVICE", path: "/policies/terms-of-service" },
  { key: "privacy", kind: "policy", label: "Privacy Policy", policyType: "PRIVACY_POLICY", path: "/policies/privacy-policy" },
  { key: "refund", kind: "policy", label: "Refund & Return Policy", policyType: "REFUND_POLICY", path: "/policies/refund-policy" },
  { key: "shipping", kind: "policy", label: "Shipping Policy", policyType: "SHIPPING_POLICY", path: "/policies/shipping-policy" },
  { key: "contact_info", kind: "policy", label: "Contact Information", policyType: "CONTACT_INFORMATION", path: "/policies/contact-information" },
  { key: "ip", kind: "page", label: "Intellectual Property Policy", handle: "intellectual-property-policy", path: "/pages/intellectual-property-policy" },
  { key: "about", kind: "page", label: "About Us", handle: "about-us", path: "/pages/about-us" },
  { key: "contact", kind: "page", label: "Contact Us", handle: "contact-us", templateSuffix: "contact", path: "/pages/contact-us" },
  // v759 · trang tra đơn: ô nhập số đơn + ZIP do widget của FUSION dựng (/api/public/order-tracking/widget.js)
  { key: "track", kind: "page", label: "Track Your Order", handle: "track-your-order", path: "/pages/track-your-order" },
];

// Menu có HANDLE CỐ ĐỊNH ở mọi store → theme master chỉ cần trỏ footer vào 2 handle này 1 lần,
// export theme sang store khác là footer tự ăn (theme lưu menu theo handle).
// v764 · area: menu nằm ở header hay footer (chỉ để ghi nhãn); lead: link cố định đặt TRƯỚC các mục (vd Home → "/").
export type KitMenuDef = { key: string; handle: string; title: string; items: KitItemKey[]; area?: "header" | "footer"; lead?: { title: string; url: string }[] };
export const KIT_MENUS: KitMenuDef[] = [
  { key: "menu_policies", handle: "fusion-policies", title: "Terms & Policy", items: ["terms", "privacy", "refund", "shipping", "ip"] },
  { key: "menu_info", handle: "fusion-info", title: "Information", items: ["about", "contact", "track"] },
  // v764 · MENU ĐẦU TRANG (handle main-menu có sẵn ở mọi store Shopify, theme nào cũng trỏ vào):
  // HOME · ABOUT US · CONTACT US · TRACK YOUR ORDER — đúng mẫu user chốt trên Trendbn (29-12-2026).
  { key: "menu_main", handle: "main-menu", title: "Main menu", area: "header", lead: [{ title: "Home", url: "/" }], items: ["about", "contact", "track"] },
];

/** Nhãn hiển thị của một menu trong danh sách Publish / kết quả. */
export function kitMenuLabel(m: KitMenuDef): string {
  return `${m.area === "header" ? "Header" : "Footer"} menu "${m.title}"`;
}

/** "https://x.com/pages/Contact-Us/?a=1#b" → "/pages/contact-us"; "" / "/" → "/". Dùng để so link menu, không phân biệt domain. */
export function menuPath(url: unknown): string {
  let s = String(url ?? "").trim().toLowerCase();
  s = s.replace(/^https?:\/\/[^/?#]+/, "").replace(/[?#].*$/, "");
  if (s.length > 1) s = s.replace(/\/+$/, "");
  return s || "/";
}

/** Các đường dẫn một menu của bộ mẫu SẼ có, theo thứ tự (lead trước, rồi các trang / policy). */
export function kitMenuPaths(m: KitMenuDef): string[] {
  const out: string[] = (m.lead ?? []).map((l) => menuPath(l.url));
  for (let i = 0; i < m.items.length; i++) {
    const def = KIT_ITEMS.filter((x) => x.key === m.items[i])[0];
    if (def) out.push(menuPath(def.path));
  }
  return out;
}

/** Menu đang có trên store đã ĐÚNG danh sách link của bộ mẫu chưa (cùng link, cùng thứ tự). */
export function menuUpToDate(m: KitMenuDef, liveUrls: unknown[]): boolean {
  const want = kitMenuPaths(m);
  const have = liveUrls.map(menuPath);
  if (want.length !== have.length) return false;
  for (let i = 0; i < want.length; i++) if (want[i] !== have[i]) return false;
  return true;
}

// Menu đầu trang MẶC ĐỊNH Shopify tạo sẵn cho store mới: Home, Catalog, Contact (store cũ hơn chỉ có Home, Catalog).
const DEFAULT_MAIN_PATHS = ["/", "/collections/all", "/pages/contact"];
/** Menu đầu trang còn là bản mặc định của Shopify (chưa ai sửa) → FUSION thay được mà không cần bật ghi đè. Menu rỗng cũng tính. */
export function isDefaultMainMenu(liveUrls: unknown[]): boolean {
  if (liveUrls.length > DEFAULT_MAIN_PATHS.length) return false;
  for (let i = 0; i < liveUrls.length; i++) if (DEFAULT_MAIN_PATHS.indexOf(menuPath(liveUrls[i])) < 0) return false;
  return true;
}

export type KitProfile = {
  kit: string;        // id bộ template đang dùng cho store này
  brand: string;      // tên thương hiệu hiển thị
  domain: string;     // domain chính (không http://)
  company: string;    // tên pháp nhân vận hành store
  address: string;    // địa chỉ đăng ký, nhiều dòng
  email: string;      // email hỗ trợ công khai
  phone: string;      // tuỳ chọn
  hours: string;      // giờ hỗ trợ
  state: string;      // bang Mỹ nơi pháp nhân đăng ký (luật áp dụng)
  aboutIntro: string; // tuỳ chọn: 1–2 câu store này bán gì
};
export type ProfileField = { key: keyof KitProfile; label: string; required: boolean; hint: string; multiline?: boolean };
export const PROFILE_FIELDS: ProfileField[] = [
  { key: "brand", label: "Brand name", required: true, hint: "Name customers see, e.g. Sorawix" },
  { key: "domain", label: "Primary domain", required: true, hint: "e.g. sorawix.com (no https://)" },
  { key: "company", label: "Legal company name", required: true, hint: "The company that really operates this store" },
  { key: "address", label: "Registered address", required: true, hint: "One line per row", multiline: true },
  { key: "email", label: "Support email", required: true, hint: "Public email shown on every policy" },
  { key: "phone", label: "Phone (optional)", required: false, hint: "Leave blank to hide the phone line" },
  { key: "hours", label: "Support hours", required: true, hint: "e.g. Mon – Sat / 9AM – 5PM" },
  { key: "state", label: "Governing law — US state", required: true, hint: "State where the company is registered, e.g. Wyoming" },
  { key: "aboutIntro", label: "About intro (optional)", required: false, hint: "1–2 sentences about what this store sells", multiline: true },
];
export const KIT_PLACEHOLDERS = ["brand", "domain", "company", "address", "address_inline", "email", "phone", "hours", "state", "about_intro", "app_url"];
const OPTIONAL_PLACEHOLDERS = ["phone"];
const DEFAULT_ABOUT_INTRO = "We design custom products and personalized gifts for the moments worth remembering.";
export const DEFAULT_KIT_ID = "sorawix";

export function emptyProfile(): KitProfile {
  return { kit: DEFAULT_KIT_ID, brand: "", domain: "", company: "", address: "", email: "", phone: "", hours: "Mon – Sat / 9AM – 5PM", state: "", aboutIntro: "" };
}

const EMAIL_RE = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;
const DOMAIN_RE = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;

/** Làm sạch profile người dùng nhập (cắt khoảng trắng, bỏ http://, giới hạn độ dài). Không kiểm tra bắt buộc. */
export function cleanProfile(raw: unknown): KitProfile {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const s = (v: unknown, max: number) => String(v ?? "").replace(/\r/g, "").trim().slice(0, max);
  const one = (v: unknown, max: number) => s(v, max).replace(/\s*\n+\s*/g, " ");
  const p = emptyProfile();
  p.kit = one(r.kit, 60) || DEFAULT_KIT_ID;
  p.brand = one(r.brand, 80);
  p.domain = one(r.domain, 120).toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "").replace(/^www\./, "");
  p.company = one(r.company, 120);
  p.address = s(r.address, 400).split("\n").map((l) => l.trim()).filter(Boolean).join("\n");
  p.email = one(r.email, 120);
  p.phone = one(r.phone, 40);
  p.hours = one(r.hours, 80);
  p.state = one(r.state, 60);
  p.aboutIntro = one(r.aboutIntro, 400);
  return p;
}

/** Lỗi khiến KHÔNG được publish (thiếu trường bắt buộc / sai định dạng). Rỗng = hợp lệ. */
export function profileProblems(p: KitProfile): string[] {
  const out: string[] = [];
  for (let i = 0; i < PROFILE_FIELDS.length; i++) {
    const f = PROFILE_FIELDS[i];
    if (f.required && !String(p[f.key] ?? "").trim()) out.push(`${f.label} is required`);
  }
  if (p.email && !EMAIL_RE.test(p.email)) out.push("Support email is not a valid email address");
  if (p.domain && !DOMAIN_RE.test(p.domain)) out.push("Primary domain must look like example.com");
  return out;
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Giá trị placeholder đã escape HTML. Khoá = tên placeholder trong template. */
export function kitVars(p: KitProfile): Record<string, string> {
  const lines = p.address.split("\n").map((l) => l.trim()).filter(Boolean);
  return {
    brand: esc(p.brand),
    domain: esc(p.domain),
    company: esc(p.company),
    address: lines.map(esc).join("<br>"),
    address_inline: lines.map(esc).join(", "),
    email: esc(p.email),
    phone: esc(p.phone),
    hours: esc(p.hours),
    state: esc(p.state),
    about_intro: esc(p.aboutIntro || DEFAULT_ABOUT_INTRO),
    // v759 · địa chỉ FUSION (nơi phục vụ widget tra đơn). Không phải thông tin của store → không nằm trong profile.
    app_url: "https://" + esc(String(process.env.CANONICAL_HOST || "os.fusiondn.com")),
  };
}

/**
 * Điền placeholder vào 1 template. Xử lý THEO DÒNG: dòng nào chứa placeholder tuỳ chọn đang trống
 * (vd {{phone}}) thì bỏ cả dòng. `missing` = placeholder bắt buộc đang trống hoặc tên lạ →
 * caller phải chặn publish (không bao giờ đẩy "{{...}}" hay câu cụt lên store).
 */
export function renderKitText(body: string, vars: Record<string, string>): { html: string; missing: string[] } {
  const missing: string[] = [];
  const note = (n: string) => { if (missing.indexOf(n) < 0) missing.push(n); };
  const out: string[] = [];
  const lines = String(body ?? "").replace(/\r/g, "").split("\n");
  for (let i = 0; i < lines.length; i++) {
    let drop = false;
    const rendered = lines[i].replace(/\{\{\s*([A-Za-z_]+)\s*\}\}/g, (_m: string, name: string) => {
      const v = vars[name];
      if (v === undefined) { note(name); return ""; }
      if (!v) { if (OPTIONAL_PLACEHOLDERS.indexOf(name) >= 0) drop = true; else note(name); return ""; }
      return v;
    });
    if (!drop) out.push(rendered);
  }
  const html = out.join("\n").trim();
  if (/\{\{|\}\}/.test(html)) note("unclosed {{ }}");
  return { html, missing };
}

/** Placeholder lạ trong template admin vừa sửa (để từ chối lưu). */
export function unknownPlaceholders(text: string): string[] {
  const bad: string[] = [];
  const re = /\{\{\s*([^}]*?)\s*\}\}/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(String(text ?? ""))) !== null) {
    if (KIT_PLACEHOLDERS.indexOf(m[1]) < 0 && bad.indexOf(m[1]) < 0) bad.push(m[1]);
  }
  const stripped = String(text ?? "").replace(/\{\{\s*[A-Za-z_]+\s*\}\}/g, "");
  if (/\{\{|\}\}/.test(stripped) && bad.indexOf("unclosed {{ }}") < 0) bad.push("unclosed {{ }}");
  return bad;
}

// ---------------------------------------------------------------------------
//  BỘ TEMPLATE CÓ SẴN: "Sorawix" — theo đúng cấu trúc + điều khoản đang chạy ở sorawix.com
//  (huỷ/sửa trong 12 giờ · báo lỗi trong 30 ngày · hoàn tiền 3–5 ngày làm việc · xử lý 2–4 ngày ·
//  US 5–10 · CA/UK/DE/AU 10–15 · còn lại 10–20 · mất hàng 7/15 ngày). Mỗi khối HTML nằm trên 1 dòng.
//  Khác bản Woo 2 chỗ, có chủ ý: link nội bộ trỏ /policies/… và /pages/… của Shopify; Privacy có
//  thêm dòng về Shopify + công cụ đo lường quảng cáo (store Shopify chạy pixel thì phải nói).
// ---------------------------------------------------------------------------
export type KitItemText = { title: string; body: string };
export type KitItems = { [K in KitItemKey]: KitItemText };

const SORAWIX_ITEMS: KitItems = {
  terms: {
    title: "Terms of Service",
    body: [
      `<p>Welcome to {{brand}}. By placing an order on {{domain}} you agree to these terms, so please read them before you buy.</p>`,
      `<h2>1. About us</h2>`,
      `<p>{{brand}} is operated by {{company}}, {{address_inline}}. You can reach us at <a href="mailto:{{email}}">{{email}}</a>.</p>`,
      `<h2>2. Products and orders</h2>`,
      `<p>Every item is made to order: it is printed only after you place your order. Please make sure the details you give us (size, colour, personalization text, shipping address) are accurate. We may refuse or cancel an order, for example when payment cannot be verified or the requested content breaks our Intellectual Property Policy. If we cancel an order, you receive a full refund.</p>`,
      `<h2>3. Pricing and payment</h2>`,
      `<p>Prices are shown in US dollars. Payment is taken at checkout by third-party payment providers. We do not store your full card details.</p>`,
      `<h2>4. Shipping, cancellations and returns</h2>`,
      `<p>Production and delivery times are described in our <a href="/policies/shipping-policy">Shipping Policy</a>. You can cancel or change an order within 12 hours of purchase. Replacement and refund terms are set out in our <a href="/policies/refund-policy">Refund &amp; Return Policy</a>.</p>`,
      `<h2>5. Personalized content</h2>`,
      `<p>When you send us names, text or photos for a personalized item, you confirm that you own that content or have permission to use it, and you give us a limited licence to use it only to produce your order.</p>`,
      `<h2>6. Intellectual property</h2>`,
      `<p>The designs, images and text on this site belong to {{company}} or its licensors. They may not be copied, reproduced or resold without written permission. See our <a href="/pages/intellectual-property-policy">Intellectual Property Policy</a>.</p>`,
      `<h2>7. Limitation of liability</h2>`,
      `<p>To the extent the law allows, our total liability for any order is limited to the amount you paid for that order. We are not liable for indirect or consequential losses, or for delays caused by carriers or customs.</p>`,
      `<h2>8. Governing law</h2>`,
      `<p>These terms are governed by the laws of the State of {{state}}, United States, without regard to its conflict-of-law rules.</p>`,
      `<h2>9. Changes</h2>`,
      `<p>We may update these terms from time to time. The version shown on this page when you place your order is the one that applies to that order.</p>`,
    ].join("\n"),
  },
  privacy: {
    title: "Privacy Policy",
    body: [
      `<p>This policy explains what information {{brand}} (operated by {{company}}) collects when you visit {{domain}} or place an order, and how we use it.</p>`,
      `<h2>1. Information we collect</h2>`,
      `<ul><li>Order details: your name, email address, shipping address, phone number and the items you buy.</li><li>Personalization content: names, text or photos you send us for a custom item.</li><li>Payment information: handled by our payment providers. We never see or store your full card number.</li><li>Browsing data: cookies and similar technologies that record how you use the site.</li></ul>`,
      `<h2>2. How we use it</h2>`,
      `<ul><li>To produce and deliver your order, which means sharing the necessary details with our printing facility and the shipping carrier.</li><li>To send order confirmations and tracking updates.</li><li>To send marketing emails, only if you opted in. You can unsubscribe at any time.</li><li>To prevent fraud and meet our legal obligations.</li></ul>`,
      `<h2>3. What we never do</h2>`,
      `<p>We do not sell your personal information. We share it only with the service providers needed to run the store, and only the minimum they need. Our store is hosted on Shopify, which processes your information to provide the store and checkout.</p>`,
      `<p>We use analytics and advertising tools from providers such as Google and Meta to understand how the site is used and to measure our ads. These tools may set cookies and receive information about your visit.</p>`,
      `<h2>4. Personalization photos</h2>`,
      `<p>Photos and text you send for a personalized item are used only to produce your order.</p>`,
      `<h2>5. Cookies</h2>`,
      `<p>You can disable cookies in your browser, but parts of the site, such as the cart, may stop working.</p>`,
      `<h2>6. Your rights</h2>`,
      `<p>You can ask us for a copy of your personal information, ask us to correct it, or ask us to delete it, subject to the records we must keep by law. Email <a href="mailto:{{email}}">{{email}}</a> and we will respond within 30 days.</p>`,
      `<h2>7. Contact</h2>`,
      `<p>{{company}}<br>{{address}}<br>Email: <a href="mailto:{{email}}">{{email}}</a></p>`,
    ].join("\n"),
  },
  refund: {
    title: "Refund & Return Policy",
    body: [
      `<p>Every {{brand}} item is custom-printed to order. We hold no stock and cannot resell a returned item, so we do not accept returns for a change of mind. We do stand behind every product: if something is wrong, we will make it right.</p>`,
      `<h2>Damaged, defective or wrong items</h2>`,
      `<p>Contact us within 30 days of delivery at <a href="mailto:{{email}}">{{email}}</a> with your order number and a clear photo of the problem. You choose a free replacement or a full refund. You do not need to send the item back.</p>`,
      `<h2>Size exchanges</h2>`,
      `<p>Please check the size chart on the product page before you order. Because each item is made for you, we cannot accept returns or exchanges for a wrong size choice. If you are unsure, email us before ordering. For a relaxed fit, size up.</p>`,
      `<h2>Order cancellation and changes</h2>`,
      `<p>You can cancel or change your order within 12 hours of purchase by emailing us your order number. After that the order goes into production and can no longer be changed or cancelled.</p>`,
      `<h2>Personalized items</h2>`,
      `<p>Please double-check names, dates, photos and spelling before you submit. We print exactly what you send, so mistakes in the details you entered are not eligible for a refund. Contact us anyway and we will do our best to find a solution.</p>`,
      `<h2>Refund processing</h2>`,
      `<p>Approved refunds go back to your original payment method within 3–5 business days. Your bank may take a few more days to show the money in your account.</p>`,
      `<h2>How to reach us</h2>`,
      `<p>Email <a href="mailto:{{email}}">{{email}}</a> with your order number. We reply within 24 hours, Monday to Saturday.</p>`,
    ].join("\n"),
  },
  shipping: {
    title: "Shipping Policy",
    body: [
      `<p>Every product is made to order and printed after you place your order, so please allow time for both production and shipping. Our products are printed and shipped from facilities in the United States, and we ship worldwide.</p>`,
      `<h2>Processing time</h2>`,
      `<p>Production takes 2–4 business days. During peak seasons such as Halloween and Christmas it can take 1–2 extra days.</p>`,
      `<h2>Shipping time</h2>`,
      `<p>Shipping time starts once production is finished.</p>`,
      `<table><thead><tr><th>Destination</th><th>Shipping time (business days)</th></tr></thead><tbody><tr><td>United States</td><td>5–10</td></tr><tr><td>Canada</td><td>10–15</td></tr><tr><td>United Kingdom</td><td>10–15</td></tr><tr><td>Germany</td><td>10–15</td></tr><tr><td>Australia</td><td>10–15</td></tr><tr><td>Rest of world</td><td>10–20</td></tr></tbody></table>`,
      `<p>Business days are Monday to Friday, excluding US public holidays. Customs delays are outside our control.</p>`,
      `<h2>Order tracking</h2>`,
      `<p>We email you a tracking number as soon as your order leaves the printer. If you have not received one within 5 business days of ordering, contact us at <a href="mailto:{{email}}">{{email}}</a>.</p>`,
      `<h2>Customs, duties and taxes</h2>`,
      `<p>For international orders, any import duties or taxes are paid by the recipient. They are not included in the product price or the shipping cost.</p>`,
      `<h2>Wrong address</h2>`,
      `<p>If you entered a wrong address, contact us within 12 hours of ordering. Once the order is in production we may not be able to change it. If a package is returned to us because the address was incorrect, we can reship it at your cost.</p>`,
      `<h2>Lost or delayed packages</h2>`,
      `<p>If tracking shows no movement for 7 days (United States) or 15 days (international), or shows delivered but you have not received the package, email us. If the package is confirmed lost, we send a free replacement or refund you.</p>`,
    ].join("\n"),
  },
  contact_info: {
    title: "Contact Information",
    body: [
      `<p>{{brand}} is operated by {{company}}.</p>`,
      `<p>{{company}}<br>{{address}}</p>`,
      `<p>Email: <a href="mailto:{{email}}">{{email}}</a></p>`,
      `<p>Phone: {{phone}}</p>`,
      `<p>Support hours: {{hours}}</p>`,
    ].join("\n"),
  },
  ip: {
    title: "Intellectual Property Policy",
    body: [
      `<p>{{brand}} respects the intellectual property rights of others and expects the same from everyone who uses our site. Our designs are created by our own design team.</p>`,
      `<h2>Reporting infringement (DMCA)</h2>`,
      `<p>If you believe a product on {{domain}} infringes your copyright or trademark, email <a href="mailto:{{email}}">{{email}}</a> with the subject line "IP Claim" and include:</p>`,
      `<ul><li>identification of the copyrighted work or trademark you believe is infringed</li><li>the URL of each product concerned on our site</li><li>your name, company and contact details</li><li>a statement that you believe in good faith that the use is not authorised by the rights owner, its agent or the law</li><li>a statement, under penalty of perjury, that the information in your notice is accurate and that you are the rights owner or authorised to act for the owner</li><li>your physical or electronic signature</li></ul>`,
      `<p>We review complete notices promptly and remove infringing content where appropriate. Customers who repeatedly submit infringing personalization content may lose the ability to do so.</p>`,
      `<h2>Counter-notice</h2>`,
      `<p>If your content was removed and you believe this was a mistake, write to the same address with your contact details, identification of the removed material, and a statement under penalty of perjury that you believe in good faith it was removed by mistake or misidentification.</p>`,
      `<p>{{company}}<br>{{address}}</p>`,
    ].join("\n"),
  },
  about: {
    title: "About Us",
    body: [
      `<p>{{about_intro}}</p>`,
      `<p>Every item is printed to order. Nothing sits in a warehouse, so each piece is made for the person who ordered it.</p>`,
      `<h2>What we care about</h2>`,
      `<ul><li>Original designs, refreshed every season.</li><li>Quality products, printed with care.</li><li>Real support: we reply within 24 hours, Monday to Saturday, and if something is wrong with your order we replace it or refund you.</li></ul>`,
      `<p>{{brand}} is operated by {{company}}, registered in {{state}}, United States.</p>`,
    ].join("\n"),
  },
  contact: {
    title: "Contact Us",
    body: [
      `<p>Questions about an order, sizing, shipping or a custom idea? We are happy to help.</p>`,
      `<p>Email: <a href="mailto:{{email}}">{{email}}</a><br>Support hours: {{hours}}<br>We reply within 24 hours.</p>`,
      `<p>Phone: {{phone}}</p>`,
      `<p>When you write about an order, please include your order number.</p>`,
      `<h2>Our company</h2>`,
      `<p>{{brand}} is operated by {{company}}.</p>`,
      `<p>{{company}}<br>{{address}}</p>`,
      `<p><em>This is our registered business address, not a returns address. Please do not send packages there. If there is a problem with a product, email us first: we resolve issues from a photo, with no return shipping.</em></p>`,
    ].join("\n"),
  },
  // v759 · Ô tra đơn do widget của FUSION dựng vào thẻ #fusion-order-tracking. Chữ trong thẻ là phương án dự phòng
  // (hiện khi script không chạy). Theme master cũng nạp cùng widget trên trang này nên không phụ thuộc việc
  // Shopify có giữ thẻ <script> trong nội dung trang hay không.
  track: {
    title: "Track Your Order",
    body: [
      `<p>Enter your order number and the ZIP / postal code of your shipping address to see where your order is.</p>`,
      `<div id="fusion-order-tracking"><p>If the tracking form does not appear, email your order number to <a href="mailto:{{email}}">{{email}}</a> and we will send you the status.</p></div>`,
      `<script src="{{app_url}}/api/public/order-tracking/widget.js" async></script>`,
      `<p>Your order number is in the confirmation email we sent you, for example #1001. Every item is made to order, so the tracking number appears once your order has shipped. Production and delivery times are in our <a href="/policies/shipping-policy">Shipping Policy</a>.</p>`,
      `<p>Need help? Email <a href="mailto:{{email}}">{{email}}</a> and include your order number.</p>`,
    ].join("\n"),
  },
};

export type KitDef = { id: string; name: string; builtin: boolean; edited: KitItemKey[]; items: KitItems };
const BUILTIN: { id: string; name: string; items: KitItems }[] = [{ id: DEFAULT_KIT_ID, name: "Sorawix", items: SORAWIX_ITEMS }];

function mergeItems(base: KitItems, over: unknown): { items: KitItems; edited: KitItemKey[] } {
  const o = (over && typeof over === "object" ? over : {}) as Record<string, unknown>;
  const items = {} as KitItems;
  const edited: KitItemKey[] = [];
  for (let i = 0; i < KIT_ITEMS.length; i++) {
    const k = KIT_ITEMS[i].key;
    const v = o[k] as { title?: unknown; body?: unknown } | undefined;
    if (v && typeof v.body === "string" && v.body.trim()) {
      items[k] = { title: typeof v.title === "string" && v.title.trim() ? v.title.trim() : base[k].title, body: v.body };
      edited.push(k);
    } else items[k] = { title: base[k].title, body: base[k].body };
  }
  return { items, edited };
}

const isMissingRelation = (e: unknown) => /store_kits|kit_profile|does not exist|42P01|42703/i.test(String((e as Error)?.message ?? e));

/** Mọi bộ template: bộ có sẵn (đã gộp phần admin sửa) + bộ admin tự thêm. migrated=false → chưa chạy SQL v748. */
export async function loadKits(): Promise<{ kits: KitDef[]; migrated: boolean }> {
  let rows: { id: string; name: string; items: unknown }[] = [];
  let migrated = true;
  try {
    const rs = await db.execute(sql`SELECT id, name, items FROM store_kits ORDER BY name`);
    rows = rs.rows as { id: string; name: string; items: unknown }[];
  } catch (e) {
    if (!isMissingRelation(e)) throw e;
    migrated = false;
  }
  const kits: KitDef[] = [];
  for (let i = 0; i < BUILTIN.length; i++) {
    const b = BUILTIN[i];
    const row = rows.filter((r) => r.id === b.id)[0];
    const m = mergeItems(b.items, row?.items);
    kits.push({ id: b.id, name: b.name, builtin: true, edited: m.edited, items: m.items });
  }
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (BUILTIN.some((b) => b.id === r.id)) continue;
    const m = mergeItems(SORAWIX_ITEMS, r.items);
    kits.push({ id: r.id, name: r.name, builtin: false, edited: m.edited, items: m.items });
  }
  return { kits, migrated };
}

export function pickKit(kits: KitDef[], id: string): KitDef {
  return kits.filter((k) => k.id === id)[0] ?? kits.filter((k) => k.id === DEFAULT_KIT_ID)[0] ?? kits[0];
}

export function kitSlug(name: string): string {
  return String(name ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
}

// ---------------------------------------------------------------------------
//  PROFILE của từng store (stores.kit_profile jsonb) — đọc/ghi bằng SQL thô để không đụng schema.ts.
// ---------------------------------------------------------------------------
export type KitApplied = { at: string; by: string; kit: string; results: KitResult[] };
// checks = các bước setup LÀM TAY mà người dùng đã tick (bước tự kiểm tra được thì không lưu ở đây).
// v750 · published = mục nào FUSION ĐÃ TỰ publish lên store này (key → thời điểm). Mục có trong map được
// phép publish LẠI theo thông tin store mới mà không cần bật "ghi đè" (nội dung đó vốn do FUSION ghi).
export type KitStored = { profile: KitProfile | null; applied: KitApplied | null; checks: Record<string, boolean>; published: Record<string, string>; migrated: boolean };

function cleanChecks(raw: unknown): Record<string, boolean> {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const out: Record<string, boolean> = {};
  for (let i = 0; i < MANUAL_CHECK_KEYS.length; i++) if (r[MANUAL_CHECK_KEYS[i]] === true) out[MANUAL_CHECK_KEYS[i]] = true;
  // v750 · checklist gộp bước: tick cũ (v748) chỉ chuyển sang khi ĐỦ các bước con đã tick.
  if (r.acct_plan === true && r.acct_payments === true) out.acct_billing = true;
  if (r.sf_theme === true && r.sf_logo === true && r.sf_footer === true) out.sf_design = true;
  return out;
}
const ALL_KIT_KEYS = (): string[] => KIT_ITEMS.map((it) => it.key as string).concat(KIT_MENUS.map((m) => m.key));
function cleanPublished(raw: unknown): Record<string, string> {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const out: Record<string, string> = {};
  const keys = ALL_KIT_KEYS();
  for (let i = 0; i < keys.length; i++) if (typeof r[keys[i]] === "string" && r[keys[i]]) out[keys[i]] = String(r[keys[i]]).slice(0, 40);
  return out;
}

export async function loadStoreKit(storeId: string): Promise<KitStored> {
  try {
    const rs = await db.execute(sql`SELECT kit_profile FROM stores WHERE id = ${storeId}::uuid`);
    const raw = ((rs.rows[0] as { kit_profile?: unknown } | undefined)?.kit_profile ?? null) as { profile?: unknown; applied?: unknown; checks?: unknown; published?: unknown } | null;
    // Store publish từ v748 chưa có map published → suy từ kết quả lần publish gần nhất.
    const published = cleanPublished(raw?.published);
    const applied = raw && raw.applied ? (raw.applied as KitApplied) : null;
    if (applied && Array.isArray(applied.results)) {
      for (let i = 0; i < applied.results.length; i++) {
        const r = applied.results[i];
        if (r && r.status === "written" && !published[r.key] && ALL_KIT_KEYS().indexOf(r.key) >= 0) published[r.key] = String(applied.at ?? "");
      }
    }
    return {
      profile: raw && raw.profile ? cleanProfile(raw.profile) : null,
      applied,
      checks: cleanChecks(raw?.checks),
      published,
      migrated: true,
    };
  } catch (e) {
    if (!isMissingRelation(e)) throw e;
    return { profile: null, applied: null, checks: {}, published: {}, migrated: false };
  }
}

export async function saveStoreKit(storeId: string, patch: { profile?: KitProfile; applied?: KitApplied; checks?: Record<string, boolean>; published?: Record<string, string> }): Promise<void> {
  const cur = await loadStoreKit(storeId);
  if (!cur.migrated) throw new Error("Database is missing the v748 migration — run MIGRATION_v748_store_kit.sql first");
  const next = {
    profile: patch.profile ?? cur.profile,
    applied: patch.applied ?? cur.applied,
    checks: patch.checks ? cleanChecks(patch.checks) : cur.checks,
    published: patch.published ? cleanPublished({ ...cur.published, ...patch.published }) : cur.published,
  };
  // v763 · GỘP vào jsonb đang có (||) thay vì ghi đè cả cột: các khoá khác của kit_profile — vd `listing`
  // (cờ "seller tự bật Active", lib/store-flags.ts) — phải còn nguyên sau mỗi lần lưu / publish Store template.
  await db.execute(sql`UPDATE stores SET kit_profile = COALESCE(kit_profile, '{}'::jsonb) || ${JSON.stringify(next)}::jsonb WHERE id = ${storeId}::uuid`);
}

// ---------------------------------------------------------------------------
//  LAUNCH CHECKLIST — mọi việc cần xong để 1 store mới bán được, gom về 1 chỗ.
//  auto=true: FUSION tự kiểm tra (đọc Shopify / DB) — done=null nghĩa là KHÔNG kiểm tra được
//  (thiếu quyền, chưa kết nối) chứ không phải "chưa xong". auto=false: người dùng tick tay.
// ---------------------------------------------------------------------------
export type KitCheck = { key: string; group: string; label: string; hint: string; auto: boolean; done: boolean | null; detail: string; action?: "webhooks" | "publish" };
// v750 · 18 bước rút còn 12 (user: "Sao nhiều vậy"): gộp plan+payments, app+scope, policy+trang+menu, theme+logo+footer.
export const MANUAL_CHECK_KEYS = ["acct_billing", "sf_design", "sf_shipping", "gl_pixel"];
export type KitCounts = { orders: number | null; products: number | null; mailbox: boolean | null };

export function buildChecklist(live: KitLive | null, connected: boolean, counts: KitCounts, manual: Record<string, boolean>): KitCheck[] {
  const shop = live?.shop ?? null;
  const man = (key: string, group: string, label: string, hint: string, detail: string): KitCheck =>
    ({ key, group, label, hint, auto: false, done: manual[key] === true, detail });
  const auto = (key: string, group: string, label: string, hint: string, done: boolean | null, detail: string, action?: "webhooks" | "publish"): KitCheck =>
    ({ key, group, label, hint, auto: true, done, detail, action });
  const A = "Shopify account", B = "FUSION connection", C = "Storefront", D = "Go live";
  const total = KIT_ITEMS.length + KIT_MENUS.length;
  const have = live ? live.items.filter((x) => x.exists).length : 0;
  // App: đã kết nối VÀ đủ quyền ghi. Không đọc được danh sách quyền thì chỉ xét kết nối.
  const appDone = !connected ? false : !shop ? (live ? false : null) : (live && live.scopes ? live.missingScopes.length === 0 : true);
  return [
    man("acct_billing", A, "Plan and payments active", "Choose a paid plan, then activate Shopify Payments or PayPal (identity and bank checks are yours to do) and place one real test payment.", shop && shop.plan ? `Shopify reports plan: ${shop.plan}` : ""),
    auto("acct_domain", A, "Custom domain connected", "Buy the domain and set it as primary in Shopify → Settings → Domains.",
      shop && shop.domain && shop.myshopifyDomain ? shop.domain !== shop.myshopifyDomain : null, shop ? shop.domain : ""),
    auto("acct_password", A, "Storefront password removed", "Online Store → Preferences → turn off password protection.",
      shop && shop.passwordEnabled !== null ? !shop.passwordEnabled : null, ""),
    auto("fx_app", B, "Shopify app connected with full access",
      live && live.missingScopes.length ? "Add the missing scopes in the Shopify Dev Dashboard, release a new app version and approve it in the store admin." : "Store settings → Save app → Check connection.",
      appDone, live && live.missingScopes.length ? `Missing: ${live.missingScopes.join(", ")}` : shop ? shop.myshopifyDomain : ""),
    auto("fx_webhooks", B, "Order webhooks registered", "Needed for new orders to arrive in FUSION. The app must have Protected customer data access first.", live ? live.webhookOk : null, "", "webhooks"),
    auto("sf_content", C, "Policies, pages and footer menus published", "Fill the store details, then publish in section 2.",
      live ? have === total : null, live && have > 0 && have < total ? `${have} of ${total} on the store` : "", "publish"),
    man("sf_design", C, "Theme ready: master theme, logo, footer menus", "Upload and publish the master theme, set the logo and colours, and point the footer to \"Terms & Policy\" and \"Information\".", live && live.mainTheme ? `Live theme: ${live.mainTheme}` : ""),
    man("sf_shipping", C, "Shipping rates set", "Settings → Shipping. Rates and delivery times must match the Shipping Policy.", ""),
    auto("gl_product", D, "At least one product is active", "Push a product from Manage Products and set it to Active.",
      counts.products === null ? null : counts.products > 0, counts.products ? `${counts.products} active` : ""),
    man("gl_pixel", D, "Pixel / Conversions API connected", "Connect the ad pixel in Shopify and confirm a test Purchase event.", ""),
    auto("gl_support", D, "Support mailbox added in FUSION", "Customer Emails → add the mailbox of the support email.", counts.mailbox, ""),
    auto("gl_testorder", D, "Test order received in FUSION", "Place one order on the store and check it shows up in Orders.",
      counts.orders === null ? null : counts.orders > 0, counts.orders ? `${counts.orders} order(s)` : ""),
  ];
}

// ---------------------------------------------------------------------------
//  SHOPIFY — đọc trạng thái hiện có + ghi policy / page / menu.
//  Scope cần: write_legal_policies · write_online_store_pages (hoặc write_content) ·
//  write_online_store_navigation. (write_* đã gồm quyền đọc tương ứng.)
// ---------------------------------------------------------------------------
type ScopeNeed = { part: "policies" | "pages" | "menus"; any: string[]; add: string };
const SCOPE_NEEDS: ScopeNeed[] = [
  { part: "policies", any: ["write_legal_policies"], add: "write_legal_policies" },
  { part: "pages", any: ["write_online_store_pages", "write_content"], add: "write_online_store_pages" },
  { part: "menus", any: ["write_online_store_navigation"], add: "write_online_store_navigation" },
];

// v764 · chỉ có ở MENU: stale = menu đang có nhưng link KHÁC bộ mẫu (vd thiếu Track Your Order);
// replaceable = thay được mà không cần bật ghi đè dù FUSION chưa từng publish (menu đầu trang còn mặc định, hoặc đã đúng sẵn).
export type KitLiveItem = { key: string; exists: boolean; id: string | null; chars: number; url: string | null; stale?: boolean; replaceable?: boolean };
export type KitLive = {
  // passwordEnabled/plan: null/"" = Shopify không trả (không đoán).
  shop: { name: string; domain: string; email: string; myshopifyDomain: string; passwordEnabled: boolean | null; plan: string } | null;
  scopes: string[] | null;       // null = không đọc được danh sách scope
  missingScopes: string[];       // scope nên thêm vào app (rỗng = đủ)
  items: KitLiveItem[];          // 8 mục + 2 menu
  webhookOk: boolean | null;     // đã có webhook orders/create trỏ về FUSION chưa (null = không đọc được)
  mainTheme: string | null;      // tên theme đang live (cần scope read_themes; không có thì null)
  errors: string[];              // lỗi đọc từng phần (đã rút gọn)
};

const short = (e: unknown) => String((e as Error)?.message ?? e).replace(/\s+/g, " ").slice(0, 220);
const textLen = (html: string) => String(html ?? "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().length;

type PolicyNode = { id: string; type: string; body: string; url: string };
type PageNode = { id: string; handle: string; title: string };
type MenuNode = { id: string; handle: string; title: string; items?: { title?: string | null; url?: string | null }[] | null };
const menuUrls = (m: MenuNode | undefined): unknown[] => (m && Array.isArray(m.items) ? m.items.map((x) => x?.url ?? "") : []);

async function readPolicies(cred: ShopifyCred): Promise<PolicyNode[]> {
  const d = await shopifyGraphQL<{ shop?: { shopPolicies?: PolicyNode[] } }>(cred, `query { shop { shopPolicies { id type body url } } }`);
  return d.shop?.shopPolicies ?? [];
}
async function readPages(cred: ShopifyCred): Promise<PageNode[]> {
  const pages = KIT_ITEMS.filter((it) => it.kind === "page");
  // handle là hằng số trong code (chữ thường + gạch nối) → nhúng thẳng vào query an toàn.
  const parts = pages.map((it, i) => `p${i}: pages(first: 10, query: "handle:${it.handle}") { nodes { id handle title } }`);
  const d = await shopifyGraphQL<Record<string, { nodes?: PageNode[] }>>(cred, `query { ${parts.join(" ")} }`);
  const out: PageNode[] = [];
  for (let i = 0; i < pages.length; i++) {
    const nodes = d[`p${i}`]?.nodes ?? [];
    // Bộ lọc handle của Shopify có thể khớp gần đúng → chỉ nhận node trùng handle TUYỆT ĐỐI.
    for (let j = 0; j < nodes.length; j++) if (nodes[j].handle === pages[i].handle) out.push(nodes[j]);
  }
  return out;
}
async function readMenus(cred: ShopifyCred): Promise<MenuNode[]> {
  // v764 · kèm link cấp 1 của từng menu: để biết menu đã đúng bộ mẫu chưa và menu đầu trang còn mặc định không.
  // Phiên bản API nào từ chối trường items thì đọc lại không kèm (coi như không biết link → không tự thay gì).
  try {
    const d = await shopifyGraphQL<{ menus?: { nodes?: MenuNode[] } }>(cred, `query { menus(first: 100) { nodes { id handle title items { title url } } } }`);
    return d.menus?.nodes ?? [];
  } catch {
    const d = await shopifyGraphQL<{ menus?: { nodes?: MenuNode[] } }>(cred, `query { menus(first: 100) { nodes { id handle title } } }`);
    return d.menus?.nodes ?? [];
  }
}

// Webhook đơn hàng đã trỏ về FUSION chưa (khớp cách /api/shopify/register-webhooks đăng ký).
async function readWebhookOk(cred: ShopifyCred): Promise<boolean> {
  const r = await shopifyApi(cred, "webhooks.json?limit=250");
  const hooks = (r.webhooks ?? []) as { topic?: string; address?: string }[];
  return hooks.some((w) => String(w.topic) === "orders/create" && /\/api\/webhooks\/shopify\/?$/.test(String(w.address ?? "")));
}
// Tên theme đang live. Cần scope read_themes — app không có thì ném lỗi, caller coi như "không biết".
async function readMainTheme(cred: ShopifyCred): Promise<string> {
  const d = await shopifyGraphQL<{ themes?: { nodes?: { name?: string }[] } }>(cred, `query { themes(first: 1, roles: [MAIN]) { nodes { name } } }`);
  return String(d.themes?.nodes?.[0]?.name ?? "");
}

/** Trạng thái hiện tại trên Shopify của 8 mục + 2 menu. Mỗi phần tự bắt lỗi riêng (thiếu scope phần nào báo phần đó). */
export async function readKitLive(cred: ShopifyCred): Promise<KitLive> {
  const live: KitLive = { shop: null, scopes: null, missingScopes: [], items: [], webhookOk: null, mainTheme: null, errors: [] };
  const [shopR, scopesR, polR, pageR, menuR, hookR, themeR] = await Promise.all([
    shopifyApi(cred, "shop.json").then((r) => ({ ok: true as const, v: r }), (e) => ({ ok: false as const, e })),
    shopifyGrantedScopes(cred).then((v) => ({ ok: true as const, v }), (e) => ({ ok: false as const, e })),
    readPolicies(cred).then((v) => ({ ok: true as const, v }), (e) => ({ ok: false as const, e })),
    readPages(cred).then((v) => ({ ok: true as const, v }), (e) => ({ ok: false as const, e })),
    readMenus(cred).then((v) => ({ ok: true as const, v }), (e) => ({ ok: false as const, e })),
    readWebhookOk(cred).then((v) => ({ ok: true as const, v }), (e) => ({ ok: false as const, e })),
    readMainTheme(cred).then((v) => ({ ok: true as const, v }), (e) => ({ ok: false as const, e })),
  ]);
  if (hookR.ok) live.webhookOk = hookR.v;
  if (themeR.ok && themeR.v) live.mainTheme = themeR.v;   // lỗi (thiếu read_themes) → để null, KHÔNG báo đỏ
  if (shopR.ok) {
    const s = (shopR.v.shop ?? {}) as Record<string, unknown>;
    live.shop = {
      name: String(s.name ?? ""), domain: String(s.domain ?? ""), email: String(s.customer_email ?? ""),
      myshopifyDomain: String(s.myshopify_domain ?? ""),
      passwordEnabled: typeof s.password_enabled === "boolean" ? s.password_enabled : null,
      plan: String(s.plan_display_name ?? s.plan_name ?? ""),
    };
  } else live.errors.push("Shop: " + short(shopR.e));
  if (scopesR.ok && scopesR.v.length) {
    live.scopes = scopesR.v;
    for (let i = 0; i < SCOPE_NEEDS.length; i++) {
      const n = SCOPE_NEEDS[i];
      if (!n.any.some((x) => scopesR.v.indexOf(x) >= 0)) live.missingScopes.push(n.add);
    }
  }
  if (!polR.ok) live.errors.push("Policies: " + short(polR.e));
  if (!pageR.ok) live.errors.push("Pages: " + short(pageR.e));
  if (!menuR.ok) live.errors.push("Menus: " + short(menuR.e));
  for (let i = 0; i < KIT_ITEMS.length; i++) {
    const it = KIT_ITEMS[i];
    if (it.kind === "policy") {
      const p = polR.ok ? polR.v.filter((x) => x.type === it.policyType)[0] : undefined;
      const chars = p ? textLen(p.body) : 0;
      live.items.push({ key: it.key, exists: chars > 0, id: p?.id ?? null, chars, url: p?.url ?? null });
    } else {
      const p = pageR.ok ? pageR.v.filter((x) => x.handle === it.handle)[0] : undefined;
      live.items.push({ key: it.key, exists: !!p, id: p?.id ?? null, chars: 0, url: null });
    }
  }
  for (let i = 0; i < KIT_MENUS.length; i++) {
    const mn = KIT_MENUS[i];
    const m = menuR.ok ? menuR.v.filter((x) => x.handle === mn.handle)[0] : undefined;
    const known = !!m && Array.isArray(m.items);            // đọc được link của menu
    const upToDate = known && menuUpToDate(mn, menuUrls(m));
    live.items.push({
      key: mn.key, exists: !!m, id: m?.id ?? null, chars: 0, url: null,
      stale: known && !upToDate,
      replaceable: known && (upToDate || (mn.handle === "main-menu" && isDefaultMainMenu(menuUrls(m)))),
    });
  }
  return live;
}

type UserErr = { field?: string[] | null; message?: string | null };
function throwUserErrors(what: string, errs: UserErr[] | undefined | null): void {
  if (errs && errs.length) throw new Error(`${what}: ` + errs.map((e) => String(e.message ?? "")).join("; ").slice(0, 240));
}

export type KitResult = { key: string; label: string; status: "written" | "skipped" | "error"; detail: string };

/**
 * Publish các mục đã chọn lên store. Thứ tự: policy → page → menu (menu trỏ vào 2 loại trên).
 * overwrite=false: mục nào store ĐÃ CÓ nội dung thì bỏ qua (không bao giờ đè âm thầm).
 * Trả kết quả từng mục; không ném lỗi cho 1 mục hỏng (mục khác vẫn chạy).
 */
export async function applyKit(
  cred: ShopifyCred, kit: KitDef, profile: KitProfile, keys: string[], overwrite: boolean, ownKeys: string[] = [],
): Promise<KitResult[]> {
  const vars = kitVars(profile);
  const results: KitResult[] = [];
  const want = (k: string) => keys.indexOf(k) >= 0;
  // v750 · được thay nội dung đang có khi: người dùng bật ghi đè, HOẶC mục đó do chính FUSION publish trước đây.
  const mayReplace = (k: string) => overwrite || ownKeys.indexOf(k) >= 0;

  const policyItems = KIT_ITEMS.filter((it) => it.kind === "policy" && want(it.key));
  if (policyItems.length) {
    let current: PolicyNode[] | null = null;
    let readErr = "";
    try { current = await readPolicies(cred); } catch (e) { readErr = short(e); }
    for (let i = 0; i < policyItems.length; i++) {
      const it = policyItems[i];
      try {
        if (!current) throw new Error("cannot read current policies — " + readErr);
        const cur = current.filter((x) => x.type === it.policyType)[0];
        if (cur && textLen(cur.body) > 0 && !mayReplace(it.key)) { results.push({ key: it.key, label: it.label, status: "skipped", detail: "store already has this policy" }); continue; }
        const r = renderKitText(kit.items[it.key].body, vars);
        if (r.missing.length) throw new Error("template has empty placeholders: " + r.missing.join(", "));
        const d = await shopifyGraphQL<{ shopPolicyUpdate?: { userErrors?: UserErr[] } }>(cred,
          `mutation($shopPolicy: ShopPolicyInput!) { shopPolicyUpdate(shopPolicy: $shopPolicy) { shopPolicy { id } userErrors { field message } } }`,
          { shopPolicy: { type: it.policyType, body: r.html } });
        throwUserErrors("shopPolicyUpdate", d.shopPolicyUpdate?.userErrors);
        results.push({ key: it.key, label: it.label, status: "written", detail: it.path });
      } catch (e) { results.push({ key: it.key, label: it.label, status: "error", detail: short(e) }); }
    }
  }

  const pageItems = KIT_ITEMS.filter((it) => it.kind === "page" && want(it.key));
  if (pageItems.length) {
    let current: PageNode[] | null = null;
    let readErr = "";
    try { current = await readPages(cred); } catch (e) { readErr = short(e); }
    for (let i = 0; i < pageItems.length; i++) {
      const it = pageItems[i];
      try {
        if (!current) throw new Error("cannot read current pages — " + readErr);
        const cur = current.filter((x) => x.handle === it.handle)[0];
        if (cur && !mayReplace(it.key)) { results.push({ key: it.key, label: it.label, status: "skipped", detail: "store already has this page" }); continue; }
        const r = renderKitText(kit.items[it.key].body, vars);
        if (r.missing.length) throw new Error("template has empty placeholders: " + r.missing.join(", "));
        const title = kit.items[it.key].title;
        if (cur) {
          const d = await shopifyGraphQL<{ pageUpdate?: { userErrors?: UserErr[] } }>(cred,
            `mutation($id: ID!, $page: PageUpdateInput!) { pageUpdate(id: $id, page: $page) { page { id } userErrors { field message } } }`,
            { id: cur.id, page: { title, body: r.html } });
          throwUserErrors("pageUpdate", d.pageUpdate?.userErrors);
        } else {
          const page: Record<string, unknown> = { title, handle: it.handle, body: r.html, isPublished: true };
          if (it.templateSuffix) page.templateSuffix = it.templateSuffix;
          const d = await shopifyGraphQL<{ pageCreate?: { userErrors?: UserErr[] } }>(cred,
            `mutation($page: PageCreateInput!) { pageCreate(page: $page) { page { id } userErrors { field message } } }`,
            { page });
          throwUserErrors("pageCreate", d.pageCreate?.userErrors);
        }
        results.push({ key: it.key, label: it.label, status: "written", detail: it.path });
      } catch (e) { results.push({ key: it.key, label: it.label, status: "error", detail: short(e) }); }
    }
  }

  // v764 · menu được xử lý khi: (1) người dùng tick nó, HOẶC (2) một trang / policy NẰM TRONG menu vừa được publish ở lần
  // này — khi đó menu tự làm mới để có link (trước đây publish trang Track Your Order xong footer vẫn không có link vì
  // menu "Information" đã tồn tại nên không được tick mặc định). Trường hợp (2) chỉ ghi khi được phép mà không cần bật
  // ghi đè; không được phép thì lặng lẽ bỏ qua (không báo "skipped" cho thứ người dùng không chọn).
  const justWritten = (k: string) => results.some((r) => r.key === k && r.status === "written");
  const implicit = (m: KitMenuDef) => !want(m.key) && m.items.some((k) => justWritten(k));
  const menuDefs = KIT_MENUS.filter((m) => want(m.key) || implicit(m));
  if (menuDefs.length) {
    let current: MenuNode[] | null = null;
    let readErr = "";
    try { current = await readMenus(cred); } catch (e) { readErr = short(e); }
    for (let i = 0; i < menuDefs.length; i++) {
      const mn = menuDefs[i];
      const label = kitMenuLabel(mn);
      const quiet = implicit(mn);
      try {
        if (!current) throw new Error("cannot read current menus — " + readErr);
        const cur = current.filter((x) => x.handle === mn.handle)[0];
        const known = !!cur && Array.isArray(cur.items);
        const same = known && menuUpToDate(mn, menuUrls(cur));
        // Menu đầu trang: thay được khi còn là bản mặc định của Shopify (Home / Catalog / Contact) hoặc đã đúng sẵn.
        const free = known && (same || (mn.handle === "main-menu" && isDefaultMainMenu(menuUrls(cur))));
        // Menu KHÔNG được tick (tự kéo theo trang) chỉ được ghi khi FUSION từng publish nó hoặc nó "free" — công tắc ghi đè
        // của người dùng KHÔNG áp cho menu họ không chọn (bật ghi đè để thay một policy không được phép kéo theo việc thay menu tự dựng).
        const allowed = quiet ? (ownKeys.indexOf(mn.key) >= 0 || free) : (mayReplace(mn.key) || free);
        if (cur && !allowed) {
          if (!quiet) results.push({ key: mn.key, label, status: "skipped", detail: mn.handle === "main-menu" ? "the store has its own main menu — tick Allow replacing to replace it" : "store already has this menu" });
          continue;
        }
        if (cur && same) { results.push({ key: mn.key, label, status: "written", detail: `handle ${mn.handle} — already has these links` }); continue; }
        // Link kiểu HTTP + đường dẫn tương đối: không phụ thuộc id của policy/page, đổi domain vẫn đúng.
        const items = (mn.lead ?? []).map((l) => ({ title: l.title, type: "HTTP", url: l.url })).concat(mn.items.map((k) => {
          const def = KIT_ITEMS.filter((x) => x.key === k)[0];
          return { title: kit.items[k].title, type: "HTTP", url: def.path };
        }));
        if (cur) {
          // menuUpdate: item gửi KHÔNG kèm id = tạo mới; item cũ không gửi lại = xoá → thay trọn danh sách.
          const d = await shopifyGraphQL<{ menuUpdate?: { userErrors?: UserErr[] } }>(cred,
            `mutation($id: ID!, $title: String!, $items: [MenuItemUpdateInput!]!) { menuUpdate(id: $id, title: $title, items: $items) { menu { id } userErrors { field message } } }`,
            // Menu đầu trang giữ nguyên tên đang có (Shopify đặt "Main menu"); menu footer của FUSION dùng tên trong bộ mẫu.
            { id: cur.id, title: mn.handle === "main-menu" && cur.title ? cur.title : mn.title, items });
          throwUserErrors("menuUpdate", d.menuUpdate?.userErrors);
        } else {
          const d = await shopifyGraphQL<{ menuCreate?: { userErrors?: UserErr[] } }>(cred,
            `mutation($title: String!, $handle: String!, $items: [MenuItemCreateInput!]!) { menuCreate(title: $title, handle: $handle, items: $items) { menu { id } userErrors { field message } } }`,
            { title: mn.title, handle: mn.handle, items });
          throwUserErrors("menuCreate", d.menuCreate?.userErrors);
        }
        results.push({ key: mn.key, label, status: "written", detail: `handle ${mn.handle}` });
      } catch (e) { results.push({ key: mn.key, label, status: "error", detail: short(e) }); }
    }
  }
  return results;
}
