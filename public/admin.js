(() => {
"use strict";

const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const inr = (n) => "₹" + Number(n || 0).toLocaleString("en-IN");
const PAY = ["Pending", "Paid", "Failed", "Refunded"];
const STAT = ["Order Placed", "Shipped", "Out for Delivery", "Cancelled"];

let token = "";
try { token = sessionStorage.getItem("yc_admin") || ""; } catch { /* ignore */ }
let timer = null, lastHash = "", lastCount = null, pending = null, photos = [], optionGroups = [], products = [], categories = [], allOrders = [];

function toast(msg) {
  const t = $("#toast"); t.textContent = msg; t.classList.add("on");
  clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove("on"), 2500);
}
async function api(path, opts = {}) {
  const r = await fetch("/api" + path, { ...opts, headers: { "content-type": "application/json", "x-token": token, ...(opts.headers || {}) } });
  let d = {};
  try { d = await r.json(); } catch { /* ignore */ }
  if (r.status === 401 && path !== "/admin/login") { logout(); throw new Error(d.error || "Please log in again"); }
  if (!r.ok) throw new Error(d.error || "Request failed");
  return d;
}

/* ---------- login / logout ---------- */
function showApp() {
  $("#login").hidden = true; $("#app").hidden = false;
  loadOrders(true); loadProducts(); loadSettings(); loadStats();
  clearInterval(timer); timer = setInterval(() => { loadOrders(false); loadStats(); }, 60000);
}
function setPasswordVisibility(show) {
  $("#pw").type = show ? "text" : "password";
  $("#togglePw").setAttribute("aria-pressed", String(show));
  $("#togglePw").setAttribute("aria-label", show ? "Hide password" : "Show password");
  $("#pwEyeOpen").hidden = show;
  $("#pwEyeClosed").hidden = !show;
}
function logout() {
  token = ""; try { sessionStorage.removeItem("yc_admin"); } catch { /* ignore */ }
  clearInterval(timer); lastHash = ""; lastCount = null;
  $("#app").hidden = true; $("#login").hidden = false; $("#pw").value = "";
  setPasswordVisibility(false);
}
$("#togglePw").addEventListener("click", () => setPasswordVisibility($("#pw").type === "password"));
$("#loginForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const btn = $("#loginBtn"); btn.disabled = true; $("#loginErr").textContent = "";
  try {
    const d = await api("/admin/login", { method: "POST", body: JSON.stringify({ password: $("#pw").value }) });
    token = d.token; try { sessionStorage.setItem("yc_admin", token); } catch { /* ignore */ }
    showApp();
  } catch (err) { $("#loginErr").textContent = err.message; }
  btn.disabled = false;
});
$("#logout").addEventListener("click", logout);

/* ---------- tabs ---------- */
document.querySelectorAll(".tab").forEach((b) => b.addEventListener("click", () => {
  document.querySelectorAll(".tab").forEach((x) => x.classList.toggle("on", x === b));
  for (const t of ["orders", "products", "settings"]) $("#tab-" + t).hidden = t !== b.dataset.tab;
}));

/* ---------- orders ---------- */
const opts = (list, cur) => list.map((x) => `<option${x === cur ? " selected" : ""}>${esc(x)}</option>`).join("");
function methodLabel(m) {
  if (m === "cod") return "Cash on Delivery";
  if (m === "upi_on_delivery") return "UPI on Delivery";
  if (m === "upi_scanner") return "UPI QR Scanner";
  if (m === "razorpay") return "Razorpay";
  return m || "UPI";
}
function renderOrders(orders) {
  allOrders = orders;
  const search = ($("#orderSearch")?.value || "").trim().toLowerCase();
  const method = $("#methodFilter")?.value || "";
  const pay = $("#paymentFilter")?.value || "";
  const stat = $("#orderFilter")?.value || "";

  const visible = orders.filter((o) => {
    const hay = `${o.orderNo} ${o.customer.name} ${o.customer.phone} ${o.customer.email}`.toLowerCase();
    if (search && !hay.includes(search)) return false;
    if (method && o.paymentMethod !== method) return false;
    if (pay && o.paymentStatus !== pay) return false;
    if (stat && o.orderStatus !== stat) return false;
    return true;
  }).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));

  const unpaid = orders.filter((o) => (o.paymentStatus === "Pending" || o.paymentStatus === "Failed") && o.orderStatus !== "Cancelled").length;
  const badge = $("#unpaid"); badge.hidden = !unpaid; badge.textContent = unpaid;
  $("#ordersInfo").innerHTML = `${visible.length} shown · ${orders.length} total · <strong>${unpaid} pending/failed</strong> · auto-refreshes every 15s`;
  if (!visible.length) { $("#ordersWrap").innerHTML = `<p class="muted" style="padding:1rem">No matching orders.</p>`; return; }

  $("#ordersWrap").innerHTML = `<table><thead><tr><th>Order</th><th>Date</th><th>Customer</th><th>Address</th><th>Items</th><th>Total &amp; Method</th><th>Payment</th><th>Status &amp; Tracking</th><th>Actions</th></tr></thead><tbody>${visible.map((o) => {
    const phone = /^\d{10}$/.test(o.customer.phone) ? `91${o.customer.phone}` : o.customer.phone;
    const waText = [
      `Hi ${o.customer.name}, your YARNICORN order ${o.orderNo} is now ${o.orderStatus}.`,
      o.deliveryCode ? `6-Digit Delivery Code: ${o.deliveryCode}` : "",
      o.trackingId ? `India Post Tracking: ${o.trackingId}` : "",
    ].filter(Boolean).join("\n");
    const wa = `https://wa.me/${phone}?text=${encodeURIComponent(waText)}`;
    const history = (o.history || []).map((h) => `${esc(h.what)} — ${esc(h.who)} — ${esc(new Date(h.at).toLocaleString("en-IN"))}`).join("<br>");
    const destination = [o.customer.address, o.customer.locality, o.customer.district, o.customer.state].filter(Boolean).join(", ");
    const itemText = o.items.map((i) => {
      const options = Object.entries(i.options || (i.color ? { Colour: i.color } : {})).map(([name, value]) => `${esc(name)}: ${esc(value)}`).join(" · ");
      return `<div><strong>${esc(i.name)} × ${i.qty}</strong> · ${inr(i.price || 0)}${options ? `<br><small>${options}</small>` : ""}${i.note ? `<br><small>Note: ${esc(i.note)}</small>` : ""}</div>`;
    }).join("");
    const canCollect = (o.paymentMethod === "cod" || o.paymentMethod === "upi_on_delivery" || o.paymentMethod === "upi_scanner") && o.paymentStatus !== "Paid" && o.orderStatus !== "Cancelled";

    const sh = o.shipment || {};
    const showShip = o.orderStatus === "Shipped";
    const emailBadge = o.lastTrackingEmailStatus
      ? `<br><span class="email-badge" title="${o.lastTrackingEmailSentAt ? esc(new Date(o.lastTrackingEmailSentAt).toLocaleString("en-IN")) : ""}">✉ Email sent: ${esc(o.lastTrackingEmailStatus)}</span>`
      : "";

    return `<tr data-no="${esc(o.orderNo)}">
      <td data-label="Order" class="nowrap"><strong>${esc(o.orderNo)}</strong>${o.deliveryCode ? `<br><small>Code: <strong style="color:var(--accent);letter-spacing:1px">${esc(o.deliveryCode)}</strong></small>` : ""}${emailBadge}${o.needsAttention ? '<br><span class="attention">Check stock</span>' : ""}${o.razorpayPaymentId ? `<br><small class="muted">Ref: ${esc(o.razorpayPaymentId)}</small>` : ""}${history ? `<details><summary>History</summary><small>${history}</small></details>` : ""}</td>
      <td data-label="Date" class="nowrap">${esc(new Date(o.createdAt).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" }))}</td>
      <td data-label="Customer"><strong>${esc(o.customer.name)}</strong><br><a href="tel:${esc(o.customer.phone)}">${esc(o.customer.phone)}</a><br><small>${esc(o.customer.email)}</small></td>
      <td data-label="Address" style="min-width:180px">${esc(destination)} - ${esc(o.customer.pin)}${o.customer.notes ? `<br><small class="muted">Notes: ${esc(o.customer.notes)}</small>` : ""}</td>
      <td data-label="Items" style="min-width:170px">${itemText}${o.giftWrap ? `<br><small class="ok">🎁 Gift Wrap (+${inr(o.giftWrapCharge || 49)})${o.giftNote ? `: "${esc(o.giftNote)}"` : ""}</small>` : ""}</td>
      <td data-label="Total" class="nowrap"><strong>${inr(o.total)}</strong><br><small>${esc(methodLabel(o.paymentMethod))}</small>${o.utr ? `<br><small class="ok">UTR: ${esc(o.utr)}</small>` : ""}<br><small>${o.delivery ? inr(o.delivery) + " delivery" : "Free delivery"}</small></td>
      <td data-label="Payment"><select data-k="paymentStatus" aria-label="Payment status for ${esc(o.orderNo)}">${opts(PAY, o.paymentStatus)}</select>${canCollect ? `<br><button type="button" class="btn small primary" style="margin-top:.3rem" data-collect="${esc(o.orderNo)}">${o.paymentMethod === "upi_scanner" ? "Mark Paid" : "Mark Collected"}</button>` : ""}</td>
      <td data-label="Status">
        <select data-k="orderStatus" aria-label="Order status for ${esc(o.orderNo)}">${opts(STAT, (o.orderStatus === "Confirmed" || o.orderStatus === "Placed") ? "Order Placed" : o.orderStatus)}</select>
        ${sh.courierName || sh.trackingNumber ? `<div class="muted" style="font-size:.76rem;margin-top:.25rem">🚚 ${esc(sh.courierName || "Courier")}${sh.trackingNumber ? ` · <code>${esc(sh.trackingNumber)}</code>` : ""}${sh.trackingUrl ? ` · <a href="${esc(sh.trackingUrl)}" target="_blank" rel="noopener">Link</a>` : ""}</div>` : ""}
        <div class="ship-box" data-ship-box ${showShip ? "" : "hidden"}>
          <input data-ship-courier placeholder="DTDC, India Post, Delhivery..." maxlength="80" value="${esc(sh.courierName || "")}" aria-label="Courier Name">
          <input data-ship-number placeholder="Tracking ID / AWB (optional)" maxlength="80" value="${esc(sh.trackingNumber || o.trackingId || "")}" aria-label="Tracking Number">
          <input data-ship-url type="url" placeholder="https://... (optional)" maxlength="500" value="${esc(sh.trackingUrl || "")}" aria-label="Courier Tracking URL">
          <button type="button" class="btn small primary" data-ship-save="${esc(o.orderNo)}">Save &amp; Email Customer</button>
        </div>
      </td>
      <td data-label="Actions" class="nowrap"><button type="button" class="btn small ghost" data-print="${esc(o.orderNo)}">Print Bill</button> <a class="btn small wa" href="${esc(wa)}" target="_blank" rel="noopener">WhatsApp</a> <button type="button" class="btn small ghost" style="color:var(--danger)" data-del-order="${esc(o.orderNo)}">Delete</button></td>
    </tr>`;
  }).join("")}</tbody></table>`;
}

async function loadOrders(force) {
  try {
    const { orders } = await api("/admin/orders");
    const hash = JSON.stringify(orders);
    if (hash === lastHash && !force) return;
    if (lastCount !== null && orders.length > lastCount) toast("🎉 New order received!");
    lastCount = orders.length;
    if (!force && $("#ordersWrap").contains(document.activeElement)) { pending = orders; return; }
    lastHash = hash; pending = null; renderOrders(orders);
  } catch (err) {
    if (!token) return;
    $("#ordersInfo").textContent = "Could not refresh orders: " + err.message;
  }
}
$("#ordersWrap").addEventListener("focusout", () => setTimeout(() => {
  if (pending && !$("#ordersWrap").contains(document.activeElement)) { lastHash = JSON.stringify(pending); renderOrders(pending); pending = null; }
}, 150));
$("#ordersWrap").addEventListener("change", async (e) => {
  const sel = e.target.closest("select[data-k]"); if (!sel) return;
  const tr = sel.closest("tr");
  const no = tr.dataset.no;
  if (sel.dataset.k === "orderStatus" && sel.value === "Shipped") {
    const box = tr.querySelector("[data-ship-box]");
    if (box) {
      box.hidden = false;
      box.querySelector("[data-ship-courier]")?.focus();
      toast("Enter courier details and click Save & Email Customer");
      return;
    }
  }
  sel.disabled = true;
  try {
    const payload = sel.dataset.k === "orderStatus" ? { status: sel.value } : { [sel.dataset.k]: sel.value };
    await api(`/admin/orders/${encodeURIComponent(no)}`, { method: "PATCH", body: JSON.stringify(payload) });
    toast(sel.dataset.k === "orderStatus" && ["Order Placed", "Shipped", "Out for Delivery", "Delivered"].includes(sel.value)
      ? `Status updated to ${sel.value} & tracking email sent`
      : "Order updated");
    loadProducts();
  } catch (err) { toast(err.message); }
  sel.disabled = false;
  loadOrders(true); loadStats();
});
$("#ordersWrap").addEventListener("click", async (e) => {
  const shipBtn = e.target.closest("[data-ship-save]");
  if (shipBtn) {
    const tr = shipBtn.closest("tr");
    const no = shipBtn.dataset.shipSave;
    const status = tr?.querySelector('select[data-k="orderStatus"]')?.value || "Shipped";
    const courierName = tr?.querySelector("[data-ship-courier]")?.value.trim() || "";
    const trackingNumber = tr?.querySelector("[data-ship-number]")?.value.trim() || "";
    const trackingUrl = tr?.querySelector("[data-ship-url]")?.value.trim() || "";
    shipBtn.disabled = true;
    try {
      await api(`/admin/orders/${encodeURIComponent(no)}`, {
        method: "PATCH",
        body: JSON.stringify({ status, courierName, trackingNumber, trackingUrl }),
      });
      toast("Shipment saved & tracking email sent");
      loadOrders(true); loadStats();
    } catch (err) { toast(err.message); shipBtn.disabled = false; }
    return;
  }
  const collectBtn = e.target.closest("[data-collect]");
  if (collectBtn) {
    collectBtn.disabled = true;
    try {
      await api("/admin/order", { method: "POST", body: JSON.stringify({ orderNo: collectBtn.dataset.collect, paymentStatus: "Paid" }) });
      toast("Payment marked as Paid");
      loadOrders(true); loadStats();
    } catch (err) { toast(err.message); collectBtn.disabled = false; }
    return;
  }
  const delOrderBtn = e.target.closest("[data-del-order]");
  if (delOrderBtn) {
    const no = delOrderBtn.dataset.delOrder;
    if (!confirm(`Delete order ${no}? This cannot be undone.`)) return;
    delOrderBtn.disabled = true;
    try {
      await api("/admin/order?orderNo=" + encodeURIComponent(no), { method: "DELETE" });
      toast("Order deleted");
      loadOrders(true); loadStats(); loadProducts();
    } catch (err) { toast(err.message); delOrderBtn.disabled = false; }
    return;
  }
  const b = e.target.closest("[data-print]"); if (!b) return;
  const o = allOrders.find((x) => x.orderNo === b.dataset.print); if (!o) return;
  const w = window.open("", "_blank", "width=760,height=900"); if (!w) return;
  const destination = [o.customer.address, o.customer.locality, o.customer.district, o.customer.state].filter(Boolean).join(", ");
  w.document.write(`<!doctype html><html><head><title>YARNICORN Bill ${esc(o.orderNo)}</title><style>body{font-family:'Segoe UI',Arial,sans-serif;padding:24px;background:#f7dce3;color:#50333e}.sheet{max-width:720px;margin:0 auto;background:#fff8f5;border:2px dashed #eab7c5;border-radius:22px;overflow:hidden;box-shadow:0 10px 30px rgba(80,51,62,.12)}.hdr{background:linear-gradient(135deg,#a64d69,#8c3b55);color:#fff8f5;padding:22px 26px;display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:12px}.hdr h1{margin:0;font-size:26px;letter-spacing:.06em}.hdr small{display:block;opacity:.9;font-size:12px;margin-top:2px}.badge{background:rgba(255,248,245,.18);border:1px solid rgba(255,248,245,.45);padding:6px 14px;border-radius:999px;font-weight:700;font-size:13px}.body{padding:22px 26px}.meta{display:grid;grid-template-columns:1fr 1fr;gap:12px;background:#f7dce3;border:1.5px dashed #eab7c5;border-radius:14px;padding:14px 16px;margin-bottom:16px;font-size:14px}.code-box{background:#fff0f4;border:2px dashed #a64d69;border-radius:14px;padding:12px;text-align:center;margin-bottom:16px}.code-val{font-size:26px;font-weight:800;letter-spacing:6px;color:#a64d69;margin-top:2px}.box{background:#fff;border:1.5px dashed #eab7c5;border-radius:14px;padding:14px 16px;margin-bottom:16px;font-size:14px}table{width:100%;border-collapse:collapse;margin-bottom:16px;background:#fff;border-radius:12px;overflow:hidden}th{background:#a64d69;color:#fff8f5;padding:10px 12px;text-align:left;font-size:13px}td{border-bottom:1px dashed #eab7c5;padding:10px 12px;font-size:14px}tr:nth-child(even) td{background:#fff8f5}.totals-wrap{display:flex;justify-content:flex-end}.totals{min-width:250px;background:#fff;border:1.5px dashed #eab7c5;border-radius:14px;overflow:hidden}.totals div{display:flex;justify-content:space-between;padding:8px 14px;font-size:14px;border-bottom:1px dashed #f3d7df}.totals .grand{background:#a64d69;color:#fff8f5;font-weight:800;font-size:16px;border:0}.foot{text-align:center;font-size:12px;color:#7a5663;margin:18px 0 8px}.actions{text-align:center;margin-top:14px}.btn{background:#a64d69;color:#fff;border:0;border-radius:999px;padding:10px 24px;font-size:14px;font-weight:700;cursor:pointer}@media print{body{background:#fff;padding:0}.sheet{box-shadow:none}.actions{display:none}}</style></head><body><div class="sheet"><div class="hdr"><div><h1>🧶 YARNICORN</h1><small>Handmade Crochet Gifts · Made with Love in India</small></div><div class="badge">ORDER BILL · ${esc(o.orderNo)}</div></div><div class="body"><div class="meta"><div><strong>Order No:</strong> ${esc(o.orderNo)}<br><strong>Date:</strong> ${esc(new Date(o.createdAt).toLocaleString("en-IN"))}<br><strong>Status:</strong> ${esc(o.orderStatus)}</div><div><strong>Payment:</strong> ${esc(methodLabel(o.paymentMethod))} (${esc(o.paymentStatus)})<br>${o.utr ? `<strong>UTR:</strong> ${esc(o.utr)}<br>` : ""}${o.trackingId ? `<strong>India Post ID:</strong> ${esc(o.trackingId)}` : ""}</div></div>${o.deliveryCode ? `<div class="code-box"><div style="font-size:11px;font-weight:800;color:#7a5663;letter-spacing:1px">6-DIGIT DELIVERY VERIFICATION CODE</div><div class="code-val">${esc(o.deliveryCode)}</div></div>` : ""}<div class="box"><strong style="color:#a64d69">DELIVER TO</strong><br>${esc(o.customer.name)} · ${esc(o.customer.phone)}${o.customer.email ? ` · ${esc(o.customer.email)}` : ""}<br>${esc(destination)} - ${esc(o.customer.pin)}${o.customer.notes ? `<br><em>Customer Note: ${esc(o.customer.notes)}</em>` : ""}</div><table><thead><tr><th>Item</th><th>Options</th><th>Qty</th><th>Price</th><th>Amount</th></tr></thead><tbody>${o.items.map((i) => `<tr><td><strong>${esc(i.name)}</strong>${i.note ? `<br><small>Note: ${esc(i.note)}</small>` : ""}</td><td>${esc(Object.entries(i.options || {}).map(([k, v]) => `${k}: ${v}`).join(", ") || "—")}</td><td>${i.qty}</td><td>${inr(i.price || 0)}</td><td><strong>${inr((i.price || 0) * i.qty)}</strong></td></tr>`).join("")}</tbody></table><div class="totals-wrap"><div class="totals"><div><span>Subtotal</span><span>${inr(o.subtotal)}</span></div>${o.giftWrapCharge ? `<div><span>Gift Wrap &amp; Note</span><span>${inr(o.giftWrapCharge)}</span></div>` : ""}<div><span>Delivery</span><span>${o.delivery ? inr(o.delivery) : "Free"}</span></div><div class="grand"><span>Grand Total</span><span>${inr(o.total)}</span></div></div></div>${o.giftWrapCharge && o.giftNote ? `<p style="font-size:13px;color:#7a5663;margin-top:10px">🎁 <strong>Gift Note:</strong> ${esc(o.giftNote)}</p>` : ""}<p class="foot">Thank you for supporting handmade crochet in India · YARNICORN</p><div class="actions"><button id="printBtn" class="btn" type="button">Print Bill</button></div></div></div></body></html>`);
  w.document.close();
  w.document.getElementById("printBtn").addEventListener("click", () => w.print());
});

/* ---------- products ---------- */
let settingCategories = [];
function pReset() {
  $("#pForm").reset();
  $("#p_id").value = "";
  photos = [];
  optionGroups = [{ name: "Colour", values: [{ name: "Default", extraPrice: 0 }] }];
  $("#p_featured").checked = false;
  $("#p_active").checked = true;
  $("#p_allowNote").checked = false;
  $("#p_previews").innerHTML = "";
  $("#photoProgress").textContent = "";
  $("#pFormTitle").textContent = "Add a product";
  $("#pMsg").textContent = "";
  renderOptionGroups();
  setCategoryOptions(categories[0]?.slug || "");
}
async function loadProducts() {
  try {
    const d = await api("/products?includeInactive=1");
    products = d.products || []; categories = d.categories || [];
    setCategoryOptions($("#p_id").value ? products.find((p) => p.id === $("#p_id").value)?.category : $("#p_category").value);
    renderProducts();
  } catch (err) { $("#productList").innerHTML = `<p class="error" style="padding:1rem">${esc(err.message)}</p>`; }
}
function setCategoryOptions(selected = "") {
  const cat = $("#p_category");
  cat.innerHTML = categories.map((c) => `<option value="${esc(c.slug)}">${esc(c.name)}</option>`).join("");
  if (selected && !categories.some((c) => c.slug === selected)) {
    cat.insertAdjacentHTML("beforeend", `<option value="${esc(selected)}">Needs category: ${esc(selected)}</option>`);
  }
  if (selected) cat.value = selected;
}
function categoryName(slug) {
  return categories.find((category) => category.slug === slug)?.name || `Needs category: ${slug}`;
}
function renderProducts() {
  $("#productList").innerHTML = products.length ? `<table><thead><tr><th></th><th>Name</th><th>Price</th><th>Stock</th><th>Category</th><th>Status</th><th></th></tr></thead><tbody>${products.map((p) => `
    <tr><td><div class="thumb-s">${p.image ? `<img src="${esc(p.image)}" alt="">` : esc(p.emoji)}</div></td>
    <td><strong>${esc(p.name)}</strong>${p.tag ? `<br><small>${esc(p.tag)}</small>` : ""}${p.featured ? `<br><small>★ Featured</small>` : ""}</td>
    <td>${p.discountPrice ? `<strong>${inr(p.discountPrice)}</strong> <small style="text-decoration:line-through">${inr(p.price)}</small>` : inr(p.price)}</td>
    <td>${p.stock <= 0 ? `<span class="out-stock">0 (out)</span>` : p.stock <= 3 ? `<span class="low-stock">${p.stock} (low)</span>` : p.stock}</td>
    <td>${esc(categoryName(p.category))}</td>
    <td>${p.active !== false ? `<span class="ok">Active</span>` : `<span class="inactive-pill">Inactive</span>`}</td>
    <td class="nowrap">
      <button type="button" class="btn small ghost" data-edit="${esc(p.id)}">Edit</button>
      <button type="button" class="btn small ghost" data-toggle-active="${esc(p.id)}">${p.active !== false ? "Deactivate" : "Activate"}</button>
      <button type="button" class="btn small ghost" data-duplicate="${esc(p.id)}">Duplicate</button>
      <button type="button" class="btn small ghost" data-del="${esc(p.id)}">Delete</button>
    </td></tr>`).join("")}</tbody></table>`
    : `<p class="muted" style="padding:1rem">No products yet. Add your first one above.</p>`;
}
function photoEntryFromUrl(src) {
  try {
    const url = new URL(src, location.origin);
    return { n: Number(url.searchParams.get("n") || 0), v: Number(url.searchParams.get("v") || 1), url: src, existing: true, name: "Product photo", error: "" };
  } catch { return { n: 0, v: 1, url: src, existing: true, name: "Product photo", error: "" }; }
}
function renderPhotos() {
  $("#p_previews").innerHTML = photos.map((photo, index) => `<div class="photo-card">
    ${photo.url ? `<img src="${esc(photo.url)}" alt="${esc(photo.name || "Product photo")}">` : `<span class="error">No preview</span>`}
    <div><strong>${esc(photo.name || `Photo ${index + 1}`)}</strong>${photo.error ? `<small class="error">${esc(photo.error)}</small>` : ""}
      <div class="photo-actions">
        <button type="button" class="btn small ghost" data-photo-action="cover" data-index="${index}" ${index === 0 ? "disabled" : ""}>Make cover</button>
        <button type="button" class="btn small ghost" data-photo-action="left" data-index="${index}" ${index === 0 ? "disabled" : ""}>Left</button>
        <button type="button" class="btn small ghost" data-photo-action="right" data-index="${index}" ${index === photos.length - 1 ? "disabled" : ""}>Right</button>
        <button type="button" class="btn small ghost" data-photo-action="remove" data-index="${index}">Remove</button>
      </div>
    </div></div>`).join("");
}
function renderOptionGroups() {
  $("#optionsEditor").innerHTML = optionGroups.map((group, groupIndex) => `<section class="option-group">
    <div class="row"><label for="optionGroup${groupIndex}">Group</label><input id="optionGroup${groupIndex}" maxlength="32" value="${esc(group.name)}" data-group-name="${groupIndex}"><button type="button" class="btn small ghost" data-option-action="remove-group" data-group="${groupIndex}">Delete</button></div>
    ${group.values.map((value, valueIndex) => `<div class="option-value"><input maxlength="32" value="${esc(value.name)}" data-value-name="${groupIndex}:${valueIndex}" placeholder="Value"><input type="number" min="0" max="100000" step="1" value="${Number(value.extraPrice) || 0}" data-value-price="${groupIndex}:${valueIndex}"><button type="button" class="btn small ghost" data-option-action="remove-value" data-group="${groupIndex}" data-value="${valueIndex}">Remove</button></div>`).join("")}
    <button type="button" class="btn small ghost" data-option-action="add-value" data-group="${groupIndex}" ${group.values.length >= 12 ? "disabled" : ""}>Add value</button></section>`).join("");
  $("#addOptionGroup").disabled = optionGroups.length >= 3;
}
function productFormData(id = $("#p_id").value) {
  const colour = optionGroups.find((group) => ["colour", "color"].includes(group.name.trim().toLowerCase()));
  return {
    id: id || undefined,
    name: $("#p_name").value,
    price: $("#p_price").value,
    discountPrice: $("#p_discount").value || null,
    stock: $("#p_stock").value,
    category: $("#p_category").value,
    colors: colour ? colour.values.map((value) => value.name).filter(Boolean) : [],
    tag: $("#p_tag").value,
    tags: $("#p_tags").value,
    emoji: $("#p_emoji").value,
    description: $("#p_desc").value,
    featured: $("#p_featured").checked,
    active: $("#p_active").checked,
    allowNote: $("#p_allowNote").checked,
    options: optionGroups,
    materials: $("#p_materials").value,
    dimensions: $("#p_dimensions").value,
    careInstructions: $("#p_care").value,
    estimatedDelivery: $("#p_delivery").value,
  };
}
function editProductForm(p, duplicate = false) {
  pReset();
  $("#p_id").value = duplicate ? "" : p.id;
  $("#p_name").value = duplicate ? `${p.name} copy` : p.name;
  $("#p_price").value = p.price;
  $("#p_discount").value = p.discountPrice || "";
  $("#p_stock").value = p.stock;
  setCategoryOptions(p.category); $("#p_category").value = p.category;
  $("#p_tag").value = p.tag || "";
  $("#p_tags").value = Array.isArray(p.tags) ? p.tags.join(", ") : "";
  $("#p_emoji").value = p.emoji || "";
  $("#p_desc").value = p.description || "";
  $("#p_featured").checked = !!p.featured;
  $("#p_active").checked = p.active !== false;
  $("#p_allowNote").checked = !!p.allowNote;
  $("#p_materials").value = p.materials || "";
  $("#p_dimensions").value = p.dimensions || "";
  $("#p_care").value = p.careInstructions || "";
  $("#p_delivery").value = p.estimatedDelivery || "";
  optionGroups = (Array.isArray(p.options) ? p.options : []).map((group) => ({
    name: group.name, values: group.values.map((v) => typeof v === "string" ? { name: v, extraPrice: 0 } : { name: v.name, extraPrice: Number(v.extraPrice) || 0 }),
  }));
  if (duplicate) { photos = []; $("#pMsg").textContent = "Photos are not duplicated; add new photos if needed."; }
  else { photos = (p.images?.length ? p.images : (p.image ? [p.image] : [])).map(photoEntryFromUrl); }
  renderPhotos(); renderOptionGroups();
  $("#pFormTitle").textContent = `${duplicate ? "Duplicate" : "Edit"}: ${p.name}`;
  $("#pForm").scrollIntoView({ behavior: "smooth", block: "start" });
}

$("#productList").addEventListener("click", async (e) => {
  const ed = e.target.closest("[data-edit]"), dup = e.target.closest("[data-duplicate]"), del = e.target.closest("[data-del]"), tog = e.target.closest("[data-toggle-active]");
  if (ed || dup) {
    const p = products.find((x) => x.id === (ed || dup).dataset[ed ? "edit" : "duplicate"]);
    if (p) editProductForm(p, !!dup);
  }
  if (tog) {
    const p = products.find((x) => x.id === tog.dataset.toggleActive);
    if (!p) return;
    try {
      await api("/admin/product", { method: "POST", body: JSON.stringify({ ...p, active: p.active === false }) });
      toast(p.active === false ? "Product activated" : "Product deactivated");
      loadProducts();
    } catch (err) { toast(err.message); }
  }
  if (del) {
    const p = products.find((x) => x.id === del.dataset.del);
    if (!p || !confirm(`Delete "${p.name}"? This cannot be undone.`)) return;
    try { await api("/admin/product?id=" + encodeURIComponent(p.id), { method: "DELETE" }); toast("Product deleted"); pReset(); await loadProducts(); }
    catch (err) { toast(err.message); }
  }
});

function resizeImage(file) {
  return new Promise((resolve, reject) => {
    const fr = new FileReader(); fr.onerror = reject;
    fr.onload = () => {
      const img = new Image(); img.onerror = () => reject(new Error("Invalid image file"));
      img.onload = () => {
        const sc = Math.min(1, 700 / Math.max(img.width, img.height));
        const w = Math.max(1, Math.round(img.width * sc)), h = Math.max(1, Math.round(img.height * sc));
        const c = document.createElement("canvas"); c.width = w; c.height = h;
        const x = c.getContext("2d"); x.fillStyle = "#fff"; x.fillRect(0, 0, w, h); x.drawImage(img, 0, 0, w, h);
        let out = c.toDataURL("image/jpeg", 0.82);
        if (out.length > 440000) out = c.toDataURL("image/jpeg", 0.6);
        out.length > 440000 ? reject(new Error("Image too large")) : resolve(out);
      };
      img.src = fr.result;
    };
    fr.readAsDataURL(file);
  });
}
async function addPhotoFiles(files) {
  const list = [...files];
  if (photos.length + list.length > 6) { $("#pMsg").innerHTML = `<span class="error">Up to 6 photos allowed.</span>`; return; }
  for (const file of list) {
    if (!file.type.startsWith("image/")) { photos.push({ name: file.name, url: "", data: "", existing: false, error: "Choose an image file." }); continue; }
    try { const data = await resizeImage(file); photos.push({ name: file.name, url: data, data, existing: false, error: "" }); }
    catch (err) { photos.push({ name: file.name, url: "", data: "", existing: false, error: err.message }); }
  }
  renderPhotos();
}
$("#p_photo").addEventListener("change", async (e) => { await addPhotoFiles(e.target.files); e.target.value = ""; });
const dropZone = $("#p_dropZone");
dropZone.addEventListener("dragover", (e) => { e.preventDefault(); dropZone.classList.add("dragover"); });
dropZone.addEventListener("dragleave", () => dropZone.classList.remove("dragover"));
dropZone.addEventListener("drop", async (e) => { e.preventDefault(); dropZone.classList.remove("dragover"); await addPhotoFiles(e.dataTransfer.files); });
$("#p_previews").addEventListener("click", async (e) => {
  const button = e.target.closest("[data-photo-action]"); if (!button) return;
  const index = Number(button.dataset.index), photo = photos[index]; if (!photo) return;
  const action = button.dataset.photoAction;
  if (action === "remove") {
    if (photo.existing && $("#p_id").value) {
      try { await api(`/admin/product-image?id=${encodeURIComponent($("#p_id").value)}&n=${photo.n}`, { method: "DELETE" }); }
      catch (err) { photo.error = err.message; renderPhotos(); return; }
    }
    photos.splice(index, 1); renderPhotos();
  } else {
    const target = action === "cover" ? 0 : action === "left" ? index - 1 : index + 1;
    if (target < 0 || target >= photos.length) return;
    photos.splice(target, 0, photos.splice(index, 1)[0]); renderPhotos();
  }
});
$("#optionsEditor").addEventListener("input", (e) => {
  if (e.target.dataset.groupName !== undefined) optionGroups[Number(e.target.dataset.groupName)].name = e.target.value;
  if (e.target.dataset.valueName) { const [g, v] = e.target.dataset.valueName.split(":").map(Number); optionGroups[g].values[v].name = e.target.value; }
  if (e.target.dataset.valuePrice) { const [g, v] = e.target.dataset.valuePrice.split(":").map(Number); optionGroups[g].values[v].extraPrice = Number(e.target.value); }
});
$("#optionsEditor").addEventListener("click", (e) => {
  const button = e.target.closest("[data-option-action]"); if (!button) return;
  const g = Number(button.dataset.group), v = Number(button.dataset.value);
  if (button.dataset.optionAction === "remove-group") optionGroups.splice(g, 1);
  if (button.dataset.optionAction === "add-value" && optionGroups[g].values.length < 12) optionGroups[g].values.push({ name: "", extraPrice: 0 });
  if (button.dataset.optionAction === "remove-value") {
    if (optionGroups[g].values.length <= 1) { toast("Each option group needs at least one value."); return; }
    optionGroups[g].values.splice(v, 1);
  }
  renderOptionGroups();
});
$("#addOptionGroup").addEventListener("click", () => {
  if (optionGroups.length >= 3) return;
  optionGroups.push({ name: "", values: [{ name: "", extraPrice: 0 }] }); renderOptionGroups();
});
$("#pReset").addEventListener("click", pReset);
$("#pForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const body = productFormData();
  if (body.name.trim().length < 2 || !(Number(body.price) > 0)) { $("#pMsg").innerHTML = `<span class="error">Enter a product name and valid price.</span>`; return; }
  const existingPhotos = photos.filter((photo) => photo.existing).map(({ n, v }) => ({ n, v }));
  const toUpload = photos.filter((photo) => !photo.existing && photo.data);
  const btn = $("#pSave"); btn.disabled = true; $("#pMsg").textContent = "Saving…";
  try {
    const saved = await api("/admin/product", { method: "POST", body: JSON.stringify({ ...body, images: existingPhotos }) });
    const productId = saved.product.id;
    $("#p_id").value = productId;
    if (toUpload.length) {
      for (let i = 0; i < toUpload.length; i++) {
        const photo = toUpload[i];
        $("#photoProgress").textContent = `Uploading photo ${i + 1} of ${toUpload.length}…`;
        const result = await api("/admin/product-image", { method: "POST", body: JSON.stringify({ id: productId, image: photo.data }) });
        photo.n = result.image.n; photo.v = result.image.v; photo.url = result.image.url; photo.existing = true; photo.data = "";
        renderPhotos();
      }
      await api("/admin/product", { method: "POST", body: JSON.stringify({ ...productFormData(productId), images: photos.filter((x) => x.existing).map(({ n, v }) => ({ n, v })) }) });
    }
    await loadProducts();
    toast("Product saved"); pReset();
    $("#pMsg").innerHTML = `<span class="ok">Product saved and synced with shop.</span>`;
  } catch (err) { $("#pMsg").innerHTML = `<span class="error">${esc(err.message)}</span>`; }
  finally { btn.disabled = false; $("#photoProgress").textContent = ""; }
});

/* ---------- settings & stats ---------- */
async function loadSettings() {
  try {
    const { settings: s } = await api("/admin/settings");
    $("#s_whatsapp").value = s.whatsapp; $("#s_instagram").value = s.instagram; $("#s_email").value = s.email;
    $("#s_upi").value = s.upiId; $("#s_delivery").value = s.deliveryCharge; $("#s_free").value = s.freeThreshold;
    $("#s_announcement").value = s.announcement || "";
    const pm = s.paymentMethods || {};
    $("#pm_razorpay").checked = pm.razorpay !== false;
    $("#pm_scanner").checked = pm.upiScanner !== false;
    $("#pm_cod").checked = pm.cod !== false;
    $("#pm_upi").checked = pm.upiOnDelivery !== false;
    if ($("#qr_preview")) $("#qr_preview").src = s.upiQrUrl || "/assets/images/upi-qr.jpg";
    settingCategories = (s.categories || []).map((c) => ({ slug: c.slug, name: c.name }));
    renderSettingCategories();
    $("#rzStatus").textContent = s.razorpayEnabled ? "Connected" : "Not configured";
    $("#rzStatus").className = s.razorpayEnabled ? "ok" : "error";
  } catch (err) { $("#sMsg").innerHTML = `<span class="error">${esc(err.message)}</span>`; }
}
function renderSettingCategories() {
  $("#categoryEditor").innerHTML = settingCategories.map((c, index) => `<div class="category-row">
    <input maxlength="48" value="${esc(c.name)}" data-category-name="${index}"><code>${esc(c.slug)}</code>
    <button type="button" class="btn small ghost" data-category-remove="${index}">Remove</button></div>`).join("");
}
function categorySlug(name) {
  return name.trim().toLowerCase().replace(/&/g, " and ").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48);
}
$("#categoryEditor").addEventListener("input", (e) => {
  const index = Number(e.target.dataset.categoryName);
  if (Number.isInteger(index) && settingCategories[index]) settingCategories[index].name = e.target.value;
});
$("#categoryEditor").addEventListener("click", (e) => {
  const button = e.target.closest("[data-category-remove]");
  if (!button) return;
  settingCategories.splice(Number(button.dataset.categoryRemove), 1);
  renderSettingCategories();
});
$("#addCategory").addEventListener("click", () => {
  const name = $("#newCategoryName").value.trim(), slug = categorySlug(name);
  if (name.length < 2 || !slug) { $("#sMsg").innerHTML = `<span class="error">Enter a valid category name.</span>`; return; }
  if (settingCategories.some((c) => c.slug === slug)) { $("#sMsg").innerHTML = `<span class="error">Category already exists.</span>`; return; }
  settingCategories.push({ slug, name }); $("#newCategoryName").value = ""; renderSettingCategories();
});
$("#qr_file")?.addEventListener("change", async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  try {
    const dataUrl = await resizePhoto(file);
    const res = await api("/admin/upi-qr", { method: "POST", body: JSON.stringify({ image: dataUrl }) });
    if ($("#qr_preview")) $("#qr_preview").src = res.upiQrUrl;
    toast("UPI QR scanner updated");
  } catch (err) { toast(err.message); }
  e.target.value = "";
});
$("#qr_delete")?.addEventListener("click", async () => {
  if (!confirm("Reset to the default YARNICORN UPI QR scanner?")) return;
  try {
    const res = await api("/admin/upi-qr", { method: "DELETE" });
    if ($("#qr_preview")) $("#qr_preview").src = res.upiQrUrl;
    toast("UPI QR reset to default");
  } catch (err) { toast(err.message); }
});
$("#sForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  try {
    const result = await api("/admin/settings", {
      method: "POST",
      body: JSON.stringify({
        whatsapp: $("#s_whatsapp").value, instagram: $("#s_instagram").value, email: $("#s_email").value,
        upiId: $("#s_upi").value, deliveryCharge: $("#s_delivery").value, freeThreshold: $("#s_free").value,
        announcement: $("#s_announcement").value, categories: settingCategories,
        paymentMethods: {
          razorpay: $("#pm_razorpay").checked,
          upiScanner: $("#pm_scanner").checked,
          cod: $("#pm_cod").checked,
          upiOnDelivery: $("#pm_upi").checked,
        },
      }),
    });
    settingCategories = result.settings.categories.map((c) => ({ slug: c.slug, name: c.name }));
    renderSettingCategories(); await loadProducts();
    $("#sMsg").innerHTML = `<span class="ok">Settings saved.</span>`; toast("Settings saved");
  } catch (err) { $("#sMsg").innerHTML = `<span class="error">${esc(err.message)}</span>`; }
});

async function loadStats() {
  try {
    const { stats: s } = await api("/admin/stats");
    $("#statOrders").textContent = s.totalOrders;
    $("#statProducts").textContent = `${s.activeProducts}/${s.totalProducts}`;
    $("#statRevenue").textContent = inr(s.paidRevenue);
    $("#statUnpaid").textContent = s.unpaidCount;
    $("#statConfirmed").textContent = s.confirmedOrders;
    $("#statDelivered").textContent = s.deliveredOrders;
    $("#statCancelled").textContent = s.cancelledOrders;
    $("#statLow").textContent = s.lowStockCount;
    $("#statTodayLabel").textContent = `${s.ordersToday} order${s.ordersToday === 1 ? "" : "s"} today`;
    const days = s.dailySales || [];
    const maxRev = Math.max(100, ...days.map((d) => d.revenue));
    $("#salesChart").innerHTML = days.map((d) => {
      const h = Math.max(6, Math.round((d.revenue / maxRev) * 100));
      return `<div class="chart-col" title="${d.date}: ${inr(d.revenue)} (${d.orders} orders)">
        <div class="chart-bar" style="height:${h}%"></div>
        <small>${d.date.slice(5)}</small>
      </div>`;
    }).join("");
  } catch (err) { toast(err.message); }
}

["orderSearch", "methodFilter", "paymentFilter", "orderFilter"].forEach((id) => {
  $("#" + id)?.addEventListener(id === "orderSearch" ? "input" : "change", () => renderOrders(allOrders));
});
$("#exportCsv").addEventListener("click", () => {
  const rows = [["Order", "Date", "Name", "Phone", "Email", "Method", "Payment Status", "Order Status", "Delivery Code", "Tracking ID", "UTR", "Total"], ...allOrders.map((o) => [o.orderNo, o.createdAt, o.customer.name, o.customer.phone, o.customer.email, methodLabel(o.paymentMethod), o.paymentStatus, o.orderStatus, o.deliveryCode || "", o.trackingId || "", o.utr || "", o.total])];
  const csv = rows.map((r) => r.map((v) => `"${String(v ?? "").replaceAll('"', '""')}"`).join(",")).join("\n");
  const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" })); a.download = "yarnicorn-orders.csv"; a.click(); URL.revokeObjectURL(a.href);
});

pReset();
if (token) showApp();
})();
