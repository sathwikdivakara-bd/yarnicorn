(() => {
"use strict";

const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const inr = (n) => "₹" + Number(n).toLocaleString("en-IN");
const PAY = ["Pending", "Paid", "Failed", "Refunded"];
const STAT = ["Placed", "Preparing", "Shipped", "Delivered", "Cancelled"];

let token = "";
try { token = sessionStorage.getItem("yc_admin") || ""; } catch { /* ignore */ }
let timer = null, lastHash = "", lastCount = null, pending = null, photos = [], products = [], allOrders = [];

function toast(msg) {
  const t = $("#toast"); t.textContent = msg; t.classList.add("on");
  clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove("on"), 2400);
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
  clearInterval(timer); timer = setInterval(() => loadOrders(false), 15000);
}
function logout() {
  token = ""; try { sessionStorage.removeItem("yc_admin"); } catch { /* ignore */ }
  clearInterval(timer); lastHash = ""; lastCount = null;
  $("#app").hidden = true; $("#login").hidden = false; $("#pw").value = "";
}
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
const opts = (list, cur) => list.map((x) => `<option${x === cur ? " selected" : ""}>${x}</option>`).join("");
function renderOrders(orders) {
  allOrders = orders;
  let visible = orders.filter((o) => {
    const hay = `${o.orderNo} ${o.customer.name} ${o.customer.phone}`.toLowerCase();
    if ($( "#orderSearch")?.value && !hay.includes($("#orderSearch").value.trim().toLowerCase())) return false;
    if ($("#paymentFilter")?.value && o.paymentStatus !== $("#paymentFilter").value) return false;
    if ($("#orderFilter")?.value && o.orderStatus !== $("#orderFilter").value) return false;
    if ($("#hidePending")?.checked && o.paymentStatus === "Pending" && o.paymentMethod === "razorpay") return false;
    return true;
  });
  visible.sort((a,b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  const unpaid = orders.filter((o) => (o.paymentStatus === "Pending" || o.paymentStatus === "Failed") && o.orderStatus !== "Cancelled").length;
  const badge = $("#unpaid"); badge.hidden = !unpaid; badge.textContent = unpaid;
  $("#ordersInfo").innerHTML = `${visible.length} shown · ${orders.length} total · <strong>${unpaid} unpaid</strong> · updates every 15 seconds`;
  if (!visible.length) { $("#ordersWrap").innerHTML = `<p class="muted" style="padding:1rem">No matching orders.</p>`; return; }
  $("#ordersWrap").innerHTML = `<table><thead><tr><th>Order</th><th>Date</th><th>Customer</th><th>Phone</th><th>Email</th><th>Address</th><th>Items</th><th>Notes</th><th>Total</th><th>Payment</th><th>Status</th><th>Actions</th></tr></thead><tbody>${visible.map((o) => {
    const wa = `https://wa.me/${o.customer.phone}?text=${encodeURIComponent(`Hi ${o.customer.name}, your YARNICORN order ${o.orderNo} is now ${o.orderStatus}.`)}`;
    const history = (o.history || []).map((h) => `${esc(h.what)} — ${esc(h.who)} — ${esc(new Date(h.at).toLocaleString("en-IN"))}`).join("<br>");
    const destination = [o.customer.address, o.customer.locality, o.customer.district, o.customer.state].filter(Boolean).join(", ");
    return `<tr data-no="${esc(o.orderNo)}"><td class="nowrap"><strong>${esc(o.orderNo)}</strong>${o.needsAttention?'<br><span class="attention">Check stock</span>':''}${history?`<details><summary>History</summary><small>${history}</small></details>`:''}</td>
      <td class="nowrap">${esc(new Date(o.createdAt).toLocaleString("en-IN", { dateStyle:"medium", timeStyle:"short" }))}</td><td>${esc(o.customer.name)}</td>
      <td class="nowrap"><a href="tel:${esc(o.customer.phone)}">${esc(o.customer.phone)}</a></td><td>${esc(o.customer.email)}</td>
      <td style="min-width:200px">${esc(destination)} - ${esc(o.customer.pin)}</td><td style="min-width:180px">${o.items.map((i)=>`${esc(i.name)} (${esc(i.color)}) × ${i.qty}`).join("<br>")}</td>
      <td style="min-width:120px">${esc(o.customer.notes || "-")}</td><td class="nowrap"><strong>${inr(o.total)}</strong><br><small>incl. ${o.delivery?inr(o.delivery):"free"} delivery</small></td>
      <td><select data-k="paymentStatus" aria-label="Payment status for ${esc(o.orderNo)}">${opts(PAY,o.paymentStatus)}</select></td><td><select data-k="orderStatus" aria-label="Order status for ${esc(o.orderNo)}">${opts(STAT,o.orderStatus)}</select></td>
      <td class="nowrap"><button class="btn small ghost" data-print="${esc(o.orderNo)}">Print</button> <a class="btn small wa" href="${esc(wa)}" target="_blank" rel="noopener">WhatsApp</a></td></tr>`;
  }).join("")}</tbody></table>`;
}
async function loadOrders(force) {
  try {
    const { orders } = await api("/admin/orders");
    const hash = JSON.stringify(orders);
    if (hash === lastHash && !force) return;
    if (lastCount !== null && orders.length > lastCount) toast("🎉 New order received!");
    lastCount = orders.length;
    // Do not redraw while a dropdown is being used; redraw once it loses focus.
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
  const no = sel.closest("tr").dataset.no;
  sel.disabled = true;
  try {
    await api("/admin/order", { method: "POST", body: JSON.stringify({ orderNo: no, [sel.dataset.k]: sel.value }) });
    toast("Order updated");
    if (sel.value === "Paid") loadProducts();
  } catch (err) { toast(err.message); }
  sel.disabled = false;
  loadOrders(true);
});

/* ---------- products ---------- */
function pReset() {
  $("#pForm").reset(); $("#p_id").value = ""; photos = []; $("#p_featured").checked = false;
  $("#p_previews").innerHTML = ""; $("#p_rmWrap").hidden = true; $("#pFormTitle").textContent = "Add a product"; $("#pMsg").textContent = "";
}
async function loadProducts() {
  try {
    const d = await api("/products");
    products = d.products;
    const cat = $("#p_category");
    if (!cat.options.length) cat.innerHTML = d.categories.map((c) => `<option>${esc(c)}</option>`).join("");
    renderProducts();
  } catch (err) { $("#productList").innerHTML = `<p class="error" style="padding:1rem">${esc(err.message)}</p>`; }
}
function renderProducts() {
  $("#productList").innerHTML = products.length ? `<table><thead><tr><th></th><th>Name</th><th>Price</th><th>Stock</th><th>Category</th><th>Colours</th><th></th></tr></thead><tbody>${products.map((p) => `
    <tr><td><div class="thumb-s">${p.image ? `<img src="${esc(p.image)}" alt="">` : esc(p.emoji)}</div></td>
    <td><strong>${esc(p.name)}</strong>${p.tag ? `<br><small>${esc(p.tag)}</small>` : ""}</td>
    <td>${inr(p.price)}</td><td>${p.stock <= 0 ? `<span class="error">0 (out)</span>` : p.stock}</td>
    <td>${esc(p.category)}</td><td>${esc(p.colors.join(", "))}</td>
    <td class="nowrap"><button class="btn small ghost" data-edit="${esc(p.id)}">Edit</button> <button class="btn small ghost" data-del="${esc(p.id)}">Delete</button></td></tr>`).join("")}</tbody></table>`
    : `<p class="muted" style="padding:1rem">No products yet. Add your first one above.</p>`;
}
$("#productList").addEventListener("click", async (e) => {
  const ed = e.target.closest("[data-edit]"), del = e.target.closest("[data-del]");
  if (ed) {
    const p = products.find((x) => x.id === ed.dataset.edit); if (!p) return;
    pReset();
    $("#p_id").value = p.id; $("#p_name").value = p.name; $("#p_price").value = p.price; $("#p_stock").value = p.stock;
    $("#p_category").value = p.category; $("#p_colors").value = p.colors.join(", "); $("#p_tag").value = p.tag || "";
    $("#p_emoji").value = p.emoji || ""; $("#p_desc").value = p.description || "";
    $("#p_featured").checked = !!p.featured;
    $("#p_materials").value = p.materials || ""; $("#p_dimensions").value = p.dimensions || "";
    const currentImages = p.images?.length ? p.images : (p.image ? [p.image] : []);
    if (currentImages.length) {
      $("#p_previews").innerHTML = currentImages.map((src) => `<img class="preview" src="${esc(src)}" alt="Current product photo">`).join("");
      $("#p_rmWrap").hidden = false;
    }
    $("#pFormTitle").textContent = "Edit: " + p.name;
    $("#pForm").scrollIntoView({ behavior: "smooth", block: "start" });
  }
  if (del) {
    const p = products.find((x) => x.id === del.dataset.del);
    if (!p || !confirm(`Delete "${p.name}"? This cannot be undone.`)) return;
    try { await api("/admin/product?id=" + encodeURIComponent(p.id), { method: "DELETE" }); toast("Product deleted"); pReset(); loadProducts(); }
    catch (err) { toast(err.message); }
  }
});
function resizeImage(file) {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onerror = reject;
    fr.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error("That file is not a readable image"));
      img.onload = () => {
        const sc = Math.min(1, 700 / Math.max(img.width, img.height));
        const w = Math.max(1, Math.round(img.width * sc)), h = Math.max(1, Math.round(img.height * sc));
        const c = document.createElement("canvas"); c.width = w; c.height = h;
        const x = c.getContext("2d"); x.fillStyle = "#fff"; x.fillRect(0, 0, w, h); x.drawImage(img, 0, 0, w, h);
        let out = c.toDataURL("image/jpeg", 0.82);
        if (out.length > 440000) out = c.toDataURL("image/jpeg", 0.6);
        out.length > 440000 ? reject(new Error("Image is too detailed. Try a smaller photo.")) : resolve(out);
      };
      img.src = fr.result;
    };
    fr.readAsDataURL(file);
  });
}
$("#p_photo").addEventListener("change", async (e) => {
  const files = [...e.target.files]; if (!files.length) return;
  if (files.length > 3) { e.target.value = ""; $("#pMsg").innerHTML = `<span class="error">Choose up to 3 photos.</span>`; return; }
  try {
    const nextPhotos = await Promise.all(files.map(resizeImage));
    photos = nextPhotos;
    $("#p_previews").innerHTML = photos.map((src) => `<img class="preview" src="${src}" alt="New product photo preview">`).join("");
    $("#p_rm").checked = false;
    $("#p_rmWrap").hidden = !$("#p_id").value;
    $("#pMsg").textContent = "";
  } catch (err) { photos = []; $("#pMsg").innerHTML = `<span class="error">${esc(err.message)}</span>`; }
});
$("#pReset").addEventListener("click", pReset);
$("#pForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const body = {
    id: $("#p_id").value || undefined, name: $("#p_name").value, price: $("#p_price").value, stock: $("#p_stock").value,
    category: $("#p_category").value, colors: $("#p_colors").value, tag: $("#p_tag").value, emoji: $("#p_emoji").value,
    description: $("#p_desc").value, featured: $("#p_featured").checked, materials: $("#p_materials").value,
    dimensions: $("#p_dimensions").value, images: photos.length ? photos : undefined,
    removeImage: !photos.length && $("#p_rm").checked,
  };
  if (!body.name.trim() || !(Number(body.price) > 0)) { $("#pMsg").innerHTML = `<span class="error">Enter a name and a price above ₹0.</span>`; return; }
  const btn = $("#pSave"); btn.disabled = true; $("#pMsg").textContent = "Saving…";
  try {
    await api("/admin/product", { method: "POST", body: JSON.stringify(body) });
    toast("Product saved"); pReset(); await loadProducts();
  } catch (err) { $("#pMsg").innerHTML = `<span class="error">${esc(err.message)}</span>`; }
  btn.disabled = false;
});

/* ---------- settings ---------- */
async function loadSettings() {
  try {
    const { settings: s } = await api("/admin/settings");
    $("#s_whatsapp").value = s.whatsapp; $("#s_instagram").value = s.instagram; $("#s_email").value = s.email;
    $("#s_upi").value = s.upiId; $("#s_delivery").value = s.deliveryCharge; $("#s_free").value = s.freeThreshold; $("#s_announcement").value = s.announcement || "";
    $("#rzStatus").textContent = s.razorpayEnabled ? "Connected" : "Not configured";
    $("#rzStatus").className = s.razorpayEnabled ? "ok" : "error";
  } catch (err) { $("#sMsg").innerHTML = `<span class="error">${esc(err.message)}</span>`; }
}
$("#sForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  try {
    await api("/admin/settings", { method: "POST", body: JSON.stringify({
      whatsapp: $("#s_whatsapp").value, instagram: $("#s_instagram").value, email: $("#s_email").value,
      upiId: $("#s_upi").value, deliveryCharge: $("#s_delivery").value, freeThreshold: $("#s_free").value,
      announcement: $("#s_announcement").value }) });
    $("#sMsg").innerHTML = `<span class="ok">Settings saved.</span>`; toast("Settings saved");
  } catch (err) { $("#sMsg").innerHTML = `<span class="error">${esc(err.message)}</span>`; }
});

async function loadStats() {
  try { const d = await api("/admin/stats"); const s=d.stats;
    $("#statOrders").textContent=s.totalOrders; $("#statUnpaid").textContent=s.unpaidCount;
    $("#statRevenue").textContent=inr(s.paidRevenue); $("#statToday").textContent=s.ordersToday; $("#statLow").textContent=s.lowStockCount;
  } catch (err) { toast(err.message); }
}
["orderSearch","paymentFilter","orderFilter","hidePending"].forEach((id) => $("#"+id)?.addEventListener(id=== "orderSearch" ? "input" : "change", () => renderOrders(allOrders)));
$("#exportCsv").addEventListener("click", () => {
  const rows = [["Order","Date","Name","Phone","Payment","Order Status","Total"],...allOrders.map((o)=>[o.orderNo,o.createdAt,o.customer.name,o.customer.phone,o.paymentStatus,o.orderStatus,o.total])];
  const csv = rows.map((r)=>r.map((v)=>`"${String(v??"").replaceAll('"','""')}"`).join(",")).join("\n");
  const a=document.createElement("a"); a.href=URL.createObjectURL(new Blob([csv],{type:"text/csv"})); a.download="yarnicorn-orders.csv"; a.click(); URL.revokeObjectURL(a.href);
});
$("#ordersWrap").addEventListener("click", (e) => {
  const b=e.target.closest("[data-print]"); if(!b)return;
  const o=allOrders.find((x)=>x.orderNo===b.dataset.print); if(!o)return;
  const w=window.open("","_blank","width=760,height=900"); if(!w)return;
  const destination = [o.customer.address, o.customer.locality, o.customer.district, o.customer.state].filter(Boolean).join(", ");
  w.document.write(`<!doctype html><html><head><title>Packing Slip ${esc(o.orderNo)}</title><style>body{font-family:Arial;padding:24px}table{width:100%;border-collapse:collapse}th,td{border:1px solid #aaa;padding:8px;text-align:left}@media print{button{display:none}}</style></head><body><h1>YARNICORN Packing Slip</h1><p><strong>${esc(o.orderNo)}</strong> · ${esc(o.createdAt)}</p><h2>${esc(o.customer.name)} · ${esc(o.customer.phone)}</h2><p>${esc(destination)} - ${esc(o.customer.pin)}</p><table><thead><tr><th>Item</th><th>Colour</th><th>Qty</th></tr></thead><tbody>${o.items.map((i)=>`<tr><td>${esc(i.name)}</td><td>${esc(i.color)}</td><td>${i.qty}</td></tr>`).join("")}</tbody></table><p><strong>Total: ${inr(o.total)}</strong></p><p>Notes: ${esc(o.customer.notes||"-")}</p><button onclick="print()">Print</button></body></html>`); w.document.close();
});

if (token) showApp();
})();
