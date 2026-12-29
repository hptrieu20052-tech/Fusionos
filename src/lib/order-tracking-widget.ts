// v759 · Mã JavaScript của ô "Track Your Order" chạy trên storefront (phục vụ tại /api/public/order-tracking/widget.js).
// Để NGUYÊN ở một chỗ trong FUSION: sửa ở đây là mọi store đổi theo, không phải dán lại theme hay publish lại trang.
// Viết ES5 thuần, không phụ thuộc theme. Mọi chữ lấy từ server đều gán bằng textContent (không innerHTML).
export const ORDER_TRACKING_WIDGET_JS = `(function () {
  if (window.__fusionOrderTracking) return;
  window.__fusionOrderTracking = true;
  var me = document.currentScript;
  var base = "";
  try { base = new URL(me && me.src ? me.src : "", location.href).origin; } catch (e) { base = ""; }
  if (!base || base === location.origin) base = "__FUSION_ORIGIN__";

  var STEPS = [["received", "Order received"], ["in_production", "In production"], ["shipped", "Shipped"], ["delivered", "Delivered"]];
  var HEAD = { received: "We have your order", in_production: "Your order is being made", shipped: "Your order is on its way", delivered: "Your order was delivered", cancelled: "This order was cancelled" };

  function el(tag, cls, text) { var n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined && text !== null) n.textContent = String(text); return n; }

  function css() {
    if (document.getElementById("fusion-track-css")) return;
    var s = document.createElement("style");
    s.id = "fusion-track-css";
    s.textContent = ""
      + ".fusion-track{max-width:640px;margin:16px 0 24px;font:inherit;color:inherit}"
      + ".fusion-track form{display:grid;grid-template-columns:1fr 1fr auto;gap:10px;align-items:end}"
      + ".fusion-track label{display:block;font-size:13px;font-weight:600;margin:0 0 6px}"
      + ".fusion-track input{width:100%;box-sizing:border-box;padding:11px 12px;border:1px solid rgba(0,0,0,.25);border-radius:10px;font:inherit;background:#fff;color:#111}"
      + ".fusion-track button{padding:12px 22px;border:0;border-radius:10px;font:inherit;font-weight:700;cursor:pointer;background:var(--color-primary-button-background,#111);color:var(--color-primary-button-text,#fff)}"
      + ".fusion-track button[disabled]{opacity:.6;cursor:default}"
      + ".fusion-track__msg{margin:14px 0 0;padding:11px 13px;border-radius:10px;background:rgba(0,0,0,.05);font-size:14px;line-height:1.5}"
      + ".fusion-track__msg--bad{background:#fdecea;color:#8a1c12}"
      + ".fusion-track__card{margin:16px 0 0;padding:16px 18px;border:1px solid rgba(0,0,0,.15);border-radius:12px}"
      + ".fusion-track__head{font-size:18px;font-weight:700;margin:0 0 4px}"
      + ".fusion-track__sub{font-size:13px;opacity:.75;margin:0 0 14px}"
      + ".fusion-track__steps{display:flex;gap:6px;list-style:none;margin:0 0 14px;padding:0}"
      + ".fusion-track__steps li{flex:1;font-size:12px;line-height:1.3;padding-top:8px;border-top:4px solid rgba(0,0,0,.12);opacity:.55}"
      + ".fusion-track__steps li.is-done{border-top-color:var(--color-primary-button-background,#111);opacity:1;font-weight:600}"
      + ".fusion-track__h{font-size:13px;font-weight:700;margin:14px 0 6px}"
      + ".fusion-track__list{margin:0;padding:0 0 0 18px;font-size:14px;line-height:1.6}"
      + ".fusion-track__ship{display:flex;flex-wrap:wrap;gap:8px 14px;align-items:center;font-size:14px;margin:0 0 6px}"
      + ".fusion-track__ship a{font-weight:700;text-decoration:underline;color:inherit}"
      + "@media (max-width:600px){.fusion-track form{grid-template-columns:1fr}.fusion-track__steps{flex-direction:column}}";
    document.head.appendChild(s);
  }

  function mount() {
    var host = document.getElementById("fusion-order-tracking");
    if (!host) {
      if (!/\\/pages\\/track-your-order\\/?$/.test(location.pathname)) return;
      var main = document.querySelector("main .rte") || document.querySelector("main .page-content") || document.querySelector("main") || document.body;
      host = el("div"); host.id = "fusion-order-tracking"; main.appendChild(host);
    }
    if (host.getAttribute("data-fusion-ready")) return;
    host.setAttribute("data-fusion-ready", "1");
    css();
    while (host.firstChild) host.removeChild(host.firstChild);
    var wrap = el("div", "fusion-track");
    var form = el("form"); form.setAttribute("novalidate", "novalidate");
    function field(id, label, ph, mode) {
      var d = el("div"); var l = el("label", "", label); l.setAttribute("for", id);
      var i = el("input"); i.id = id; i.type = "text"; i.placeholder = ph; i.setAttribute("autocomplete", "off"); if (mode) i.setAttribute("inputmode", mode);
      d.appendChild(l); d.appendChild(i); form.appendChild(d); return i;
    }
    var order = field("fusion-track-order", "Order number", "#1001", "numeric");
    var zip = field("fusion-track-zip", "ZIP / postal code", "Shipping address ZIP", "");
    var btn = el("button", "", "Track"); btn.type = "submit"; form.appendChild(btn);
    var out = el("div"); out.setAttribute("aria-live", "polite");
    wrap.appendChild(form); wrap.appendChild(out); host.appendChild(wrap);

    function say(text, bad) { while (out.firstChild) out.removeChild(out.firstChild); out.appendChild(el("p", "fusion-track__msg" + (bad ? " fusion-track__msg--bad" : ""), text)); }
    function show(o) {
      while (out.firstChild) out.removeChild(out.firstChild);
      var card = el("div", "fusion-track__card");
      card.appendChild(el("p", "fusion-track__head", HEAD[o.status] || HEAD.received));
      card.appendChild(el("p", "fusion-track__sub", "Order #" + o.number + (o.placedOn ? " · placed " + o.placedOn : "")));
      if (o.status !== "cancelled") {
        var ul = el("ul", "fusion-track__steps"); var reached = true;
        for (var i = 0; i < STEPS.length; i++) {
          var li = el("li", reached ? "is-done" : "", STEPS[i][1]); ul.appendChild(li);
          if (STEPS[i][0] === o.status) reached = false;
        }
        card.appendChild(ul);
      }
      var ships = o.shipments || [];
      if (ships.length) {
        card.appendChild(el("p", "fusion-track__h", ships.length > 1 ? "Packages" : "Tracking"));
        for (var s = 0; s < ships.length; s++) {
          var row = el("p", "fusion-track__ship");
          row.appendChild(el("span", "", (ships[s].carrier ? ships[s].carrier + " " : "") + ships[s].number));
          var a = el("a", "", "Track package"); a.href = ships[s].url; a.target = "_blank"; a.rel = "noopener noreferrer";
          row.appendChild(a); card.appendChild(row);
        }
      } else if (o.status === "received" || o.status === "in_production") {
        card.appendChild(el("p", "fusion-track__msg", "Every item is made to order. The tracking number shows here as soon as your order ships."));
      }
      var items = o.items || [];
      if (items.length) {
        card.appendChild(el("p", "fusion-track__h", "Items"));
        var ol = el("ul", "fusion-track__list");
        for (var k = 0; k < items.length; k++) ol.appendChild(el("li", "", (items[k].qty > 1 ? items[k].qty + " × " : "") + items[k].title));
        card.appendChild(ol);
      }
      out.appendChild(card);
    }
    function go() {
      var o = (order.value || "").replace(/\\D+/g, ""); var z = (zip.value || "").trim();
      if (o.length < 3 || z.length < 3) { say("Enter your order number and the ZIP / postal code of the shipping address.", true); return; }
      btn.disabled = true; btn.textContent = "Checking…";
      var shop = (window.Shopify && window.Shopify.shop) || location.hostname;
      var url = base + "/api/public/order-tracking?shop=" + encodeURIComponent(shop) + "&order=" + encodeURIComponent(o) + "&zip=" + encodeURIComponent(z);
      fetch(url, { method: "GET", credentials: "omit" }).then(function (r) { return r.json().then(function (j) { return { status: r.status, j: j }; }); }).then(function (x) {
        if (x.j && x.j.ok && x.j.order) show(x.j.order);
        else if (x.status === 429) say("Too many attempts. Please try again in a few minutes.", true);
        else if (x.j && x.j.error === "unavailable") say("Order tracking is not available right now. Please try again later.", true);
        else say("We could not find an order with that number and ZIP / postal code. Please check your confirmation email, or contact us.", true);
      }).catch(function () { say("Order tracking is not available right now. Please try again later.", true); })
        .then(function () { btn.disabled = false; btn.textContent = "Track"; });
    }
    form.addEventListener("submit", function (e) { e.preventDefault(); go(); });
    // Link có sẵn ?order=…&zip=… (support gửi cho khách) → điền và tra luôn.
    try {
      var qs = new URLSearchParams(location.search);
      if (qs.get("order")) order.value = qs.get("order");
      if (qs.get("zip")) zip.value = qs.get("zip");
      if (qs.get("order") && qs.get("zip")) go();
    } catch (e) { /* trình duyệt cũ */ }
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", mount); else mount();
})();`;

/** Mã widget với địa chỉ FUSION mặc định (dùng khi không suy ra được từ thẻ script). */
export function orderTrackingWidget(origin: string): string {
  const safe = /^https:\/\/[a-z0-9.-]+(:\d+)?$/i.test(origin) ? origin : "https://os.fusiondn.com";
  return ORDER_TRACKING_WIDGET_JS.replace("__FUSION_ORIGIN__", safe);
}
