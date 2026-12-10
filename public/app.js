(() => {
"use strict";

/* ---------- helpers ---------- */
const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const inr = (n) => "₹" + Number(n || 0).toLocaleString("en-IN");
const ls = {
  get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* ignore */ } },
};
async function api(path, opts = {}) {
  const headers = { "content-type": "application/json", ...(opts.headers || {}) };
  if (S?.authToken) {
    headers["x-customer-token"] = S.authToken;
    headers["Authorization"] = `Bearer ${S.authToken}`;
  }
  const r = await fetch("/api" + path, { ...opts, headers });
  let d = {};
  try { d = await r.json(); } catch { /* ignore */ }
  if (r.status === 401 && S?.authToken && !path.startsWith("/auth/")) {
    clearCustomerSession();
    renderAccountBtn();
  }
  if (!r.ok) { const e = new Error(d.error || "Something went wrong"); e.status = r.status; e.code = d.code || ""; throw e; }
  return d;
}
function saveCustomerSession(token, user) {
  S.authToken = token || "";
  S.user = user || null;
  ls.set("yc_auth", token && user ? { token, user } : null);
  try {
    if (token) localStorage.setItem("customerToken", token);
    else localStorage.removeItem("customerToken");
    if (user?.email) localStorage.setItem("customerEmail", user.email);
    else localStorage.removeItem("customerEmail");
  } catch { /* ignore */ }
}
function clearCustomerSession() {
  saveCustomerSession("", null);
}
function maskEmail(email) {
  const clean = String(email || "").trim();
  const [local, domain] = clean.split("@");
  if (!local || !domain) return clean;
  const shown = local.slice(0, Math.min(2, local.length));
  return `${shown}${"*".repeat(Math.max(2, local.length - shown.length))}@${domain}`;
}
function newId(prefix = "yc") {
  if (window.crypto?.randomUUID) return `${prefix}_${window.crypto.randomUUID()}`;
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

/* ---------- state ---------- */
const savedAuth = ls.get("yc_auth", null);
const savedCustomerToken = (() => { try { return localStorage.getItem("customerToken") || ""; } catch { return ""; } })();
const savedCustomerEmail = (() => { try { return localStorage.getItem("customerEmail") || ""; } catch { return ""; } })();
const S = {
  products: [], cats: [], cat: "all", collection: "", loaded: false, failed: false,
  settings: {
    whatsapp: "919035656708", instagram: "", email: "hello@yarnicorn.in", upiId: "7975370066@ybl",
    upiQrUrl: "/assets/images/upi-qr.jpg",
    deliveryCharge: 60, freeThreshold: 999, razorpayEnabled: false,
    paymentMethods: { razorpay: true, upiScanner: true, cod: true, upiOnDelivery: true }, featuredProductIds: [],
  },
  authToken: savedAuth?.token || savedCustomerToken || "",
  user: savedAuth?.user || (savedCustomerEmail ? { name: savedCustomerEmail.split("@")[0], email: savedCustomerEmail, phone: "" } : null),
  authMode: "login",
  authErr: "",
  authErrCode: "",
  loginEmailDraft: "",
  regFlow: { step: "form", name: "", email: "", phone: "", password: "", challengeToken: "", resendAt: 0, busy: false },
  resetFlow: { step: "email", email: "", challengeToken: "", resendAt: 0, busy: false },
  orderOtp: { challengeToken: "", maskedEmail: "", total: 0, resendAt: 0, busy: false, error: "" },
  pendingAction: null,
  myOrders: [],
  sel: {}, cart: ls.get("yc_cart", []),
  wishlist: ls.get("yc_wishlist", []),
  view: "cart", form: ls.get("yc_form", {}), order: null, rz: null, msg: "", busy: false, formErr: "",
  search: "", sort: "newest", quickId: null, galleryIndex: 0, galleryZoomed: false,
  locations: [], locationMessage: "", pinLookup: 0, deepLinkHandled: false,
  searchResults: [], searchOpenIndex: -1,
  idempotencyKey: "",
  paymentMethod: "upi_scanner",
};
if (!Array.isArray(S.wishlist)) S.wishlist = [];

const pById = (id) => S.products.find((p) => p.id === id);
const inCart = (id) => S.cart.filter((l) => l.id === id).reduce((t, l) => t + l.qty, 0);
const saveCart = () => ls.set("yc_cart", S.cart);
const saveWishlist = () => ls.set("yc_wishlist", S.wishlist);

function baseSellingPrice(p) {
  return Number(p.discountPrice) > 0 && Number(p.discountPrice) < Number(p.price) ? Number(p.discountPrice) : Number(p.price);
}
function groupsFor(p) {
  if (Array.isArray(p.options)) return p.options;
  if (Array.isArray(p.colors) && p.colors.length) return [{ name: "Colour", values: p.colors.map((name) => ({ name, extraPrice: 0 })) }];
  return [];
}
function defaultOptions(p) {
  return Object.fromEntries(groupsFor(p).map((group) => [group.name, group.values[0]?.name || ""]));
}
function selectionFor(p, key = p.id) {
  const selection = S.sel[key] || (S.sel[key] = { options: defaultOptions(p), qty: 1, note: "" });
  const defaults = defaultOptions(p);
  if (!selection.options || typeof selection.options !== "object") selection.options = defaults;
  for (const [name, value] of Object.entries(defaults)) {
    const group = groupsFor(p).find((entry) => entry.name === name);
    if (group && !group.values.some((entry) => entry.name === selection.options?.[name])) selection.options[name] = value;
  }
  selection.options = Object.fromEntries(Object.entries(defaults).map(([name, value]) => [name, selection.options?.[name] || value]));
  selection.qty = Math.max(1, Number(selection.qty) || 1);
  selection.note = String(selection.note || "").slice(0, 80);
  return selection;
}
function unitPrice(p, selected = {}) {
  return baseSellingPrice(p) + groupsFor(p).reduce((sum, group) => {
    const option = group.values.find((entry) => entry.name === selected[group.name]);
    return sum + (option?.extraPrice || 0);
  }, 0);
}
function originalUnitPrice(p, selected = {}) {
  return Number(p.price) + groupsFor(p).reduce((sum, group) => {
    const option = group.values.find((entry) => entry.name === selected[group.name]);
    return sum + (option?.extraPrice || 0);
  }, 0);
}
function optionsMarkup(p, selected, scope, disabled = false) {
  return groupsFor(p).map((group, index) => {
    const id = `${scope}-${p.id}-${index}`;
    return `<label class="option-field" for="${esc(id)}"><span>${esc(group.name)}</span><select id="${esc(id)}" data-option-group="${esc(group.name)}" aria-label="${esc(group.name)} for ${esc(p.name)}" ${disabled ? "disabled" : ""}>${group.values.map((option) => `<option value="${esc(option.name)}"${option.name === selected[group.name] ? " selected" : ""}>${esc(option.name)}${option.extraPrice ? ` (+${inr(option.extraPrice)})` : ""}</option>`).join("")}</select></label>`;
  }).join("");
}
function optionsText(options) {
  return Object.entries(options || {}).map(([name, value]) => `${name}: ${value}`).join(" · ");
}

function syncCart() {
  const used = {};
  S.cart = S.cart.filter((l) => {
    const p = pById(l.id);
    if (!p || p.stock <= 0 || p.active === false) return false;
    l.options = { ...defaultOptions(p), ...(l.options || {}) };
    for (const group of groupsFor(p)) {
      if (!group.values.some((value) => value.name === l.options[group.name])) l.options[group.name] = group.values[0]?.name || "";
    }
    l.color = l.options.Colour || l.options.Color || l.color || "";
    l.note = p.allowNote ? String(l.note || "").slice(0, 80) : "";
    const room = p.stock - (used[l.id] || 0);
    if (room <= 0) return false;
    l.qty = Math.max(1, Math.min(l.qty, room));
    used[l.id] = (used[l.id] || 0) + l.qty;
    return true;
  });
  saveCart();
}
function totals() {
  let subtotal = 0;
  let savings = 0;
  for (const l of S.cart) {
    const p = pById(l.id);
    if (!p) continue;
    const sell = unitPrice(p, l.options);
    const orig = originalUnitPrice(p, l.options);
    subtotal += sell * l.qty;
    if (orig > sell) savings += (orig - sell) * l.qty;
  }
  const { deliveryCharge: dc, freeThreshold: ft } = S.settings;
  const giftWrap = S.cart.length && S.form.giftWrap ? 49 : 0;
  const delivery = !S.cart.length ? 0 : (ft > 0 && subtotal >= ft ? 0 : dc);
  return { subtotal, savings, giftWrap, delivery, total: subtotal + giftWrap + delivery };
}
function toast(msg) {
  const t = $("#toast"); if (!t) return;
  t.textContent = msg; t.classList.add("on");
  clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove("on"), 2600);
}

/* ---------- loading & settings ---------- */
async function load() {
  try {
    const [p, s] = await Promise.all([api("/products"), api("/settings")]);
    S.products = (p.products || []).filter((prod) => prod.active !== false);
    S.cats = p.categories || [];
    S.settings = { ...S.settings, ...s.settings };
    const availableIds = new Set(S.products.map((product) => product.id));
    S.wishlist = [...new Set(S.wishlist.filter((id) => availableIds.has(id)))];
    saveWishlist();
    chooseDefaultPaymentMethod();
    S.loaded = true; S.failed = false;
    syncCart(); applySettings(); renderNav(); renderChips(); renderCategories(); renderCollections(); renderSchema();
    if (!$("#grid").contains(document.activeElement)) renderGrid();
    renderCount();
    if (isOpen()) renderDrawer();
    if (!S.deepLinkHandled) {
      const qs = new URLSearchParams(location.search);
      const product = pById(qs.get("p"));
      if (product) openQuickView(product);
      const trackOrder = qs.get("track");
      const trackToken = qs.get("t");
      if (trackOrder && trackToken) openTrackDialog(trackOrder, trackToken);
      S.deepLinkHandled = true;
    }
  } catch {
    if (!S.loaded) { S.failed = true; renderGrid(); }
  }
}

function availablePaymentMethods() {
  const pm = S.settings.paymentMethods || {};
  const list = [];
  if (pm.razorpay !== false && S.settings.razorpayEnabled) list.push("razorpay");
  if (pm.upiScanner !== false) list.push("upi_scanner");
  if (pm.cod !== false) list.push("cod");
  if (pm.upiOnDelivery !== false) list.push("upi_on_delivery");
  return list;
}
function chooseDefaultPaymentMethod() {
  const avail = availablePaymentMethods();
  if (!avail.includes(S.paymentMethod)) S.paymentMethod = avail[0] || "upi_scanner";
}

function applySettings() {
  const { whatsapp, instagram, email } = S.settings;
  const wa = `https://wa.me/${whatsapp}`;
  if ($("#waBtn")) $("#waBtn").href = wa;
  if ($("#waFloat")) $("#waFloat").href = wa;
  if ($("#footerWa")) $("#footerWa").href = wa;
  if (instagram) {
    if ($("#igBtn")) $("#igBtn").href = instagram;
    if ($("#footerIg")) $("#footerIg").href = instagram;
  }
  if (email) {
    if ($("#mailBtn")) $("#mailBtn").href = "mailto:" + email;
    if ($("#mailText")) $("#mailText").textContent = email;
    if ($("#footerMail")) $("#footerMail").href = "mailto:" + email;
  }
  const threshold = Number(S.settings.freeThreshold) || 0;
  if ($("#announcement")) {
    $("#announcement").textContent = S.settings.announcement || `Free delivery above ₹${threshold} · Made to order, shipped across India`;
  }
  if ($("#customWa")) $("#customWa").href = `${wa}?text=${encodeURIComponent("Hi YARNICORN, I'd like to place a custom order.")}`;
  if ($("#updatesWa")) $("#updatesWa").href = `${wa}?text=${encodeURIComponent("Hi YARNICORN, please add me to updates.")}`;
  if ($("#year")) $("#year").textContent = new Date().getFullYear();
}

function renderSchema() {
  const origin = location.origin;
  $("#storeSchema").textContent = JSON.stringify({
    "@context": "https://schema.org", "@type": "Store", name: "YARNICORN",
    description: "Handmade crochet gifts stitched with love in India.", url: origin + "/",
  });
  $("#productSchema").textContent = JSON.stringify(S.products.map((p) => ({
    "@context": "https://schema.org", "@type": "Product", name: p.name, description: p.description,
    image: p.image ? `${origin}${p.image}` : undefined,
    offers: { "@type": "Offer", priceCurrency: "INR", price: baseSellingPrice(p), availability: p.stock > 0 ? "https://schema.org/InStock" : "https://schema.org/OutOfStock" },
  })));
}

/* ---------- nav, categories, collections, shop ---------- */
function renderNav() {
  const links = S.cats.map((c) => {
    const slug = typeof c === "string" ? c : c.slug;
    const name = typeof c === "string" ? c : c.name;
    return `<a href="#shop" data-nav-cat="${esc(slug)}">${esc(name)}</a>`;
  }).join("");
  $("#nav").innerHTML = `${links}<a href="#about">About Us</a><a href="#contact">Contact</a><a href="#track">Track Order</a><button type="button" class="nav-wishlist" id="navWishlist">♡ Wishlist <span class="count" id="mobileWishlistCount" aria-live="polite">${S.wishlist.length}</span></button><button type="button" class="nav-wishlist" id="navAccount">👤 My Account / Orders</button>`;
  if ($("#footerCategories")) $("#footerCategories").innerHTML = links;
}

function renderCategories() {
  const icons = { flowers: "🌸", keychains: "🔑", bags: "👜", scarves: "🧣", "spiderman-collection": "🕸️" };
  $("#categoryGrid").innerHTML = S.cats.map((c) => {
    const slug = typeof c === "string" ? c : c.slug;
    const name = typeof c === "string" ? c : c.name;
    const ps = S.products.filter((p) => p.category === slug);
    const photo = ps.find((p) => p.image)?.image;
    return `<button type="button" class="category-tile" data-cat="${esc(slug)}"><span class="category-art">${photo ? `<img src="${esc(photo)}" alt="${esc(name)}" loading="lazy">` : (icons[slug] || "🧶")}</span><strong>${esc(name)}</strong><small>${ps.length} piece${ps.length === 1 ? "" : "s"}</small></button>`;
  }).join("");
}

function collectionCard(p) {
  return `<article class="collection-card" data-id="${esc(p.id)}" role="button" tabindex="0" aria-label="Quick view ${esc(p.name)}"><span>${p.image ? `<img src="${esc(p.image)}" alt="${esc(p.name)}" loading="lazy">` : esc(p.emoji)}</span><div><strong>${esc(p.name)}</strong><small>${inr(baseSellingPrice(p))}</small></div></article>`;
}
function renderCollections() {
  const newest = [...S.products].sort((a, b) => (b.createdAt || b.updatedAt || 0) - (a.createdAt || a.updatedAt || 0)).slice(0, 4);
  const blocks = [
    ["Bestsellers", S.products.filter((p) => /bestseller/i.test(p.tag || "")).slice(0, 4), "bestsellers"],
    ["New in", newest, "newest"],
    ["Gift favourites", S.products.filter((p) => /gift favourite/i.test(p.tag || "")).slice(0, 4), "gift-favourites"],
  ].filter((x) => x[1].length);
  $("#collectionBlocks").innerHTML = blocks.map(([title, ps, key]) => `<section class="collection"><div class="collection-head"><h3>${esc(title)}</h3><button type="button" class="link" data-viewall="${esc(key)}">View all</button></div><div class="collection-grid">${ps.map(collectionCard).join("")}</div></section>`).join("");
}

function renderChips() {
  const cats = [{ slug: "all", name: "All" }, ...S.cats.map((c) => (typeof c === "string" ? { slug: c, name: c } : c))];
  $("#chips").innerHTML = cats.map((c) => `<button type="button" class="chip${c.slug === S.cat ? " on" : ""}" data-cat="${esc(c.slug)}" role="tab" aria-selected="${c.slug === S.cat}">${esc(c.name)}</button>`).join("");
}
function stockLabel(p) {
  if (p.stock <= 0) return `<span class="stock out">Out of stock</span>`;
  if (p.stock <= 5) return `<span class="stock low">Only ${p.stock} left</span>`;
  return `<span class="stock in">In stock</span>`;
}
function card(p, scope = "card") {
  const sel = selectionFor(p, `${scope}-${p.id}`);
  const avail = p.stock - inCart(p.id);
  sel.qty = Math.max(1, Math.min(sel.qty, Math.max(avail, 1)));
  const out = p.stock <= 0, maxed = !out && avail <= 0;
  const images = p.images?.length ? p.images : (p.image ? [p.image] : []);
  const sell = unitPrice(p, sel.options);
  const orig = originalUnitPrice(p, sel.options);
  const offPct = orig > sell ? Math.round(((orig - sell) / orig) * 100) : 0;
  const saved = S.wishlist.includes(p.id);

  return `<article class="card" data-id="${esc(p.id)}" data-scope="${esc(scope)}" data-img-idx="0">
    <div class="thumb-wrap">
      <button type="button" class="thumb quick-trigger" data-act="quick" aria-label="Quick view ${esc(p.name)}">
        ${images.length ? `<img class="photo-cover" src="${esc(images[0])}" alt="${esc(p.name)}" loading="lazy">${images[1] ? `<img class="photo-second" src="${esc(images[1])}" alt="" loading="lazy">` : ""}` : esc(p.emoji)}
        ${p.tag ? `<span class="tag">${esc(p.tag)}</span>` : ""}
        ${offPct > 0 ? `<span class="discount-badge">${offPct}% OFF</span>` : ""}
      </button>
      ${images.length > 1 ? `<button type="button" class="slide-btn prev" data-act="slide-prev" aria-label="Previous photo">‹</button><button type="button" class="slide-btn next" data-act="slide-next" aria-label="Next photo">›</button><span class="slide-count" aria-hidden="true">1/${images.length}</span>` : ""}
      <button type="button" class="wishlist-toggle${saved ? " saved" : ""}" data-act="wish" aria-label="${saved ? "Remove from" : "Add to"} wishlist" aria-pressed="${saved}">${saved ? "♥" : "♡"}</button>
    </div>
    <div class="card-body">
      <button type="button" class="card-title quick-trigger" data-act="quick">${esc(p.name)}</button>
      <div class="row" style="justify-content:space-between">
        <div class="price-wrap"><span class="price">${inr(sell)}</span>${orig > sell ? `<span class="price-old">${inr(orig)}</span>` : ""}</div>
        ${stockLabel(p)}
      </div>
      <p class="desc">${esc(p.description)}</p>
      <p class="delivery-note">${esc(p.estimatedDelivery || "Made in 3–7 days · Delivery in 4–8 days after dispatch")}</p>
      ${scope === "card" ? `<div class="product-options">${optionsMarkup(p, sel.options, scope, out || maxed)}</div>
      <div class="row">
        <div class="qty"><button type="button" data-act="minus" aria-label="Decrease" ${out || maxed ? "disabled" : ""}>−</button><span>${out || maxed ? 0 : sel.qty}</span><button type="button" data-act="plus" aria-label="Increase" ${out || maxed ? "disabled" : ""}>+</button></div>
        <span class="hint">${maxed ? "All available are in your cart" : ""}</span>
      </div>` : ""}
      <div class="card-actions">
        <button type="button" class="btn ghost" data-act="add" ${out || maxed ? "disabled" : ""}>${out ? "Out of stock" : "Add to Cart"}</button>
        <button type="button" class="btn primary" data-act="buy" ${out || maxed ? "disabled" : ""}>Buy Now</button>
      </div>
    </div>
  </article>`;
}
function renderGrid() {
  const g = $("#grid");
  if (S.failed) { g.innerHTML = `<p class="muted">We could not load the shop. <button type="button" class="btn small ghost" id="retry">Try again</button></p>`; return; }
  if (!S.loaded) {
    g.innerHTML = `<div class="skeletons">${Array.from({ length: 4 }, () => '<div class="card skeleton"><div class="thumb"></div><div class="card-body"><div class="sk-line"></div><div class="sk-line short"></div></div></div>').join("")}</div>`;
    return;
  }
  let list = S.products.filter((p) => S.cat === "all" || p.category === S.cat);
  if (S.collection === "bestsellers") list = list.filter((p) => /bestseller/i.test(p.tag || ""));
  else if (S.collection === "gift-favourites") list = list.filter((p) => /gift favourite/i.test(p.tag || ""));
  const q = S.search.trim().toLowerCase();
  if (q) list = list.filter((p) => `${p.name} ${p.description} ${p.category} ${p.tag} ${(p.tags || []).join(" ")}`.toLowerCase().includes(q));
  if (S.sort === "price-low") list.sort((a, b) => baseSellingPrice(a) - baseSellingPrice(b));
  if (S.sort === "price-high") list.sort((a, b) => baseSellingPrice(b) - baseSellingPrice(a));
  if (S.sort === "name") list.sort((a, b) => a.name.localeCompare(b.name));
  if (S.sort === "newest") list.sort((a, b) => (b.createdAt || b.updatedAt || 0) - (a.createdAt || a.updatedAt || 0));
  g.innerHTML = list.length ? list.map((p) => card(p, "card")).join("") : `<p class="stitched" style="grid-column:1/-1;text-align:center;">No pieces match this view. Try another category or search. 🧶</p>`;
}
function renderCount() {
  const count = S.cart.reduce((t, l) => t + l.qty, 0);
  if ($("#cartCount")) $("#cartCount").textContent = count;
  if ($("#mbnCartCount")) $("#mbnCartCount").textContent = count;
  if ($("#wishlistCount")) $("#wishlistCount").textContent = S.wishlist.length;
  if ($("#mbnWishlistCount")) $("#mbnWishlistCount").textContent = S.wishlist.length;
  if ($("#mobileWishlistCount")) $("#mobileWishlistCount").textContent = S.wishlist.length;
}

/* ---------- Cart & Wishlist ---------- */
function addToCart(p, sel) {
  const avail = p.stock - inCart(p.id);
  const qty = Math.min(sel.qty || 1, avail);
  if (qty <= 0) { toast(p.stock <= 0 ? `${p.name} is out of stock` : `Only ${p.stock} available`); return false; }
  const options = { ...sel.options };
  const note = p.allowNote ? String(sel.note || "").slice(0, 80) : "";
  const key = JSON.stringify(options);
  const line = S.cart.find((l) => l.id === p.id && JSON.stringify(l.options || {}) === key && (l.note || "") === note);
  if (line) line.qty += qty; else S.cart.push({ id: p.id, options, color: options.Colour || options.Color || "", note, qty });
  sel.qty = 1; saveCart(); renderGrid(); renderCount();
  return true;
}
function toggleWishlist(productId) {
  requireCustomerAuth(() => {
    const exists = S.wishlist.includes(productId);
    S.wishlist = exists ? S.wishlist.filter((id) => id !== productId) : [...S.wishlist, productId];
    saveWishlist(); renderGrid(); renderCount();
    toast(exists ? "Removed from wishlist" : "Saved to wishlist ♥");
    if (isOpen() && S.view === "wishlist") renderDrawer();
    if ($("#quickView").open && S.quickId) {
      const qwish = $("#quickBody [data-qwish]");
      if (qwish && S.quickId === productId) {
        const saved = S.wishlist.includes(productId);
        qwish.classList.toggle("saved", saved); qwish.setAttribute("aria-pressed", String(saved));
        qwish.textContent = saved ? "♥" : "♡";
      }
      renderQuickRecommendations(pById(S.quickId));
    }
  });
}
function addWishlistProduct(productId, qty = 1) {
  const product = pById(productId); if (!product) return false;
  const selection = selectionFor(product, `wishlist-${product.id}`);
  selection.qty = qty;
  return addToCart(product, selection);
}
function wishlistShareUrl() {
  const lines = S.wishlist.map((id) => pById(id)).filter(Boolean).map((product) => `${product.name}: ${location.origin}/?p=${encodeURIComponent(product.id)}`);
  return `https://wa.me/${S.settings.whatsapp}?text=${encodeURIComponent(`My YARNICORN wishlist:\n${lines.join("\n")}`)}`;
}

$("#chips").addEventListener("click", (e) => {
  const b = e.target.closest("[data-cat]"); if (!b) return;
  S.cat = b.dataset.cat; S.collection = ""; renderChips(); renderGrid();
});
function slideCardImage(cardEl, p, delta) {
  const images = p.images?.length ? p.images : (p.image ? [p.image] : []);
  if (images.length < 2) return;
  const cur = Number(cardEl.dataset.imgIdx || 0);
  const next = (cur + delta + images.length) % images.length;
  cardEl.dataset.imgIdx = String(next);
  const img = cardEl.querySelector(".photo-cover");
  if (img) img.src = images[next];
  const sec = cardEl.querySelector(".photo-second");
  if (sec) sec.src = images[(next + 1) % images.length];
  const count = cardEl.querySelector(".slide-count");
  if (count) count.textContent = `${next + 1}/${images.length}`;
}
$("#grid").addEventListener("click", (e) => {
  if (e.target.id === "retry") { load(); return; }
  const b = e.target.closest("[data-act]"); const c = e.target.closest(".card");
  if (!b || !c || b.tagName === "SELECT") return;
  const p = pById(c.dataset.id); if (!p) return;
  if (b.dataset.act === "slide-prev") { slideCardImage(c, p, -1); return; }
  if (b.dataset.act === "slide-next") { slideCardImage(c, p, 1); return; }
  const sel = selectionFor(p); const avail = p.stock - inCart(p.id);
  if (b.dataset.act === "wish") { toggleWishlist(p.id); return; }
  if (b.dataset.act === "minus") { sel.qty = Math.max(1, sel.qty - 1); $("span", c.querySelector(".qty")).textContent = sel.qty; }
  if (b.dataset.act === "plus") { if (sel.qty < avail) sel.qty++; else toast(`Only ${p.stock} available`); $("span", c.querySelector(".qty")).textContent = sel.qty; }
  if (b.dataset.act === "add" && addToCart(p, sel)) toast("Added to cart 🧶");
  if (b.dataset.act === "buy" && addToCart(p, sel)) openDrawer("checkout");
  if (b.dataset.act === "quick") openQuickView(p);
});
$("#grid").addEventListener("change", (e) => {
  if (!e.target.matches("[data-option-group]")) return;
  const c = e.target.closest(".card"); if (!c) return;
  const p = pById(c.dataset.id), sel = p && selectionFor(p);
  if (!p || !sel) return;
  sel.options[e.target.dataset.optionGroup] = e.target.value;
  $(".price", c).textContent = inr(unitPrice(p, sel.options));
});

function filterCategory(cat, collection = "") {
  S.cat = cat; S.collection = collection; S.search = "";
  if ($("#shopSearch")) $("#shopSearch").value = "";
  if ($("#clearShopSearch")) $("#clearShopSearch").hidden = true;
  if (collection === "newest") { S.sort = "newest"; if ($("#sortSelect")) $("#sortSelect").value = "newest"; }
  renderChips(); renderGrid();
  $("#shop")?.scrollIntoView({ behavior: "smooth", block: "start" });
}
$("#categoryGrid").addEventListener("click", (e) => { const b = e.target.closest("[data-cat]"); if (b) filterCategory(b.dataset.cat); });
$("#collectionBlocks").addEventListener("click", (e) => {
  const b = e.target.closest("[data-viewall]");
  if (b) {
    const v = b.dataset.viewall;
    if (v === "bestsellers" || v === "gift-favourites" || v === "newest") filterCategory("all", v); else filterCategory(v);
    return;
  }
  const cardEl = e.target.closest(".collection-card[data-id]");
  if (cardEl) { const p = pById(cardEl.dataset.id); if (p) openQuickView(p); }
});
document.addEventListener("click", (e) => {
  if (e.target.closest("#navWishlist")) { openDrawer("wishlist"); $("#nav").classList.remove("open"); $("#menuBtn").setAttribute("aria-expanded", "false"); return; }
  if (e.target.closest("#navAccount")) { $("#nav").classList.remove("open"); $("#menuBtn").setAttribute("aria-expanded", "false"); openAuthDialog(); return; }
  const a = e.target.closest("[data-nav-cat]");
  if (a) { filterCategory(a.dataset.navCat); $("#nav").classList.remove("open"); $("#menuBtn").setAttribute("aria-expanded", "false"); return; }
  if ($("#nav").classList.contains("open") && (!e.target.closest("#nav, #menuBtn") || e.target.closest("#nav a"))) {
    $("#nav").classList.remove("open");
    $("#menuBtn").setAttribute("aria-expanded", "false");
  }
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && $("#nav").classList.contains("open")) {
    $("#nav").classList.remove("open");
    $("#menuBtn").setAttribute("aria-expanded", "false");
  }
});

/* ---------- Search ---------- */
function toggleHeaderSearch(forceState) {
  const box = $("#headerSearch");
  const nextHidden = forceState !== undefined ? !forceState : !box.hidden;
  box.hidden = nextHidden;
  $("#searchBtn").setAttribute("aria-expanded", String(!nextHidden));
  if (!nextHidden) { $("#siteSearch").focus(); runHeaderSearch($("#siteSearch").value); }
}
$("#searchBtn").addEventListener("click", () => toggleHeaderSearch());
$("#mbnSearch")?.addEventListener("click", () => { window.scrollTo({ top: 0, behavior: "smooth" }); toggleHeaderSearch(true); });
$("#menuBtn").addEventListener("click", () => { const open = $("#nav").classList.toggle("open"); $("#menuBtn").setAttribute("aria-expanded", String(open)); });

let searchTimer = null;
async function runHeaderSearch(rawQuery) {
  const q = String(rawQuery || "").trim();
  $("#clearHeaderSearch").hidden = !q;
  const drop = $("#searchDropdown");
  if (!q) {
    S.searchResults = []; S.searchOpenIndex = -1;
    const popular = S.products.slice(0, 4);
    drop.innerHTML = popular.length ? `<div class="search-meta"><span>Popular pieces</span><span>${S.products.length} in shop</span></div>` + popular.map((p, i) => renderSearchItem(p, i)).join("") : "";
    return;
  }
  try {
    const data = await api(`/search?q=${encodeURIComponent(q)}&limit=8`);
    S.searchResults = data.products || []; S.searchOpenIndex = -1;
    drop.innerHTML = S.searchResults.length
      ? `<div class="search-meta"><span>${data.count} result${data.count === 1 ? "" : "s"}</span><span>Press Enter to view</span></div>` + S.searchResults.map((p, i) => renderSearchItem(p, i)).join("")
      : `<div class="search-empty">No results found for “<strong>${esc(q)}</strong>”.</div>`;
  } catch {
    const ql = q.toLowerCase();
    S.searchResults = S.products.filter((p) => `${p.name} ${p.category} ${p.description} ${p.tag}`.toLowerCase().includes(ql)).slice(0, 8);
    drop.innerHTML = S.searchResults.length
      ? `<div class="search-meta"><span>${S.searchResults.length} result(s)</span></div>` + S.searchResults.map((p, i) => renderSearchItem(p, i)).join("")
      : `<div class="search-empty">No results found for “<strong>${esc(q)}</strong>”.</div>`;
  }
}
function renderSearchItem(p, idx) {
  const catName = S.cats.find((c) => c.slug === p.category)?.name || p.category;
  return `<button type="button" class="search-item${idx === S.searchOpenIndex ? " active" : ""}" data-search-id="${esc(p.id)}"><span class="search-item-thumb">${p.image ? `<img src="${esc(p.image)}" alt="">` : esc(p.emoji)}</span><span><strong>${esc(p.name)}</strong><br><small class="muted">${esc(catName)}</small></span><strong>${inr(baseSellingPrice(p))}</strong></button>`;
}
$("#siteSearch").addEventListener("input", (e) => {
  S.search = e.target.value;
  if ($("#shopSearch")) $("#shopSearch").value = S.search;
  if ($("#clearShopSearch")) $("#clearShopSearch").hidden = !S.search.trim();
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => { runHeaderSearch(S.search); renderGrid(); }, 180);
});
$("#siteSearch").addEventListener("keydown", (e) => {
  const items = [...$("#searchDropdown").querySelectorAll(".search-item")];
  if (e.key === "Escape") { toggleHeaderSearch(false); $("#searchBtn").focus(); return; }
  if (!items.length) return;
  if (e.key === "ArrowDown") { e.preventDefault(); S.searchOpenIndex = (S.searchOpenIndex + 1) % items.length; items.forEach((el, i) => el.classList.toggle("active", i === S.searchOpenIndex)); }
  else if (e.key === "ArrowUp") { e.preventDefault(); S.searchOpenIndex = (S.searchOpenIndex - 1 + items.length) % items.length; items.forEach((el, i) => el.classList.toggle("active", i === S.searchOpenIndex)); }
  else if (e.key === "Enter") { e.preventDefault(); const t = items[S.searchOpenIndex >= 0 ? S.searchOpenIndex : 0]; const p = t && pById(t.dataset.searchId); if (p) { toggleHeaderSearch(false); openQuickView(p); } }
});
$("#searchDropdown").addEventListener("click", (e) => {
  const item = e.target.closest("[data-search-id]"); if (!item) return;
  const p = pById(item.dataset.searchId); if (p) { toggleHeaderSearch(false); openQuickView(p); }
});
$("#clearHeaderSearch").addEventListener("click", () => {
  $("#siteSearch").value = ""; S.search = "";
  if ($("#shopSearch")) $("#shopSearch").value = "";
  if ($("#clearShopSearch")) $("#clearShopSearch").hidden = true;
  runHeaderSearch(""); renderGrid(); $("#siteSearch").focus();
});
$("#shopSearch").addEventListener("input", (e) => {
  S.search = e.target.value; $("#clearShopSearch").hidden = !S.search.trim();
  clearTimeout(searchTimer); searchTimer = setTimeout(renderGrid, 150);
});
$("#clearShopSearch").addEventListener("click", () => { $("#shopSearch").value = ""; S.search = ""; $("#clearShopSearch").hidden = true; renderGrid(); $("#shopSearch").focus(); });
$("#sortSelect").addEventListener("change", (e) => { S.sort = e.target.value; renderGrid(); });

/* ---------- Quick View & "You May Also Love" ---------- */
function getYouMayAlsoLove(product) {
  const active = S.products.filter((p) => p.id !== product.id && p.active !== false);
  const price = baseSellingPrice(product);
  return active
    .map((p) => {
      const sameCat = p.category === product.category ? 10 : 0;
      const priceDiff = Math.abs(baseSellingPrice(p) - price);
      const priceScore = price > 0 ? Math.max(0, 3 - (priceDiff / Math.max(price, 250)) * 3) : 0;
      return { p, score: sameCat + priceScore + (p.stock > 0 ? 1 : 0) };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, 4)
    .map((x) => x.p);
}
function renderQuickGallery(p, images, active) {
  if (!images.length) return `<div class="quick-emoji">${esc(p.emoji)}</div>`;
  return `<div class="quick-zoom-wrap${S.galleryZoomed ? " zoomed" : ""}" id="quickZoomWrap" title="Click to zoom"><img class="quick-main-image" id="quickMainImage" src="${esc(images[active])}" alt="${esc(p.name)} photo ${active + 1}">${images.length > 1 ? `<button type="button" class="slide-btn prev" data-qslide="-1" aria-label="Previous photo">‹</button><button type="button" class="slide-btn next" data-qslide="1" aria-label="Next photo">›</button><span class="slide-count" aria-hidden="true">${active + 1}/${images.length}</span>` : ""}</div><div class="quick-thumbs" aria-label="Product photos">${images.map((src, i) => `<button type="button" class="quick-thumb${i === active ? " on" : ""}" data-gallery="${i}" aria-label="Show photo ${i + 1}" aria-pressed="${i === active}"><img src="${esc(src)}" alt="" loading="lazy"></button>`).join("")}</div>`;
}
function renderQuickRecommendations(product) {
  const container = $("#quickRecs"); if (!container || !product) return;
  const recs = getYouMayAlsoLove(product);
  container.innerHTML = recs.length
    ? `<div class="rec-block"><h3>You May Also Love</h3><div class="rec-grid">${recs.map((p) => card(p, "rec")).join("")}</div></div>`
    : "";
}
function openQuickView(p) {
  S.quickId = p.id; S.galleryIndex = 0; S.galleryZoomed = false;
  const images = p.images?.length ? p.images : (p.image ? [p.image] : []);
  const sel = selectionFor(p); const saved = S.wishlist.includes(p.id); const available = p.stock - inCart(p.id);
  const sell = unitPrice(p, sel.options), orig = originalUnitPrice(p, sel.options);
  const wa = `https://wa.me/${S.settings.whatsapp}?text=${encodeURIComponent(`Hi YARNICORN, I’m interested in ${p.name}. Could I ask about a custom order?`)}`;
  const category = S.cats.find((entry) => entry.slug === p.category)?.name || p.category;
  $("#quickBody").innerHTML = `<div class="quick-top"><div class="quick-gallery" id="quickGallery">${renderQuickGallery(p, images, 0)}</div><div class="quick-info"><button type="button" class="wishlist-toggle${saved ? " saved" : ""}" data-qwish aria-label="${saved ? "Remove from" : "Add to"} wishlist" aria-pressed="${saved}">${saved ? "♥" : "♡"}</button><p class="muted">${esc(category)}</p><h2 id="quickTitle">${esc(p.name)}</h2><div class="row"><div class="price-wrap"><strong class="price" id="quickPrice">${inr(sell)}</strong>${orig > sell ? `<span class="price-old" id="quickPriceOld">${inr(orig)}</span>` : ""}</div>${stockLabel(p)}</div><p>${esc(p.description)}</p><div class="detail-list">${p.materials ? `<div><strong>Materials:</strong> ${esc(p.materials)}</div>` : ""}${p.dimensions ? `<div><strong>Size:</strong> ${esc(p.dimensions)}</div>` : ""}${p.careInstructions ? `<div><strong>Care:</strong> ${esc(p.careInstructions)}</div>` : ""}<div><strong>Made to order:</strong> ${esc(p.estimatedDelivery || "3–7 days · Delivery in 4–8 days after dispatch")}</div></div><div class="product-options">${optionsMarkup(p, sel.options, "quick", available <= 0)}</div>${p.allowNote ? `<label class="option-field" for="quickNote"><span>Name or personalisation (optional)</span><input id="quickNote" data-qnote maxlength="80" value="${esc(sel.note)}" ${available <= 0 ? "disabled" : ""}></label>` : ""}<div class="qty quick-qty"><button type="button" data-qqty="-1" aria-label="Decrease quantity" ${available <= 0 || sel.qty <= 1 ? "disabled" : ""}>−</button><span id="quickQty">${Math.min(sel.qty, Math.max(available, 1))}</span><button type="button" data-qqty="1" aria-label="Increase quantity" ${available <= 0 || sel.qty >= available ? "disabled" : ""}>+</button></div><div class="stack" style="margin-top:.8rem"><button type="button" class="btn ghost" data-qadd="${esc(p.id)}" ${available <= 0 ? "disabled" : ""}>${p.stock <= 0 ? "Out of stock" : available <= 0 ? "Already in cart" : "Add to Cart"}</button><button type="button" class="btn primary" data-qbuy="${esc(p.id)}" ${available <= 0 ? "disabled" : ""}>Buy Now</button><a class="btn ghost" href="${esc(wa)}" data-qcustom target="_blank" rel="noopener">Ask about a custom order</a></div></div></div><div class="quick-recs" id="quickRecs"></div>`;
  renderQuickRecommendations(p);
  if (!$("#quickView").open) $("#quickView").showModal();
}
$("#quickClose").addEventListener("click", () => $("#quickView").close());
$("#quickView").addEventListener("click", (e) => { if (e.target === $("#quickView")) $("#quickView").close(); });
$("#quickBody").addEventListener("mousemove", (e) => {
  const wrap = e.target.closest("#quickZoomWrap.zoomed"); if (!wrap) return;
  const img = $("#quickMainImage"); if (!img) return;
  const r = wrap.getBoundingClientRect();
  img.style.transformOrigin = `${((e.clientX - r.left) / r.width) * 100}% ${((e.clientY - r.top) / r.height) * 100}%`;
});
$("#quickBody").addEventListener("click", (e) => {
  const qslide = e.target.closest("[data-qslide]");
  if (qslide) {
    const p = pById(S.quickId); if (!p) return;
    const images = p.images?.length ? p.images : (p.image ? [p.image] : []);
    if (images.length < 2) return;
    S.galleryIndex = (S.galleryIndex + Number(qslide.dataset.qslide) + images.length) % images.length;
    S.galleryZoomed = false;
    $("#quickGallery").innerHTML = renderQuickGallery(p, images, S.galleryIndex);
    return;
  }
  const zoomWrap = e.target.closest("#quickZoomWrap");
  if (zoomWrap) { S.galleryZoomed = !S.galleryZoomed; zoomWrap.classList.toggle("zoomed", S.galleryZoomed); return; }
  const thumb = e.target.closest("[data-gallery]");
  if (thumb) {
    const p = pById(S.quickId); if (!p) return;
    const images = p.images?.length ? p.images : (p.image ? [p.image] : []);
    S.galleryIndex = Number(thumb.dataset.gallery); S.galleryZoomed = false;
    $("#quickGallery").innerHTML = renderQuickGallery(p, images, S.galleryIndex); return;
  }
  if (e.target.closest("[data-qwish]")) { toggleWishlist(S.quickId); return; }
  const qtyButton = e.target.closest("[data-qqty]");
  if (qtyButton) {
    const p = pById(S.quickId), sel = p && selectionFor(p); if (!p || !sel) return;
    const available = p.stock - inCart(p.id);
    sel.qty = Math.max(1, Math.min(Math.max(available, 1), sel.qty + Number(qtyButton.dataset.qqty)));
    $("#quickQty").textContent = sel.qty;
    $("#quickBody").querySelectorAll("[data-qqty]").forEach((b) => { b.disabled = available <= 0 || (b.dataset.qqty === "-1" ? sel.qty <= 1 : sel.qty >= available); });
    return;
  }
  const b = e.target.closest("[data-qadd], [data-qbuy]");
  if (b) {
    const product = pById(b.dataset.qadd || b.dataset.qbuy);
    if (product && addToCart(product, selectionFor(product))) {
      toast("Added to cart 🧶"); $("#quickView").close();
      if (b.matches("[data-qbuy]")) openDrawer("checkout");
    }
    return;
  }
  const qCustom = e.target.closest("[data-qcustom]");
  if (qCustom) {
    e.preventDefault();
    const prod = pById(S.quickId);
    requireCustomerAuth(() => openCustomOrderDialog(prod?.name || ""));
    return;
  }
  const recCard = e.target.closest("#quickRecs .card");
  if (recCard) {
    const act = e.target.closest("[data-act]"), rp = pById(recCard.dataset.id);
    if (!rp || !act) return;
    if (act.dataset.act === "slide-prev") { slideCardImage(recCard, rp, -1); return; }
    if (act.dataset.act === "slide-next") { slideCardImage(recCard, rp, 1); return; }
    const sel = selectionFor(rp, `rec-${rp.id}`);
    if (act.dataset.act === "wish") toggleWishlist(rp.id);
    else if (act.dataset.act === "add" && addToCart(rp, sel)) toast("Added to cart 🧶");
    else if (act.dataset.act === "buy" && addToCart(rp, sel)) { $("#quickView").close(); openDrawer("checkout"); }
    else if (act.dataset.act === "quick") openQuickView(rp);
  }
});
let touchStartX = 0;
$("#quickBody").addEventListener("touchstart", (e) => {
  if (e.target.closest("#quickZoomWrap")) touchStartX = e.changedTouches[0].clientX;
}, { passive: true });
$("#quickBody").addEventListener("touchend", (e) => {
  if (!e.target.closest("#quickZoomWrap") || !touchStartX) return;
  const dx = e.changedTouches[0].clientX - touchStartX;
  touchStartX = 0;
  if (Math.abs(dx) < 36) return;
  const p = pById(S.quickId); if (!p) return;
  const images = p.images?.length ? p.images : (p.image ? [p.image] : []);
  if (images.length < 2) return;
  S.galleryIndex = (S.galleryIndex + (dx < 0 ? 1 : -1) + images.length) % images.length;
  S.galleryZoomed = false;
  $("#quickGallery").innerHTML = renderQuickGallery(p, images, S.galleryIndex);
}, { passive: true });
$("#quickBody").addEventListener("change", (e) => {
  if (!e.target.matches("[data-option-group]") || e.target.closest("#quickRecs")) return;
  const p = pById(S.quickId), sel = p && selectionFor(p); if (!p || !sel) return;
  sel.options[e.target.dataset.optionGroup] = e.target.value;
  $("#quickPrice").textContent = inr(unitPrice(p, sel.options));
  if ($("#quickPriceOld")) $("#quickPriceOld").textContent = inr(originalUnitPrice(p, sel.options));
});
$("#quickBody").addEventListener("input", (e) => {
  if (e.target.matches("[data-qnote]")) { const p = pById(S.quickId); if (p) selectionFor(p).note = e.target.value.slice(0, 80); }
});

/* ---------- Drawer, OTP, Checkout & Payments ---------- */
const isOpen = () => $("#drawer").classList.contains("on");
let drawerReturnFocus = null;
function applySavedAddress() {
  if (!S.user) return;
  const sa = S.user.savedAddress || {};
  if (!S.form.name) S.form.name = sa.name || S.user.name || "";
  if (!S.form.phone) S.form.phone = sa.phone || S.user.phone || "";
  if (!S.form.email) S.form.email = sa.email || S.user.email || "";
  if (!S.form.pin && sa.pin) S.form.pin = sa.pin;
  if (!S.form.locality && sa.locality) S.form.locality = sa.locality;
  if (!S.form.district && sa.district) S.form.district = sa.district;
  if (!S.form.state && sa.state) S.form.state = sa.state;
  if (!S.form.address && sa.address) S.form.address = sa.address;
  ls.set("yc_form", S.form);
}
function openDrawer(view) {
  const target = view || "cart";
  if ((target === "wishlist" || target === "checkout" || target === "orders") && !S.authToken) {
    requireCustomerAuth(() => openDrawer(target));
    return;
  }
  S.view = target; S.msg = ""; S.formErr = "";
  if (S.view === "checkout" && !S.cart.length) S.view = "cart";
  if (S.view === "checkout" && !S.idempotencyKey) S.idempotencyKey = newId("idem");
  if (S.view === "checkout" && S.user) applySavedAddress();
  drawerReturnFocus = document.activeElement;
  renderDrawer();
  $("#drawer").classList.add("on"); $("#overlay").classList.add("on");
  $("#drawer").setAttribute("aria-hidden", "false");
  $("#closeDrawer").focus();
}
function closeDrawer() {
  $("#drawer").classList.remove("on"); $("#overlay").classList.remove("on");
  $("#drawer").setAttribute("aria-hidden", "true");
  if (drawerReturnFocus instanceof HTMLElement) drawerReturnFocus.focus();
  drawerReturnFocus = null;
  if (S.view === "done" && (!S.order || S.order.paymentStatus === "Paid" || S.order.paymentMethod !== "razorpay")) S.view = "cart";
}
$("#cartBtn").addEventListener("click", () => openDrawer("cart"));
$("#wishlistBtn").addEventListener("click", () => openDrawer("wishlist"));
$("#mbnCart")?.addEventListener("click", () => openDrawer("cart"));
$("#mbnWishlist")?.addEventListener("click", () => openDrawer("wishlist"));
$("#closeDrawer").addEventListener("click", closeDrawer);
$("#overlay").addEventListener("click", closeDrawer);
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && isOpen()) closeDrawer(); });

function sumBox(t) {
  const left = S.settings.freeThreshold > 0 && t.subtotal < S.settings.freeThreshold ? S.settings.freeThreshold - t.subtotal : 0;
  return `<div class="sum"><div><span>Subtotal</span><span>${inr(t.subtotal)}</span></div>${t.savings > 0 ? `<div><span>Discount savings</span><span style="color:var(--ok)">−${inr(t.savings)}</span></div>` : ""}${t.giftWrap > 0 ? `<div><span>Gift Wrapping &amp; Note</span><span>${inr(t.giftWrap)}</span></div>` : ""}<div><span>Delivery</span><span>${t.delivery ? inr(t.delivery) : "Free"}</span></div><div class="total"><span>Total</span><span>${inr(t.total)}</span></div>${left ? `<p class="hint">Add ${inr(left)} more for free delivery.</p>` : ""}</div>`;
}
function renderDrawer() {
  const body = $("#drawerBody"), title = $("#drawerTitle"), t = totals();
  if (S.view === "wishlist") {
    title.textContent = "Your wishlist";
    const saved = S.wishlist.map((id) => pById(id)).filter(Boolean);
    if (!saved.length) {
      body.innerHTML = `<p class="muted" style="text-align:center;margin:2rem 0">Your wishlist is waiting for something lovely. 🧶</p><button type="button" class="btn primary" style="width:100%" data-d="close">Browse the shop</button>`;
      return;
    }
    body.innerHTML = `<div class="wishlist-actions"><button type="button" class="btn ghost" data-w="move-all">Move all in-stock to cart</button><div class="row"><button type="button" class="btn ghost small" style="flex:1" data-w="share">Share on WhatsApp</button><button type="button" class="btn ghost small" style="flex:1" data-w="clear">Clear wishlist</button></div></div>` + saved.map((p) => {
      const sel = selectionFor(p, `wishlist-${p.id}`); const available = p.stock - inCart(p.id);
      return `<article class="wishlist-line" data-id="${esc(p.id)}"><div class="mini">${p.image ? `<img src="${esc(p.image)}" alt="">` : esc(p.emoji)}</div><div><strong>${esc(p.name)}</strong><small>${inr(unitPrice(p, sel.options))} · ${p.stock > 0 ? `${p.stock} in stock` : "Out of stock"}</small><div class="product-options">${optionsMarkup(p, sel.options, "wishlist")}</div><div class="row" style="margin-top:.4rem"><button type="button" class="btn primary small" data-w="add" data-id="${esc(p.id)}" ${available <= 0 ? "disabled" : ""}>Add to cart</button><button type="button" class="link-btn" data-w="remove" data-id="${esc(p.id)}">Remove</button></div></div></article>`;
    }).join("");
  } else if (S.view === "cart") {
    title.textContent = "Your cart";
    if (!S.cart.length) { body.innerHTML = `<p class="muted" style="text-align:center;margin:2rem 0">Your cart is empty 🧶</p><button type="button" class="btn primary" style="width:100%" data-d="close">Browse the shop</button>`; return; }
    body.innerHTML = S.cart.map((l, i) => {
      const p = pById(l.id); if (!p) return ""; const price = unitPrice(p, l.options);
      return `<div class="line"><div class="mini">${p.image ? `<img src="${esc(p.image)}" alt="">` : esc(p.emoji)}</div><div><strong>${esc(p.name)}</strong><small>${esc(optionsText(l.options))} · ${inr(price)}${l.note ? `<br>Personalisation: ${esc(l.note)}` : ""}</small><div class="qty" style="margin-top:.3rem"><button type="button" data-d="minus" data-i="${i}" aria-label="Decrease">−</button><span>${l.qty}</span><button type="button" data-d="plus" data-i="${i}" aria-label="Increase" ${inCart(p.id) >= p.stock ? "disabled" : ""}>+</button></div><button type="button" class="link-btn" data-d="del" data-i="${i}">Remove</button></div><strong>${inr(price * l.qty)}</strong></div>`;
    }).join("") + sumBox(t) + `<div class="stack"><button type="button" class="btn primary" style="width:100%" data-d="checkout">Checkout</button><div class="row"><button type="button" class="btn ghost small" style="flex:1" data-d="close">Continue shopping</button><button type="button" class="btn ghost small" style="flex:1;color:var(--danger)" data-d="clear">Clear cart</button></div></div>`;
  } else if (S.view === "checkout") {
    title.textContent = "Checkout";
    const f = S.form, v = (k) => esc(f[k] || "");
    const fld = (k, label, input) => `<div class="field" data-f="${k}"><label for="f_${k}">${label}</label>${input}<div class="err"></div></div>`;
    const availPay = availablePaymentMethods();
    body.innerHTML = `<div class="checkout-stepper"><span class="step-pill done">Cart</span><span>→</span><span class="step-pill on">Details</span><span>→</span><span class="step-pill on">Payment</span></div><form id="coForm" novalidate>
      ${fld("name", "Full name", `<input id="f_name" name="name" autocomplete="name" maxlength="80" value="${v("name")}">`)}
      ${fld("phone", "Phone (10 digits)", `<input id="f_phone" name="phone" inputmode="numeric" autocomplete="tel" maxlength="14" value="${v("phone")}">`)}
      ${fld("email", "Email", `<input id="f_email" name="email" type="email" autocomplete="email" maxlength="120" value="${v("email")}">`)}
      ${fld("pin", "PIN code", `<input id="f_pin" name="pin" inputmode="numeric" maxlength="6" autocomplete="postal-code" value="${v("pin")}">`)}
      <p class="hint pin-status" id="pinStatus" aria-live="polite">${esc(S.locationMessage || "Enter your PIN code to find nearby post offices.")}</p>
      ${fld("locality", "Post office / area", `<select id="f_locality" name="locality" ${S.locations.length ? "" : "disabled"}><option value="">${S.locations.length ? "Choose your post office or area" : "Enter a valid PIN code first"}</option>${S.locations.map((loc, i) => `<option value="${i}"${loc.name === f.locality && loc.district === f.district && loc.state === f.state ? " selected" : ""}>${esc(loc.name)} — ${esc(loc.district)}, ${esc(loc.state)}</option>`).join("")}</select>`)}
      <div class="two-field-row">${fld("district", "District", `<input id="f_district" name="district" value="${v("district")}">`)}${fld("state", "State", `<input id="f_state" name="state" value="${v("state")}">`)}</div>
      ${fld("address", "House, street and landmark", `<textarea id="f_address" name="address" rows="3" maxlength="300" autocomplete="street-address">${v("address")}</textarea>`)}
      ${fld("notes", "Notes (optional)", `<textarea id="f_notes" name="notes" rows="2" maxlength="300">${v("notes")}</textarea>`)}
      <div class="gift-wrap-box">
        <label class="gift-wrap-toggle"><input type="checkbox" id="f_giftWrap" name="giftWrap" ${f.giftWrap ? "checked" : ""}> 🎁 Add Gift Wrapping &amp; Handwritten Note (+₹49)</label>
        <div id="giftNoteWrap" ${f.giftWrap ? "" : "hidden"} style="margin-top:.55rem">
          <input id="f_giftNote" name="giftNote" maxlength="200" placeholder="Write your handwritten gift message (optional)" value="${v("giftNote")}">
        </div>
      </div>
      <div class="field"><label>Payment method</label><div class="pay-methods">
        ${availPay.includes("razorpay") ? `<label class="pay-option${S.paymentMethod === "razorpay" ? " selected" : ""}"><input type="radio" name="paymentMethod" value="razorpay" ${S.paymentMethod === "razorpay" ? "checked" : ""}><div><strong>Online Payment (Razorpay)</strong><small>UPI, Debit/Credit cards, Net banking &amp; Wallets</small></div></label>` : ""}
        ${availPay.includes("upi_scanner") ? `<label class="pay-option${S.paymentMethod === "upi_scanner" ? " selected" : ""}"><input type="radio" name="paymentMethod" value="upi_scanner" ${S.paymentMethod === "upi_scanner" ? "checked" : ""}><div><strong>UPI QR Scanner (Prepaid)</strong><small>Scan our PhonePe / GPay / Paytm QR and confirm on WhatsApp</small></div></label>` : ""}
        ${availPay.includes("cod") ? `<label class="pay-option${S.paymentMethod === "cod" ? " selected" : ""}"><input type="radio" name="paymentMethod" value="cod" ${S.paymentMethod === "cod" ? "checked" : ""}><div><strong>Cash on Delivery</strong><small>Pay in cash when your order is delivered (local delivery)</small></div></label>` : ""}
        ${availPay.includes("upi_on_delivery") ? `<label class="pay-option${S.paymentMethod === "upi_on_delivery" ? " selected" : ""}"><input type="radio" name="paymentMethod" value="upi_on_delivery" ${S.paymentMethod === "upi_on_delivery" ? "checked" : ""}><div><strong>UPI on Delivery</strong><small>Place your order now and pay via UPI when delivered</small></div></label>` : ""}
      </div></div>
      ${sumBox(t)}<div class="msg" id="formErr" ${S.formErr ? "" : "hidden"}>${esc(S.formErr)}</div>
      <div class="stack"><button class="btn primary" type="submit" id="placeBtn" ${S.busy ? "disabled" : ""}>${S.paymentMethod === "razorpay" ? "Place order & pay" : "Confirm order"}</button><button class="btn ghost" type="button" data-d="cart">Back to cart</button></div></form>`;
    renderPincodeLocations();
    if (/^\d{6}$/.test(String(f.pin || "")) && !S.locations.length && !S.locationMessage) queuePincodeLookup(f.pin, true);
  } else if (S.view === "orders") {
    title.textContent = "My Orders";
    if (!S.myOrders.length) {
      body.innerHTML = `<p class="muted" style="text-align:center;margin:2rem 0">You haven't placed any orders yet. 🧶</p><button type="button" class="btn primary" style="width:100%" data-d="close">Browse the shop</button>`;
    } else {
      body.innerHTML = S.myOrders.map((o) => `<div class="my-order-card">
        <div class="row" style="justify-content:space-between"><strong>${esc(o.orderNo)}</strong><span class="pill ${esc(o.paymentStatus)}">${esc(o.paymentStatus)}</span></div>
        <div class="muted" style="margin:.25rem 0">Status: <strong>${esc(o.orderStatus)}</strong> · Total: <strong>${inr(o.total)}</strong></div>
        ${o.deliveryCode ? `<div>6-Digit Delivery Code: <strong style="color:var(--accent);letter-spacing:2px">${esc(o.deliveryCode)}</strong></div>` : ""}
        ${o.trackingId ? `<div>India Post Tracking: <strong>${esc(o.trackingId)}</strong></div>` : ""}
        <div class="muted" style="margin-top:.25rem">${o.items.map((i) => `${esc(i.name)} × ${i.qty}`).join(", ")}</div>
        <div class="row" style="margin-top:.5rem"><button type="button" class="btn small ghost" data-order-pdf="${esc(o.orderNo)}">Download Bill PDF</button></div>
      </div>`).join("") + `<button type="button" class="btn ghost" style="width:100%" data-d="close">Back to shop</button>`;
    }
  } else {
    renderDone(body, title);
  }
}
function pdfSafeText(str) {
  return String(str ?? "")
    .replace(/₹/g, "Rs. ")
    .replace(/[—–]/g, "-")
    .replace(/·/g, "-")
    .replace(/×/g, "x")
    .replace(/[^\x20-\x7E]/g, " ")
    .replace(/\\/g, "\\\\")
    .replace(/\(/g, "\\(")
    .replace(/\)/g, "\\)");
}
function wrapPdfLines(text, maxChars = 76) {
  const words = String(text ?? "").split(/\s+/).filter(Boolean);
  const lines = [];
  let line = "";
  for (const w of words) {
    if (!line) { line = w; continue; }
    if ((line + " " + w).length <= maxChars) line += " " + w;
    else { lines.push(line); line = w; }
  }
  if (line) lines.push(line);
  return lines.length ? lines : [""];
}
function buildOrderBillPdfBlob(o) {
  const destination = [o.customer?.address, o.customer?.locality, o.customer?.district, o.customer?.state].filter(Boolean).join(", ");
  const methodLabel = o.paymentMethod === "cod" ? "Cash on Delivery" : o.paymentMethod === "upi_on_delivery" ? "UPI on Delivery" : o.paymentMethod === "upi_scanner" ? "UPI QR Scanner" : "Razorpay";
  const subtotal = o.subtotal ?? Math.max(0, (o.total || 0) - (o.delivery || 0) - (o.giftWrapCharge || 0));
  const ops = [];
  const L = 40, R = 555, W = R - L;
  const text = (str, x, yPos, { size = 10, bold = false, rgb = "0.314 0.200 0.243" } = {}) => {
    ops.push(`${rgb} rg BT /${bold ? "F2" : "F1"} ${size} Tf 1 0 0 1 ${x} ${yPos} Tm (${pdfSafeText(str)}) Tj ET`);
  };
  const fillRect = (x, yPos, w, h, rgb) => {
    ops.push(`${rgb} rg ${x} ${yPos} ${w} ${h} re f`);
  };
  const strokeRect = (x, yPos, w, h, rgb, lw = 1, dash = "") => {
    ops.push(`${lw} w ${dash ? `[${dash}] 0 d ` : "[] 0 d "}${rgb} RG ${x} ${yPos} ${w} ${h} re S [] 0 d`);
  };

  // Soft ivory page card & outer border
  fillRect(24, 24, 547, 794, "1 0.973 0.961");
  strokeRect(24, 24, 547, 794, "0.918 0.718 0.773", 1.2, "5 3");

  // Deep Rose Header Banner
  fillRect(L, 738, W, 62, "0.651 0.302 0.412");
  text("YARNICORN", L + 16, 774, { size: 22, bold: true, rgb: "1 0.973 0.961" });
  text("Handmade Crochet Gifts - Made with Love in India", L + 16, 754, { size: 9.5, rgb: "0.969 0.863 0.890" });
  text("ORDER BILL", R - 95, 774, { size: 13, bold: true, rgb: "1 0.973 0.961" });
  text(o.orderNo || "", R - 115, 756, { size: 9.5, bold: true, rgb: "0.969 0.863 0.890" });

  // Order Metadata Card
  fillRect(L, 656, W, 70, "0.969 0.863 0.890");
  strokeRect(L, 656, W, 70, "0.918 0.718 0.773", 0.9);
  text(`Order No: ${o.orderNo}`, L + 12, 709, { size: 10.5, bold: true });
  text(`Date: ${new Date(o.createdAt || Date.now()).toLocaleString("en-IN")}`, L + 12, 692, { size: 9.5, rgb: "0.478 0.337 0.388" });
  text(`Order Status: ${o.orderStatus || "Order Placed"}`, L + 12, 675, { size: 9.5 });
  text(`Payment: ${methodLabel}`, L + 275, 709, { size: 10, bold: true });
  text(`Payment Status: ${o.paymentStatus}`, L + 275, 692, { size: 9.5, bold: true, rgb: o.paymentStatus === "Paid" ? "0.180 0.400 0.251" : "0.651 0.302 0.412" });
  if (o.utr) text(`UPI UTR: ${o.utr}`, L + 275, 675, { size: 9, rgb: "0.478 0.337 0.388" });
  else if (o.trackingId) text(`Tracking ID: ${o.trackingId}`, L + 275, 675, { size: 9, rgb: "0.478 0.337 0.388" });

  let y = 644;
  // 6-Digit Delivery Verification Code Banner
  if (o.deliveryCode) {
    fillRect(L, y - 46, W, 46, "0.992 0.937 0.953");
    strokeRect(L, y - 46, W, 46, "0.651 0.302 0.412", 1.3, "4 3");
    text("6-DIGIT DELIVERY VERIFICATION CODE", L + 150, y - 16, { size: 9, bold: true, rgb: "0.478 0.337 0.388" });
    text(String(o.deliveryCode).split("").join("  "), L + 195, y - 36, { size: 16, bold: true, rgb: "0.651 0.302 0.412" });
    y -= 58;
  }

  // Deliver To Card
  const addrLines = wrapPdfLines(`${destination} - ${o.customer?.pin || ""}`, 74);
  const noteLines = o.customer?.notes ? wrapPdfLines(`Note: ${o.customer.notes}`, 74) : [];
  const boxH = 42 + addrLines.length * 13 + noteLines.length * 12;
  fillRect(L, y - boxH, W, boxH, "1 1 1");
  strokeRect(L, y - boxH, W, boxH, "0.918 0.718 0.773", 0.9);
  text("DELIVER TO", L + 12, y - 15, { size: 9, bold: true, rgb: "0.651 0.302 0.412" });
  text(`${o.customer?.name || ""}  |  ${o.customer?.phone || ""}${o.customer?.email ? `  |  ${o.customer.email}` : ""}`, L + 12, y - 30, { size: 10, bold: true });
  let ay = y - 44;
  for (const ln of addrLines) { text(ln, L + 12, ay, { size: 9.5, rgb: "0.478 0.337 0.388" }); ay -= 13; }
  for (const ln of noteLines) { text(ln, L + 12, ay, { size: 9, rgb: "0.478 0.337 0.388" }); ay -= 12; }
  y -= boxH + 14;

  // Items Table Header
  fillRect(L, y - 22, W, 22, "0.651 0.302 0.412");
  text("ITEM & DETAILS", L + 10, y - 15, { size: 9, bold: true, rgb: "1 0.973 0.961" });
  text("QTY", R - 135, y - 15, { size: 9, bold: true, rgb: "1 0.973 0.961" });
  text("AMOUNT", R - 65, y - 15, { size: 9, bold: true, rgb: "1 0.973 0.961" });
  y -= 22;

  (o.items || []).forEach((item, idx) => {
    if (y < 140) return;
    const opts = optionsText(item.options || { Colour: item.color });
    const desc = `${idx + 1}. ${item.name}${opts ? ` (${opts})` : ""}`;
    const itemLines = wrapPdfLines(desc, 52);
    const pNoteLines = item.note ? wrapPdfLines(`Note: ${item.note}`, 50) : [];
    const rowH = Math.max(24, itemLines.length * 13 + pNoteLines.length * 11 + 10);
    fillRect(L, y - rowH, W, rowH, idx % 2 === 0 ? "1 1 1" : "0.992 0.953 0.965");
    strokeRect(L, y - rowH, W, rowH, "0.918 0.718 0.773", 0.5);
    let iy = y - 14;
    itemLines.forEach((ln, li) => { text(ln, L + 10, iy, { size: 9.5, bold: li === 0 }); iy -= 13; });
    pNoteLines.forEach((ln) => { text(ln, L + 18, iy, { size: 8.5, rgb: "0.478 0.337 0.388" }); iy -= 11; });
    text(String(item.qty || 1), R - 130, y - 15, { size: 9.5 });
    text(`Rs. ${(item.price || 0) * (item.qty || 1)}`, R - 68, y - 15, { size: 9.5, bold: true });
    y -= rowH;
  });

  y -= 14;
  // Totals Summary Card
  const sumRows = 2 + (o.giftWrapCharge ? 1 : 0);
  const sumH = sumRows * 16 + 34;
  if (y - sumH > 55) {
    const sx = R - 235, sw = 235;
    fillRect(sx, y - sumH, sw, sumH, "1 1 1");
    strokeRect(sx, y - sumH, sw, sumH, "0.918 0.718 0.773", 0.9);
    let sy = y - 16;
    text("Subtotal:", sx + 12, sy, { size: 9.5, rgb: "0.478 0.337 0.388" });
    text(`Rs. ${subtotal}`, R - 72, sy, { size: 9.5 });
    sy -= 16;
    if (o.giftWrapCharge) {
      text("Gift Wrapping:", sx + 12, sy, { size: 9.5, rgb: "0.478 0.337 0.388" });
      text(`Rs. ${o.giftWrapCharge}`, R - 72, sy, { size: 9.5 });
      sy -= 16;
    }
    text("Delivery:", sx + 12, sy, { size: 9.5, rgb: "0.478 0.337 0.388" });
    text(o.delivery ? `Rs. ${o.delivery}` : "Free", R - 72, sy, { size: 9.5 });
    fillRect(sx, y - sumH, sw, 26, "0.651 0.302 0.412");
    text("GRAND TOTAL", sx + 12, y - sumH + 9, { size: 10.5, bold: true, rgb: "1 0.973 0.961" });
    text(`Rs. ${o.total}`, R - 75, y - sumH + 9, { size: 11, bold: true, rgb: "1 0.973 0.961" });
    if (o.giftWrapCharge && o.giftNote) {
      text(`Gift Note: ${o.giftNote.slice(0, 42)}`, L, y - 16, { size: 9, rgb: "0.478 0.337 0.388" });
    }
  }

  // Footer
  text("Thank you for supporting handmade crochet in India - YARNICORN", L + 95, 42, { size: 9, bold: true, rgb: "0.651 0.302 0.412" });

  const stream = ops.join("\n");
  const objs = [
    "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
    "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
    "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R >>\nendobj\n",
    "4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
    "5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>\nendobj\n",
    `6 0 obj\n<< /Length ${stream.length} >>\nstream\n${stream}\nendstream\nendobj\n`,
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  for (const obj of objs) {
    offsets.push(pdf.length);
    pdf += obj;
  }
  const xrefPos = pdf.length;
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i < offsets.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF`;
  return new Blob([pdf], { type: "application/pdf" });
}
function downloadOrderBillPdf(o) {
  const blob = buildOrderBillPdfBlob(o);
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `YARNICORN-Bill-${o.orderNo}.pdf`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}
async function shareOrderBillPdf(o) {
  const blob = buildOrderBillPdfBlob(o);
  const file = new File([blob], `YARNICORN-Bill-${o.orderNo}.pdf`, { type: "application/pdf" });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try {
      await navigator.share({
        files: [file],
        title: `YARNICORN Bill ${o.orderNo}`,
        text: `Order ${o.orderNo} — Delivery Code: ${o.deliveryCode || ""}`,
      });
      return true;
    } catch { /* user cancelled or unsupported */ }
  }
  downloadOrderBillPdf(o);
  return false;
}
function printOrderBillHtml(o) {
  const w = window.open("", "_blank", "width=780,height=920");
  if (!w) { downloadOrderBillPdf(o); return; }
  const destination = [o.customer?.address, o.customer?.locality, o.customer?.district, o.customer?.state].filter(Boolean).join(", ");
  const methodLabel = o.paymentMethod === "cod" ? "Cash on Delivery" : o.paymentMethod === "upi_on_delivery" ? "UPI on Delivery" : o.paymentMethod === "upi_scanner" ? "UPI QR Scanner" : "Razorpay";
  const subtotal = o.subtotal ?? Math.max(0, (o.total || 0) - (o.delivery || 0) - (o.giftWrapCharge || 0));
  w.document.write(`<!doctype html><html><head><title>YARNICORN Bill ${esc(o.orderNo)}</title><style>body{font-family:'Segoe UI',Arial,sans-serif;padding:24px;background:#f7dce3;color:#50333e}.sheet{max-width:720px;margin:0 auto;background:#fff8f5;border:2px dashed #eab7c5;border-radius:22px;overflow:hidden;box-shadow:0 10px 30px rgba(80,51,62,.12)}.hdr{background:linear-gradient(135deg,#a64d69,#8c3b55);color:#fff8f5;padding:22px 26px;display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:12px}.hdr h1{margin:0;font-size:26px;letter-spacing:.06em}.hdr small{display:block;opacity:.9;font-size:12px;margin-top:2px}.badge{background:rgba(255,248,245,.18);border:1px solid rgba(255,248,245,.45);padding:6px 14px;border-radius:999px;font-weight:700;font-size:13px}.body{padding:22px 26px}.meta{display:grid;grid-template-columns:1fr 1fr;gap:12px;background:#f7dce3;border:1.5px dashed #eab7c5;border-radius:14px;padding:14px 16px;margin-bottom:16px;font-size:14px}.code-box{background:#fff0f4;border:2px dashed #a64d69;border-radius:14px;padding:12px;text-align:center;margin-bottom:16px}.code-val{font-size:26px;font-weight:800;letter-spacing:6px;color:#a64d69;margin-top:2px}.box{background:#fff;border:1.5px dashed #eab7c5;border-radius:14px;padding:14px 16px;margin-bottom:16px;font-size:14px}table{width:100%;border-collapse:collapse;margin-bottom:16px;background:#fff;border-radius:12px;overflow:hidden}th{background:#a64d69;color:#fff8f5;padding:10px 12px;text-align:left;font-size:13px}td{border-bottom:1px dashed #eab7c5;padding:10px 12px;font-size:14px}tr:nth-child(even) td{background:#fff8f5}.totals-wrap{display:flex;justify-content:flex-end}.totals{min-width:250px;background:#fff;border:1.5px dashed #eab7c5;border-radius:14px;overflow:hidden}.totals div{display:flex;justify-content:space-between;padding:8px 14px;font-size:14px;border-bottom:1px dashed #f3d7df}.totals .grand{background:#a64d69;color:#fff8f5;font-weight:800;font-size:16px;border:0}.foot{text-align:center;font-size:12px;color:#7a5663;margin:18px 0 8px}.actions{text-align:center;margin-top:14px}.btn{background:#a64d69;color:#fff;border:0;border-radius:999px;padding:10px 24px;font-size:14px;font-weight:700;cursor:pointer}@media print{body{background:#fff;padding:0}.sheet{box-shadow:none}.actions{display:none}}</style></head><body><div class="sheet"><div class="hdr"><div><h1>🧶 YARNICORN</h1><small>Handmade Crochet Gifts · Made with Love in India</small></div><div class="badge">ORDER BILL · ${esc(o.orderNo)}</div></div><div class="body"><div class="meta"><div><strong>Order No:</strong> ${esc(o.orderNo)}<br><strong>Date:</strong> ${esc(new Date(o.createdAt || Date.now()).toLocaleString("en-IN"))}<br><strong>Status:</strong> ${esc(o.orderStatus || "Order Placed")}</div><div><strong>Payment:</strong> ${esc(methodLabel)} (${esc(o.paymentStatus)})<br>${o.utr ? `<strong>UPI UTR:</strong> ${esc(o.utr)}<br>` : ""}${o.trackingId ? `<strong>India Post ID:</strong> ${esc(o.trackingId)}` : ""}</div></div>${o.deliveryCode ? `<div class="code-box"><div style="font-size:11px;font-weight:800;color:#7a5663;letter-spacing:1px">6-DIGIT DELIVERY VERIFICATION CODE</div><div class="code-val">${esc(o.deliveryCode)}</div></div>` : ""}<div class="box"><strong style="color:#a64d69">DELIVER TO</strong><br>${esc(o.customer?.name)} · ${esc(o.customer?.phone)}${o.customer?.email ? ` · ${esc(o.customer.email)}` : ""}<br>${esc(destination)} - ${esc(o.customer?.pin)}${o.customer?.notes ? `<br><em>Note: ${esc(o.customer.notes)}</em>` : ""}</div><table><thead><tr><th>Item</th><th>Options</th><th>Qty</th><th>Price</th><th>Amount</th></tr></thead><tbody>${(o.items || []).map((i) => `<tr><td><strong>${esc(i.name)}</strong>${i.note ? `<br><small>Note: ${esc(i.note)}</small>` : ""}</td><td>${esc(optionsText(i.options || { Colour: i.color }) || "—")}</td><td>${i.qty}</td><td>${inr(i.price || 0)}</td><td><strong>${inr((i.price || 0) * i.qty)}</strong></td></tr>`).join("")}</tbody></table><div class="totals-wrap"><div class="totals"><div><span>Subtotal</span><span>${inr(subtotal)}</span></div>${o.giftWrapCharge ? `<div><span>Gift Wrap &amp; Note</span><span>${inr(o.giftWrapCharge)}</span></div>` : ""}<div><span>Delivery</span><span>${o.delivery ? inr(o.delivery) : "Free"}</span></div><div class="grand"><span>Grand Total</span><span>${inr(o.total)}</span></div></div></div>${o.giftWrapCharge && o.giftNote ? `<p style="font-size:13px;color:#7a5663;margin-top:10px">🎁 <strong>Gift Note:</strong> ${esc(o.giftNote)}</p>` : ""}<p class="foot">Thank you for supporting handmade crochet in India · YARNICORN</p><div class="actions"><button id="printBtn" class="btn" type="button">Print / Save PDF</button></div></div></div></body></html>`);
  w.document.close();
  w.document.getElementById("printBtn")?.addEventListener("click", () => w.print());
}
function renderDone(body, title) {
  const o = S.order; if (!o) { S.view = "cart"; renderDrawer(); return; }
  title.textContent = "Order confirmed";
  const destination = [o.customer.address, o.customer.locality, o.customer.district, o.customer.state].filter(Boolean).join(", ");
  const st = S.settings, paid = o.paymentStatus === "Paid";
  const methodLabel = o.paymentMethod === "cod" ? "Cash on Delivery" : o.paymentMethod === "upi_on_delivery" ? "UPI on Delivery" : o.paymentMethod === "upi_scanner" ? "UPI QR Scanner" : "Razorpay";
  const subtotal = o.subtotal ?? Math.max(0, o.total - (o.delivery || 0));
  const itemLines = o.items.map((i, idx) => {
    const opts = optionsText(i.options || { Colour: i.color });
    const lineTotal = (i.price || 0) * i.qty;
    return `${idx + 1}. ${i.name}${opts ? ` (${opts})` : ""} × ${i.qty} = ${inr(lineTotal)}${i.note ? `\n   Note: ${i.note}` : ""}`;
  }).join("\n");
  const waMsg = [
    `*YARNICORN — ORDER BILL*`,
    `Order No: *${o.orderNo}*`,
    `Date: ${new Date(o.createdAt || Date.now()).toLocaleString("en-IN")}`,
    ...(o.deliveryCode ? [`6-Digit Delivery Code: *${o.deliveryCode}*`] : []),
    ``,
    `*Items:*`,
    itemLines,
    ``,
    `*Bill Summary:*`,
    `Subtotal: ${inr(subtotal)}`,
    ...(o.giftWrapCharge ? [`Gift Wrapping & Note: ${inr(o.giftWrapCharge)}${o.giftNote ? ` ("${o.giftNote}")` : ""}`] : []),
    `Delivery: ${o.delivery ? inr(o.delivery) : "Free"}`,
    `*Grand Total: ${inr(o.total)}*`,
    `Payment: ${methodLabel} (${o.paymentStatus})`,
    ...(o.utr ? [`UPI UTR: ${o.utr}`] : []),
    ``,
    `*Deliver To:*`,
    `${o.customer.name} · ${o.customer.phone}`,
    `${destination} - ${o.customer.pin}`,
    ...(o.customer.notes ? [`Notes: ${o.customer.notes}`] : []),
  ].join("\n");
  const wa = `https://wa.me/${st.whatsapp}?text=${encodeURIComponent(waMsg)}`;
  const upiLink = `upi://pay?pa=${encodeURIComponent(st.upiId)}&pn=${encodeURIComponent("YARNICORN")}&am=${o.total}&cu=INR&tn=${encodeURIComponent("Order " + o.orderNo)}`;
  const qrSrc = st.upiQrUrl || "/assets/images/upi-qr.jpg";
  let pay = "";
  if (!paid && o.paymentMethod === "razorpay" && S.rz) {
    pay = `<button type="button" class="btn primary" style="width:100%" data-d="paynow">Pay ${inr(o.total)} now</button>`;
  } else if (!paid && o.paymentMethod === "upi_scanner") {
    pay = `<div class="qr-box">
      <strong>Scan &amp; Pay ${inr(o.total)}</strong>
      <img src="${esc(qrSrc)}" alt="YARNICORN UPI QR Scanner">
      <p class="hint">UPI ID: <strong>${esc(st.upiId)}</strong> · Note: ${esc(o.orderNo)}</p>
      <a class="btn primary" style="width:100%;margin-top:.5rem" href="${esc(upiLink)}">Open UPI App to Pay</a>
      <div class="row" style="margin-top:.7rem"><input id="utrInput" placeholder="Enter 12-digit UPI UTR / Ref ID" maxlength="32" value="${esc(o.utr || "")}" aria-label="UPI Transaction ID"><button type="button" class="btn small ghost" id="saveUtrBtn">Save UTR</button></div>
      ${o.utr ? `<p class="hint" style="color:var(--ok);margin-top:.35rem">UTR saved: <strong>${esc(o.utr)}</strong></p>` : ""}
    </div>`;
  } else if (o.paymentMethod === "cod") {
    pay = `<div class="msg">Pay <strong>${inr(o.total)}</strong> in cash on delivery.</div>`;
  } else if (o.paymentMethod === "upi_on_delivery") {
    pay = `<div class="msg">Pay <strong>${inr(o.total)}</strong> via UPI when your order is delivered.</div>`;
  }
  const codeBox = o.deliveryCode ? `<div class="delivery-code-box">
    <div class="muted" style="font-size:.8rem;font-weight:800">YOUR 6-DIGIT DELIVERY CODE</div>
    <div class="delivery-code-value">${esc(o.deliveryCode)}</div>
    <small class="muted">Share this code with the delivery person to verify your parcel.</small>
  </div>` : "";
  const waConfirmBox = `<div class="wa-confirm-box">
    <strong>Confirm Your Order on WhatsApp</strong>
    <p class="hint" style="margin:.25rem 0 .6rem">Download your Bill PDF and send your order details${!paid && o.paymentMethod === "upi_scanner" ? " &amp; payment screenshot" : ""} to YARNICORN on WhatsApp.</p>
    <div class="stack">
      <a class="btn wa" style="width:100%" href="${esc(wa)}" target="_blank" rel="noopener"><svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12.04 2C6.51 2 2.04 6.47 2.04 12c0 1.77.46 3.5 1.34 5.02L2 22l5.12-1.34A9.96 9.96 0 0 0 12.04 22c5.52 0 10-4.48 10-10S17.56 2 12.04 2zm0 18.18c-1.56 0-3.09-.42-4.43-1.22l-.32-.19-3.04.8.81-2.96-.21-.33A8.16 8.16 0 0 1 3.86 12c0-4.51 3.67-8.18 8.18-8.18 4.51 0 8.18 3.67 8.18 8.18 0 4.51-3.67 8.18-8.18 8.18zm4.49-6.13c-.25-.12-1.45-.72-1.68-.8-.22-.08-.39-.12-.55.12-.16.25-.63.8-.78.96-.14.17-.29.19-.53.06-.25-.12-1.04-.38-1.98-1.22-.73-.65-1.22-1.46-1.37-1.71-.14-.25-.02-.38.11-.5.11-.11.25-.29.37-.43.12-.14.17-.25.25-.41.08-.17.04-.31-.02-.43-.06-.12-.55-1.33-.76-1.82-.2-.48-.4-.41-.55-.42h-.47c-.16 0-.43.06-.65.31-.22.25-.86.84-.86 2.04s.88 2.37 1 2.53c.12.17 1.73 2.64 4.19 3.7.59.25 1.04.4 1.4.51.59.19 1.12.16 1.54.1.47-.07 1.45-.59 1.65-1.16.2-.57.2-1.06.14-1.16-.06-.1-.22-.16-.47-.29z"/></svg> Confirm Order on WhatsApp</a>
      <div class="row">
        <button type="button" class="btn ghost small" style="flex:1" id="downloadBillPdfBtn">📄 Download Bill PDF</button>
        <button type="button" class="btn ghost small" style="flex:1" id="shareBillPdfBtn">📤 Share PDF</button>
        <button type="button" class="btn ghost small" style="flex:1" id="printBillBtn">🖨️ Print</button>
      </div>
    </div>
  </div>`;
  body.innerHTML = `<div class="done"><div class="big-emoji">${paid ? "🎉" : "🧶"}</div><h3>Order ${esc(o.orderNo)}</h3><p>Thank you for supporting handmade! Your order is being prepared with love.</p></div>${S.msg ? `<div class="msg">${esc(S.msg)}</div>` : ""}${codeBox}${pay}${waConfirmBox}<div class="box">${o.items.map((i) => `<div class="row" style="justify-content:space-between"><span>${esc(i.emoji)} ${esc(i.name)} (${esc(optionsText(i.options || { Colour: i.color }))}) × ${i.qty}</span><span>${inr(i.price * i.qty)}</span></div>`).join("")}<div class="sum"><div><span>Delivery</span><span>${o.delivery ? inr(o.delivery) : "Free"}</span></div><div class="total"><span>Total</span><span>${inr(o.total)}</span></div></div></div><div class="box"><strong>Delivering to</strong><br>${esc(o.customer.name)}, ${esc(o.customer.phone)}<br>${esc(destination)} - ${esc(o.customer.pin)}</div><p>Method: <strong>${esc(methodLabel)}</strong> · Payment: <span class="pill ${esc(o.paymentStatus)}">${esc(o.paymentStatus)}</span></p><div class="stack" style="margin-top:.8rem"><button type="button" class="btn ghost" data-d="close">Continue shopping</button></div>`;
}

$("#drawerBody").addEventListener("click", async (e) => {
  if (e.target.id === "downloadBillPdfBtn" && S.order) {
    downloadOrderBillPdf(S.order);
    toast("Bill PDF downloaded! Attach it in WhatsApp.");
    return;
  }
  if (e.target.id === "shareBillPdfBtn" && S.order) {
    const shared = await shareOrderBillPdf(S.order);
    if (!shared) toast("Bill PDF downloaded! Attach it in WhatsApp.");
    return;
  }
  if (e.target.id === "printBillBtn" && S.order) {
    printOrderBillHtml(S.order);
    return;
  }
  const orderPdfBtn = e.target.closest("[data-order-pdf]");
  if (orderPdfBtn) {
    const ord = S.myOrders.find((x) => x.orderNo === orderPdfBtn.dataset.orderPdf);
    if (ord) { downloadOrderBillPdf(ord); toast("Bill PDF downloaded!"); }
    return;
  }
  if (e.target.id === "saveUtrBtn" && S.order) {
    const utr = String($("#utrInput")?.value || "").trim();
    if (!utr) { toast("Enter your UPI Transaction / UTR ID"); return; }
    try {
      e.target.disabled = true;
      const res = await api("/order/utr", { method: "POST", body: JSON.stringify({ orderNo: S.order.orderNo, utr }) });
      S.order = res.order;
      toast("UTR saved!");
      renderDrawer();
    } catch (err) { toast(err.message); e.target.disabled = false; }
    return;
  }
  const wish = e.target.closest("[data-w]");
  if (wish) {
    if (wish.dataset.w === "remove") toggleWishlist(wish.dataset.id);
    if (wish.dataset.w === "add" && addWishlistProduct(wish.dataset.id)) { toast("Added to cart 🧶"); renderDrawer(); }
    if (wish.dataset.w === "clear" && confirm("Clear wishlist?")) { S.wishlist = []; saveWishlist(); renderGrid(); renderCount(); renderDrawer(); }
    if (wish.dataset.w === "move-all") {
      let moved = 0;
      for (const id of S.wishlist) { const p = pById(id); const av = p ? p.stock - inCart(p.id) : 0; if (av > 0 && addWishlistProduct(id, av)) moved++; }
      toast(moved ? "In-stock wishlist pieces moved to cart" : "No wishlist pieces are in stock"); renderDrawer();
    }
    if (wish.dataset.w === "share") window.open(wishlistShareUrl(), "_blank", "noopener");
    return;
  }
  const b = e.target.closest("[data-d]"); if (!b) return;
  const i = +b.dataset.i, a = b.dataset.d, l = S.cart[i];
  if (a === "close") { closeDrawer(); $("#shop")?.scrollIntoView({ behavior: "smooth" }); }
  else if (a === "minus" && l) { l.qty = Math.max(1, l.qty - 1); saveCart(); renderDrawer(); renderCount(); renderGrid(); }
  else if (a === "plus" && l) { const p = pById(l.id); if (p && inCart(p.id) < p.stock) l.qty++; else toast("That is all we have in stock"); saveCart(); renderDrawer(); renderCount(); renderGrid(); }
  else if (a === "del" && l) { S.cart.splice(i, 1); saveCart(); renderDrawer(); renderCount(); renderGrid(); }
  else if (a === "clear" && confirm("Clear all items from your cart?")) { S.cart = []; saveCart(); renderDrawer(); renderCount(); renderGrid(); }
  else if (a === "checkout") { openDrawer("checkout"); }
  else if (a === "cart") { S.view = "cart"; renderDrawer(); }
  else if (a === "paynow") { S.msg = ""; startRazorpay(); }
});
$("#drawerBody").addEventListener("input", (e) => {
  if (e.target.name && S.view === "checkout" && e.target.name !== "paymentMethod" && e.target.name !== "giftWrap") {
    if (e.target.name === "pin") e.target.value = e.target.value.replace(/\D/g, "").slice(0, 6);
    S.form[e.target.name] = e.target.value; ls.set("yc_form", S.form);
    if (e.target.name === "pin") queuePincodeLookup(e.target.value);
  }
});
$("#drawerBody").addEventListener("change", (e) => {
  if (e.target.name === "giftWrap") {
    S.form.giftWrap = e.target.checked;
    ls.set("yc_form", S.form);
    renderDrawer();
    return;
  }
  if (e.target.name === "paymentMethod") { S.paymentMethod = e.target.value; renderDrawer(); return; }
  const option = e.target.closest("[data-option-group]");
  if (option) {
    const product = pById(e.target.closest("[data-id]")?.dataset.id); if (!product) return;
    const selection = selectionFor(product, `wishlist-${product.id}`);
    selection.options[option.dataset.optionGroup] = option.value;
    const price = option.closest(".wishlist-line")?.querySelector("small");
    if (price) price.textContent = `${inr(unitPrice(product, selection.options))} · ${product.stock > 0 ? `${product.stock} in stock` : "Out of stock"}`;
    return;
  }
  if (e.target.name !== "locality") return;
  const location = S.locations[Number(e.target.value)];
  S.form.locality = location?.name || ""; S.form.district = location?.district || ""; S.form.state = location?.state || "";
  if ($("#f_district")) $("#f_district").value = S.form.district;
  if ($("#f_state")) $("#f_state").value = S.form.state;
  ls.set("yc_form", S.form);
});
$("#drawerBody").addEventListener("submit", (e) => { e.preventDefault(); if (e.target.id === "coForm") placeOrder(); });

function validate(f) {
  const e = {}; let ph = String(f.phone || "").replace(/\D/g, "");
  if (ph.length === 12 && ph.startsWith("91")) ph = ph.slice(2);
  if (String(f.name || "").trim().length < 2) e.name = "Enter your name";
  if (!/^[6-9]\d{9}$/.test(ph)) e.phone = "Enter a valid 10-digit phone number";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(f.email || "").trim())) e.email = "Enter a valid email";
  if (String(f.address || "").trim().length < 10) e.address = "Enter your full address";
  if (!/^[1-9]\d{5}$/.test(String(f.pin || "").trim())) e.pin = "Enter a valid 6-digit PIN";
  if (S.locations.length > 1 && !f.locality) e.locality = "Choose your post office or area";
  return e;
}
function renderPincodeLocations() {
  const select = $("#f_locality"); if (!select) return;
  const index = S.locations.findIndex((loc) => loc.name === S.form.locality && loc.district === S.form.district && loc.state === S.form.state);
  select.innerHTML = `<option value="">${S.locations.length ? "Choose your post office or area" : "Enter a valid PIN code first"}</option>${S.locations.map((loc, i) => `<option value="${i}">${esc(loc.name)} — ${esc(loc.district)}, ${esc(loc.state)}</option>`).join("")}`;
  select.disabled = !S.locations.length; select.value = index >= 0 ? String(index) : "";
  const location = index >= 0 ? S.locations[index] : null;
  if ($("#f_district") && location?.district) $("#f_district").value = location.district;
  if ($("#f_state") && location?.state) $("#f_state").value = location.state;
  if ($("#pinStatus")) $("#pinStatus").textContent = S.locationMessage || "Enter your PIN code to find nearby post offices.";
}
function queuePincodeLookup(value, preserveSelection = false) {
  const pin = String(value || "").replace(/\D/g, ""), requestId = ++S.pinLookup;
  clearTimeout(queuePincodeLookup.timer); S.locations = [];
  if (!preserveSelection) { S.form.locality = ""; S.form.district = ""; S.form.state = ""; }
  S.locationMessage = pin.length === 6 ? "Looking up post offices…" : ""; renderPincodeLocations(); ls.set("yc_form", S.form);
  if (pin.length !== 6) return;
  queuePincodeLookup.timer = setTimeout(async () => {
    try {
      const { locations } = await api("/pincode?code=" + encodeURIComponent(pin));
      if (requestId !== S.pinLookup) return;
      S.locations = locations;
      if (locations.length >= 1) { S.form.locality = locations[0].name; S.form.district = locations[0].district; S.form.state = locations[0].state; S.locationMessage = "Location filled from PIN code."; }
      else S.locationMessage = "No post offices found. Enter your location manually.";
      renderPincodeLocations(); ls.set("yc_form", S.form);
    } catch { if (requestId === S.pinLookup) { S.locationMessage = "PIN lookup unavailable. Enter location manually."; renderPincodeLocations(); } }
  }, 350);
}
let otpCountdownTimer = null;
function startOtpTimer(renderFn, until) {
  clearInterval(otpCountdownTimer);
  const tick = () => {
    const left = Math.max(0, Math.ceil((until - Date.now()) / 1000));
    renderFn(left);
    if (left <= 0) clearInterval(otpCountdownTimer);
  };
  tick();
  otpCountdownTimer = setInterval(tick, 1000);
}

function renderOrderOtpDialog() {
  const body = $("#orderOtpBody");
  if (!body) return;
  const { maskedEmail, total, resendAt, busy, error } = S.orderOtp;
  const left = Math.max(0, Math.ceil((resendAt - Date.now()) / 1000));
  body.innerHTML = `<h2 id="orderOtpTitle">Confirm Your Order</h2>
    <p class="hint">We sent a 6-digit verification code to <strong>${esc(maskedEmail)}</strong> for your order of <strong>${inr(total)}</strong>.</p>
    <form id="orderOtpForm">
      <div class="field">
        <label for="o_otp_code">6-Digit Order OTP</label>
        <input id="o_otp_code" name="otp" class="otp-code-input" inputmode="numeric" autocomplete="one-time-code" pattern="\\d{6}" maxlength="6" placeholder="••••••" required>
      </div>
      <div class="otp-actions-row">
        <span class="muted">Expires in 5 minutes</span>
        <button type="button" class="auth-link-btn" id="resendOrderOtpBtn" ${left > 0 || busy ? "disabled" : ""}>${left > 0 ? `Resend OTP in ${left}s` : "Resend OTP"}</button>
      </div>
      <div class="msg" id="orderOtpErr" ${error ? "" : "hidden"}>${esc(error)}</div>
      <button type="submit" class="btn primary" style="width:100%" id="verifyOrderOtpBtn" ${busy ? "disabled" : ""}>${busy ? "Confirming order…" : "Verify & Place Order"}</button>
    </form>`;
}

function openOrderOtpDialog() {
  renderOrderOtpDialog();
  const dlg = $("#orderOtpDialog");
  if (dlg && !dlg.open) dlg.showModal();
  $("#o_otp_code")?.focus();
  startOtpTimer((left) => {
    const btn = $("#resendOrderOtpBtn");
    if (!btn) return;
    btn.disabled = left > 0 || S.orderOtp.busy;
    btn.textContent = left > 0 ? `Resend OTP in ${left}s` : "Resend OTP";
  }, S.orderOtp.resendAt);
}

async function requestOrderOtpForCheckout() {
  const d = await api("/orders/request-otp", {
    method: "POST",
    body: JSON.stringify({
      items: S.cart.map(({ id, color, options, note, qty }) => ({ id, color, options, note, qty })),
      giftWrap: !!S.form.giftWrap,
      paymentMethod: S.paymentMethod,
    }),
  });
  S.orderOtp = {
    challengeToken: d.orderChallengeToken,
    maskedEmail: maskEmail(S.user?.email || S.form.email),
    total: d.total,
    resendAt: Date.now() + 60 * 1000,
    busy: false,
    error: "",
  };
}

async function placeOrder() {
  if (S.busy) return;
  if (!S.authToken || !S.user) {
    requireCustomerAuth(() => placeOrder());
    return;
  }
  const errs = validate(S.form);
  document.querySelectorAll("#coForm .field").forEach((el) => { const m = errs[el.dataset.f] || ""; el.classList.toggle("bad", !!m); const er = $(".err", el); if (er) er.textContent = m; });
  const first = Object.keys(errs)[0]; if (first) { $("#f_" + first)?.focus(); return; }
  S.busy = true; const btn = $("#placeBtn"); if (btn) { btn.disabled = true; btn.textContent = "Sending order OTP…"; }
  try {
    await requestOrderOtpForCheckout();
    openOrderOtpDialog();
  } catch (err) {
    S.formErr = err.message; const box = $("#formErr"); if (box) { box.textContent = err.message; box.hidden = false; }
    if (err.status === 409 || err.status === 400) load();
  } finally {
    S.busy = false;
    if (btn) { btn.disabled = false; btn.textContent = S.paymentMethod === "razorpay" ? "Place order & pay" : "Confirm order"; }
  }
}

async function submitVerifiedOrder(otp) {
  if (S.orderOtp.busy) return;
  S.orderOtp.busy = true;
  S.orderOtp.error = "";
  renderOrderOtpDialog();
  try {
    const d = await api("/order", {
      method: "POST",
      body: JSON.stringify({
        otp,
        orderChallengeToken: S.orderOtp.challengeToken,
        customer: S.form,
        items: S.cart.map(({ id, color, options, note, qty }) => ({ id, color, options, note, qty })),
        giftWrap: !!S.form.giftWrap,
        giftNote: S.form.giftNote || "",
        paymentMethod: S.paymentMethod,
        idempotencyKey: S.idempotencyKey,
      }),
    });
    if (S.user) {
      S.user.savedAddress = {
        name: S.form.name, phone: S.form.phone, email: S.user.email || S.form.email,
        pin: S.form.pin, locality: S.form.locality, district: S.form.district,
        state: S.form.state, address: S.form.address,
      };
      saveCustomerSession(S.authToken, S.user);
    }
    clearInterval(otpCountdownTimer);
    $("#orderOtpDialog")?.close();
    S.order = d.order; S.rz = d.razorpay; S.cart = []; saveCart();
    S.idempotencyKey = ""; S.msg = ""; S.view = "done";
    renderCount(); renderDrawer(); load();
    if (d.razorpay) startRazorpay();
  } catch (err) {
    S.orderOtp.busy = false;
    S.orderOtp.error = err.message;
    renderOrderOtpDialog();
    $("#o_otp_code")?.focus();
  }
}

$("#orderOtpClose")?.addEventListener("click", () => { clearInterval(otpCountdownTimer); $("#orderOtpDialog")?.close(); });
$("#orderOtpDialog")?.addEventListener("click", (e) => { if (e.target === $("#orderOtpDialog")) { clearInterval(otpCountdownTimer); $("#orderOtpDialog").close(); } });
$("#orderOtpBody")?.addEventListener("click", async (e) => {
  if (e.target.id !== "resendOrderOtpBtn") return;
  S.orderOtp.busy = true; S.orderOtp.error = ""; renderOrderOtpDialog();
  try {
    await requestOrderOtpForCheckout();
    openOrderOtpDialog();
    toast("New order OTP sent to your email");
  } catch (err) {
    S.orderOtp.busy = false;
    S.orderOtp.error = err.message;
    renderOrderOtpDialog();
  }
});
$("#orderOtpBody")?.addEventListener("submit", async (e) => {
  if (e.target.id !== "orderOtpForm") return;
  e.preventDefault();
  const otp = String(new FormData(e.target).get("otp") || "").trim();
  if (!/^\d{6}$/.test(otp)) {
    S.orderOtp.error = "Enter the 6-digit OTP sent to your email.";
    renderOrderOtpDialog();
    $("#o_otp_code")?.focus();
    return;
  }
  await submitVerifiedOrder(otp);
});
function loadRzp() {
  if (window.Razorpay) return Promise.resolve();
  return new Promise((res, rej) => { const s = document.createElement("script"); s.src = "https://checkout.razorpay.com/v1/checkout.js"; s.onload = res; s.onerror = rej; document.head.appendChild(s); });
}
async function startRazorpay() {
  const o = S.order, z = S.rz; if (!o || !z) return;
  try { await loadRzp(); } catch { S.msg = "Could not open the payment window. Tap Pay now to retry."; renderDrawer(); return; }
  const rp = new window.Razorpay({
    key: z.keyId, amount: z.amount, currency: "INR", name: "YARNICORN", description: "Order " + o.orderNo, order_id: z.orderId,
    prefill: { name: o.customer.name, email: o.customer.email, contact: o.customer.phone },
    notes: { orderNo: o.orderNo }, theme: { color: getComputedStyle(document.documentElement).getPropertyValue("--accent").trim() },
    handler: async (r) => {
      try {
        const v = await api("/verify", { method: "POST", body: JSON.stringify({ orderNo: o.orderNo, razorpay_order_id: r.razorpay_order_id, razorpay_payment_id: r.razorpay_payment_id, razorpay_signature: r.razorpay_signature }) });
        S.order = v.order; S.msg = "";
      } catch { S.msg = `We received your payment but could not confirm it yet. Please WhatsApp us your order number ${o.orderNo}.`; }
      renderDrawer(); load();
    },
    modal: { ondismiss: () => { if (S.order.paymentStatus !== "Paid" && !S.msg) { S.msg = "Payment not completed. Your order is saved. Tap Pay now to finish."; renderDrawer(); } } },
  });
  rp.on("payment.failed", (r) => { S.msg = `Payment failed: ${r.error?.description || "please try again"}. Tap Pay now to retry.`; renderDrawer(); });
  rp.open();
}

/* ---------- Tracking ---------- */
const TRACK_STEPS = ["Order Placed", "Shipped", "Out for Delivery", "Delivered"];
function normalizeTrackStage(status) {
  if (TRACK_STEPS.includes(status)) return status;
  if (status === "Cancelled") return "Cancelled";
  return "Order Placed";
}
function formatShortTime(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
}
function renderTrackingDetails(o) {
  const stage = normalizeTrackStage(o.orderStatus || o.status);
  const idx = TRACK_STEPS.indexOf(stage);
  const history = Array.isArray(o.statusHistory) ? o.statusHistory : [];
  const timeFor = (st) => {
    const entry = [...history].reverse().find((h) => normalizeTrackStage(h.status) === st);
    return entry?.updatedAt ? formatShortTime(entry.updatedAt) : (st === "Order Placed" && o.createdAt ? formatShortTime(o.createdAt) : "");
  };
  const stepperHtml = stage === "Cancelled"
    ? `<div class="track-steps"><span class="track-step" style="background:var(--danger-bg);color:var(--danger)">Cancelled</span></div>`
    : `<div class="live-stepper">${TRACK_STEPS.map((st, i) => {
        const cls = i < idx ? "done" : i === idx ? "current" : "";
        const ts = timeFor(st);
        return `<div class="live-step ${cls}"><span class="step-dot">${i < idx ? "✓" : i + 1}</span><strong>${esc(st)}</strong>${ts ? `<small>${esc(ts)}</small>` : ""}</div>`;
      }).join("")}</div>`;
  const sh = o.shipment || null;
  const hasShipment = !!(sh && (sh.courierName || sh.trackingNumber || sh.trackingUrl));
  const shipmentHtml = hasShipment
    ? `<div class="shipment-card">
        <div><strong>Courier:</strong> ${esc(sh.courierName || "Courier")}</div>
        ${sh.trackingNumber ? `<div><strong>Tracking ID / AWB:</strong> <code>${esc(sh.trackingNumber)}</code></div>` : ""}
        ${sh.trackingUrl ? `<a class="btn primary small" style="margin-top:.55rem" href="${esc(sh.trackingUrl)}" target="_blank" rel="noopener noreferrer">Track via ${esc(sh.courierName || "Courier")} →</a>` : ""}
      </div>`
    : (o.trackingId ? `<div class="shipment-card"><strong>Tracking ID:</strong> <code>${esc(o.trackingId)}</code></div>` : "");
  const codeHtml = o.deliveryCode
    ? `<div class="delivery-code-card${stage === "Out for Delivery" ? " highlight" : ""}"><small class="muted">${stage === "Out for Delivery" ? "Share this code with your delivery partner" : "6-Digit Delivery Verification Code"}</small><strong>${esc(o.deliveryCode)}</strong></div>`
    : "";
  return `<div class="box">
    <div class="row" style="justify-content:space-between;align-items:center"><strong>Order #${esc(o.orderNo)}</strong><span class="pill ${esc(o.paymentStatus)}">${esc(o.paymentStatus)}</span></div>
    ${stepperHtml}
    ${shipmentHtml}
    ${codeHtml}
    <div style="margin-top:.6rem">${(o.items || []).map((i) => `${esc(i.name)}${i.options ? ` (${esc(optionsText(i.options))})` : ""} × ${i.qty}`).join(", ")}</div>
    <div style="margin-top:.35rem">Total: <strong>${inr(o.total)}</strong></div>
  </div>`;
}
async function openTrackDialog(orderId, token) {
  const dlg = $("#trackDialog");
  const body = $("#trackDialogBody");
  if (!dlg || !body) return;
  body.innerHTML = `<h2 id="trackDialogTitle">Live Order Tracking</h2><p class="muted">Loading order #${esc(orderId)}…</p>`;
  if (!dlg.open) dlg.showModal();
  try {
    const q = new URLSearchParams({ orderId, t: token });
    const { order } = await api("/orders/track?" + q);
    body.innerHTML = `<h2 id="trackDialogTitle">Live Order Tracking</h2>${renderTrackingDetails(order)}`;
  } catch (err) {
    body.innerHTML = `<h2 id="trackDialogTitle">Live Order Tracking</h2><p class="msg">${esc(err.message)}</p>`;
  }
}
$("#trackDialogClose")?.addEventListener("click", () => $("#trackDialog")?.close());
$("#trackDialog")?.addEventListener("click", (e) => { if (e.target === $("#trackDialog")) $("#trackDialog").close(); });
$("#trackForm").addEventListener("submit", async (e) => {
  e.preventDefault(); const f = e.target, out = $("#trackOut"), id = f.phone.value.trim();
  out.textContent = "Looking it up…";
  try {
    const q = new URLSearchParams({ order: f.order.value.trim() });
    if (id.includes("@")) q.set("email", id); else q.set("phone", id);
    const { order: o } = await api("/track?" + q);
    out.innerHTML = renderTrackingDetails(o);
  } catch (err) { out.textContent = err.message; }
});

/* ---------- Customer Auth & Custom Order Gate ---------- */
function renderAccountBtn() {
  const btn = $("#accountBtn");
  if (!btn) return;
  btn.textContent = S.user ? `👤 ${S.user.name.split(" ")[0]}` : "👤 Login";
}
function requireCustomerAuth(action) {
  if (S.authToken && S.user) { action(); return; }
  S.pendingAction = action;
  S.authErr = "";
  openAuthDialog();
}
function openAuthDialog() {
  renderAuthDialog();
  if (!$("#authDialog").open) $("#authDialog").showModal();
}
function pwToggleBtnHtml() {
  return `<button type="button" class="pw-toggle" aria-label="Show password" aria-pressed="false" title="Show password">
    <svg data-eye="open" width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>
    <svg data-eye="closed" width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" hidden><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94"/><path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19"/><line x1="1" y1="1" x2="23" y2="23"/></svg>
  </button>`;
}
function checkPasswordRules(pw) {
  const p = String(pw || "");
  return { len: p.length >= 8, letter: /[A-Za-z]/.test(p), num: /\d/.test(p) };
}
function updatePasswordChecklist(pw) {
  const r = checkPasswordRules(pw);
  const elLen = $("#pwRuleLen"), elLet = $("#pwRuleLetter"), elNum = $("#pwRuleNum");
  if (elLen) { elLen.classList.toggle("ok", r.len); elLen.querySelector("span").textContent = r.len ? "✓" : "○"; }
  if (elLet) { elLet.classList.toggle("ok", r.letter); elLet.querySelector("span").textContent = r.letter ? "✓" : "○"; }
  if (elNum) { elNum.classList.toggle("ok", r.num); elNum.querySelector("span").textContent = r.num ? "✓" : "○"; }
  return r.len && r.letter && r.num;
}
function renderAuthDialog() {
  const body = $("#authBody");
  if (!body) return;
  if (S.authToken && S.user) {
    body.innerHTML = `<h2 id="authTitle">Hi, ${esc(S.user.name || S.user.email)}</h2>
      <p class="muted">${S.user.phone ? `${esc(S.user.phone)} · ` : ""}${esc(S.user.email)}</p>
      <div class="stack" style="margin-top:1rem">
        <button type="button" class="btn primary" id="openMyOrdersBtn">View My Orders</button>
        <button type="button" class="btn ghost" id="customerLogoutBtn">Log out</button>
        <button type="button" class="btn ghost small" style="color:var(--danger)" id="customerDeleteBtn">Delete account</button>
      </div>`;
    return;
  }
  const mode = S.authMode;
  const notRegBtn = S.authErrCode === "USER_NOT_REGISTERED"
    ? `<button type="button" class="btn ghost small" id="switchToRegisterBtn" style="margin-top:.45rem;width:100%">Create an account with this email →</button>`
    : "";

  if (mode === "reset") {
    const isOtpStep = S.resetFlow.step === "otp";
    const left = Math.max(0, Math.ceil((S.resetFlow.resendAt - Date.now()) / 1000));
    body.innerHTML = `<h2 id="authTitle">Forgot Password</h2>
      <p class="hint">${isOtpStep ? `Enter the 6-digit reset code sent to <strong>${esc(maskEmail(S.resetFlow.email))}</strong> and choose a new password.` : "Enter your registered email to receive a 6-digit password reset code."}</p>
      ${!isOtpStep ? `<form id="forgotRequestForm">
        <div class="field"><label for="a_remail">Registered Email</label><input id="a_remail" name="email" type="email" autocomplete="email" required maxlength="120" value="${esc(S.resetFlow.email || S.loginEmailDraft)}" placeholder="you@example.com"></div>
        <div class="msg" id="authErr" ${S.authErr ? "" : "hidden"}>${esc(S.authErr)}</div>
        ${notRegBtn}
        <div class="stack" style="margin-top:.6rem">
          <button type="submit" class="btn primary" style="width:100%" id="authSubmitBtn" ${S.resetFlow.busy ? "disabled" : ""}>${S.resetFlow.busy ? "Sending code…" : "Send Reset Code"}</button>
          <button type="button" class="btn ghost small" data-auth-mode="login">← Back to Login</button>
        </div>
      </form>` : `<form id="forgotResetForm">
        <div class="field">
          <label for="a_reset_otp">6-Digit Reset Code</label>
          <input id="a_reset_otp" name="otp" class="otp-code-input" inputmode="numeric" autocomplete="one-time-code" pattern="\\d{6}" maxlength="6" placeholder="••••••" required>
        </div>
        <div class="otp-actions-row">
          <button type="button" class="auth-link-btn" id="changeResetEmailBtn">Change email</button>
          <button type="button" class="auth-link-btn" id="resendResetOtpBtn" ${left > 0 || S.resetFlow.busy ? "disabled" : ""}>${left > 0 ? `Resend in ${left}s` : "Resend Code"}</button>
        </div>
        <div class="field">
          <label for="a_pass">New Password</label>
          <div class="pw-wrap"><input id="a_pass" name="newPassword" type="password" autocomplete="new-password" required minlength="8" maxlength="100">${pwToggleBtnHtml()}</div>
          <ul class="pw-rules" aria-live="polite">
            <li id="pwRuleLen"><span>○</span> At least 8 characters</li>
            <li id="pwRuleLetter"><span>○</span> At least 1 letter (A–Z)</li>
            <li id="pwRuleNum"><span>○</span> At least 1 number (0–9)</li>
          </ul>
        </div>
        <div class="msg" id="authErr" ${S.authErr ? "" : "hidden"}>${esc(S.authErr)}</div>
        <button type="submit" class="btn primary" style="width:100%" id="authSubmitBtn" ${S.resetFlow.busy ? "disabled" : ""}>${S.resetFlow.busy ? "Updating password…" : "Reset Password & Login"}</button>
      </form>`}`;
    return;
  }

  if (mode === "register") {
    const isOtpStep = S.regFlow.step === "otp";
    const left = Math.max(0, Math.ceil((S.regFlow.resendAt - Date.now()) / 1000));
    body.innerHTML = `<h2 id="authTitle">Create Your Account</h2>
      <p class="hint">${isOtpStep ? `Enter the 6-digit code sent to <strong>${esc(maskEmail(S.regFlow.email))}</strong> to finish registration.` : "Verify your email once to create your YARNICORN account."}</p>
      <div class="auth-tabs">
        <button type="button" class="btn small ghost" data-auth-mode="login">Login</button>
        <button type="button" class="btn small primary" data-auth-mode="register">Register</button>
      </div>
      ${!isOtpStep ? `<form id="regRequestForm">
        <div class="field"><label for="a_name">Full name</label><input id="a_name" name="name" required maxlength="80" value="${esc(S.regFlow.name)}"></div>
        <div class="field"><label for="a_email">Email</label><input id="a_email" name="email" type="email" autocomplete="email" required maxlength="120" value="${esc(S.regFlow.email || S.loginEmailDraft)}" placeholder="you@example.com"></div>
        <div class="field"><label for="a_phone">Phone (10 digits)</label><input id="a_phone" name="phone" inputmode="numeric" required maxlength="14" value="${esc(S.regFlow.phone)}"></div>
        <div class="field">
          <label for="a_pass">Password</label>
          <div class="pw-wrap"><input id="a_pass" name="password" type="password" autocomplete="new-password" required minlength="8" maxlength="100" value="${esc(S.regFlow.password)}">${pwToggleBtnHtml()}</div>
          <ul class="pw-rules" aria-live="polite">
            <li id="pwRuleLen"><span>○</span> At least 8 characters</li>
            <li id="pwRuleLetter"><span>○</span> At least 1 letter (A–Z)</li>
            <li id="pwRuleNum"><span>○</span> At least 1 number (0–9)</li>
          </ul>
        </div>
        <div class="msg" id="authErr" ${S.authErr ? "" : "hidden"}>${esc(S.authErr)}</div>
        <button type="submit" class="btn primary" style="width:100%" id="authSubmitBtn" ${S.regFlow.busy ? "disabled" : ""}>${S.regFlow.busy ? "Sending code…" : "Send Verification Code"}</button>
      </form>` : `<form id="regVerifyForm">
        <div class="field">
          <label for="a_reg_otp">6-Digit Verification Code</label>
          <input id="a_reg_otp" name="otp" class="otp-code-input" inputmode="numeric" autocomplete="one-time-code" pattern="\\d{6}" maxlength="6" placeholder="••••••" required>
        </div>
        <div class="otp-actions-row">
          <button type="button" class="auth-link-btn" id="editRegDetailsBtn">Edit details</button>
          <button type="button" class="auth-link-btn" id="resendRegOtpBtn" ${left > 0 || S.regFlow.busy ? "disabled" : ""}>${left > 0 ? `Resend in ${left}s` : "Resend Code"}</button>
        </div>
        <div class="msg" id="authErr" ${S.authErr ? "" : "hidden"}>${esc(S.authErr)}</div>
        <button type="submit" class="btn primary" style="width:100%" id="authSubmitBtn" ${S.regFlow.busy ? "disabled" : ""}>${S.regFlow.busy ? "Creating account…" : "Verify & Create Account"}</button>
      </form>`}`;
    if (!isOtpStep && S.regFlow.password) updatePasswordChecklist(S.regFlow.password);
    return;
  }

  body.innerHTML = `<h2 id="authTitle">Login to YARNICORN</h2>
    <p class="hint">Sign in with your registered email and password.</p>
    <div class="auth-tabs">
      <button type="button" class="btn small primary" data-auth-mode="login">Login</button>
      <button type="button" class="btn small ghost" data-auth-mode="register">Register</button>
    </div>
    <form id="loginForm">
      <div class="field">
        <label for="a_login_email">Email address</label>
        <input id="a_login_email" name="email" type="email" autocomplete="email" required maxlength="120" value="${esc(S.loginEmailDraft)}" placeholder="you@example.com">
      </div>
      <div class="field">
        <div class="auth-row-between">
          <label for="a_login_pass" style="margin:0">Password</label>
          <button type="button" class="auth-link-btn" data-auth-mode="reset">Forgot Password?</button>
        </div>
        <div class="pw-wrap"><input id="a_login_pass" name="password" type="password" autocomplete="current-password" required minlength="6" maxlength="100">${pwToggleBtnHtml()}</div>
      </div>
      <div class="msg" id="authErr" ${S.authErr ? "" : "hidden"}>${esc(S.authErr)}</div>
      ${notRegBtn}
      <button type="submit" class="btn primary" style="width:100%;margin-top:.5rem" id="authSubmitBtn">Login</button>
    </form>`;
}
$("#accountBtn")?.addEventListener("click", openAuthDialog);
$("#authClose")?.addEventListener("click", () => { clearInterval(otpCountdownTimer); $("#authDialog").close(); });
$("#authDialog")?.addEventListener("click", (e) => { if (e.target === $("#authDialog")) { clearInterval(otpCountdownTimer); $("#authDialog").close(); } });
$("#authBody")?.addEventListener("input", (e) => {
  if (e.target.id === "a_pass" && (S.authMode === "register" || S.authMode === "reset")) {
    updatePasswordChecklist(e.target.value);
  }
  if (e.target.id === "a_login_email") {
    S.loginEmailDraft = e.target.value.trim();
  }
});
async function sendRegisterOtp() {
  S.regFlow.busy = true; S.authErr = ""; S.authErrCode = ""; renderAuthDialog();
  try {
    const res = await api("/auth/register/request-otp", {
      method: "POST",
      body: JSON.stringify({
        name: S.regFlow.name,
        email: S.regFlow.email,
        phone: S.regFlow.phone,
        password: S.regFlow.password,
      }),
    });
    S.regFlow.step = "otp";
    S.regFlow.challengeToken = res.challengeToken;
    S.regFlow.resendAt = Date.now() + 60 * 1000;
    S.regFlow.busy = false;
    renderAuthDialog();
    $("#a_reg_otp")?.focus();
    startOtpTimer((left) => {
      const btn = $("#resendRegOtpBtn");
      if (!btn) return;
      btn.disabled = left > 0 || S.regFlow.busy;
      btn.textContent = left > 0 ? `Resend in ${left}s` : "Resend Code";
    }, S.regFlow.resendAt);
    toast("Verification code sent to your email");
  } catch (err) {
    S.regFlow.busy = false; S.authErr = err.message; S.authErrCode = err.code || ""; renderAuthDialog();
  }
}
async function sendForgotPasswordOtp(email) {
  S.resetFlow.email = email;
  S.resetFlow.busy = true; S.authErr = ""; S.authErrCode = ""; renderAuthDialog();
  try {
    const res = await api("/auth/forgot-password/request-otp", {
      method: "POST",
      body: JSON.stringify({ email }),
    });
    S.resetFlow = { step: "otp", email, challengeToken: res.challengeToken, resendAt: Date.now() + 60 * 1000, busy: false };
    renderAuthDialog();
    $("#a_reset_otp")?.focus();
    startOtpTimer((left) => {
      const btn = $("#resendResetOtpBtn");
      if (!btn) return;
      btn.disabled = left > 0 || S.resetFlow.busy;
      btn.textContent = left > 0 ? `Resend in ${left}s` : "Resend Code";
    }, S.resetFlow.resendAt);
    toast("Password reset code sent to your email");
  } catch (err) {
    S.resetFlow.busy = false; S.authErr = err.message; S.authErrCode = err.code || ""; renderAuthDialog();
  }
}
$("#authBody")?.addEventListener("click", async (e) => {
  const pwBtn = e.target.closest(".pw-toggle");
  if (pwBtn) {
    const input = pwBtn.closest(".pw-wrap")?.querySelector("input");
    if (!input) return;
    const show = input.type === "password";
    input.type = show ? "text" : "password";
    pwBtn.setAttribute("aria-pressed", String(show));
    pwBtn.setAttribute("aria-label", show ? "Hide password" : "Show password");
    pwBtn.title = show ? "Hide password" : "Show password";
    const openIcon = pwBtn.querySelector('[data-eye="open"]');
    const closedIcon = pwBtn.querySelector('[data-eye="closed"]');
    if (openIcon) openIcon.hidden = show;
    if (closedIcon) closedIcon.hidden = !show;
    input.focus();
    return;
  }
  if (e.target.id === "switchToRegisterBtn") {
    clearInterval(otpCountdownTimer);
    S.regFlow.email = S.loginEmailDraft || S.resetFlow.email || S.regFlow.email;
    S.regFlow.step = "form";
    S.authMode = "register"; S.authErr = ""; S.authErrCode = "";
    renderAuthDialog();
    return;
  }
  if (e.target.id === "editRegDetailsBtn") {
    clearInterval(otpCountdownTimer);
    S.regFlow.step = "form"; S.regFlow.challengeToken = ""; S.authErr = "";
    renderAuthDialog();
    return;
  }
  if (e.target.id === "resendRegOtpBtn") {
    await sendRegisterOtp();
    return;
  }
  if (e.target.id === "changeResetEmailBtn") {
    clearInterval(otpCountdownTimer);
    S.resetFlow.step = "email"; S.resetFlow.challengeToken = ""; S.authErr = "";
    renderAuthDialog();
    return;
  }
  if (e.target.id === "resendResetOtpBtn") {
    await sendForgotPasswordOtp(S.resetFlow.email);
    return;
  }
  const modeBtn = e.target.closest("[data-auth-mode]");
  if (modeBtn) {
    clearInterval(otpCountdownTimer);
    S.authMode = modeBtn.dataset.authMode; S.authErr = ""; S.authErrCode = "";
    if (S.authMode === "reset") {
      S.resetFlow.step = "email";
      if (S.loginEmailDraft && !S.resetFlow.email) S.resetFlow.email = S.loginEmailDraft;
    }
    if (S.authMode === "register" && S.loginEmailDraft && !S.regFlow.email) {
      S.regFlow.email = S.loginEmailDraft;
    }
    renderAuthDialog();
    return;
  }
  if (e.target.id === "customerLogoutBtn") {
    clearCustomerSession(); S.myOrders = [];
    renderAccountBtn(); $("#authDialog").close(); toast("Logged out"); return;
  }
  if (e.target.id === "customerDeleteBtn") {
    if (!confirm("Delete your YARNICORN account permanently? This cannot be undone.")) return;
    e.target.disabled = true;
    try {
      await api("/auth/me", { method: "DELETE" });
      clearCustomerSession(); S.myOrders = [];
      renderAccountBtn(); $("#authDialog").close(); toast("Account deleted");
    } catch (err) { toast(err.message); e.target.disabled = false; }
    return;
  }
  if (e.target.id === "openMyOrdersBtn") {
    $("#authDialog").close();
    try { const res = await api("/my-orders"); S.myOrders = res.orders || []; } catch { S.myOrders = []; }
    openDrawer("orders");
  }
});
$("#authBody")?.addEventListener("submit", async (e) => {
  if (e.target.id === "loginForm") {
    e.preventDefault();
    const fd = new FormData(e.target);
    const email = String(fd.get("email") || "").trim().toLowerCase();
    const password = String(fd.get("password") || "");
    S.loginEmailDraft = email;
    const btn = $("#authSubmitBtn");
    if (btn) { btn.disabled = true; btn.textContent = "Logging in…"; }
    S.authErr = ""; S.authErrCode = "";
    try {
      const res = await api("/auth/login", { method: "POST", body: JSON.stringify({ email, password }) });
      saveCustomerSession(res.customerToken || res.token, res.user || res.customer);
      renderAccountBtn();
      $("#authDialog").close();
      toast(`Welcome back, ${(res.user?.name || res.customer?.name || "friend").split(" ")[0]}! 🧶`);
      const next = S.pendingAction; S.pendingAction = null;
      if (typeof next === "function") next();
    } catch (err) {
      S.authErr = err.message; S.authErrCode = err.code || "";
      renderAuthDialog();
    }
    return;
  }
  if (e.target.id === "regRequestForm") {
    e.preventDefault();
    const fd = new FormData(e.target);
    S.regFlow.name = String(fd.get("name") || "").trim();
    S.regFlow.email = String(fd.get("email") || "").trim().toLowerCase();
    S.regFlow.phone = String(fd.get("phone") || "").trim();
    S.regFlow.password = String(fd.get("password") || "");
    if (!updatePasswordChecklist(S.regFlow.password)) {
      S.authErr = "Password must be at least 8 characters and include at least 1 letter and 1 number.";
      const errEl = $("#authErr");
      if (errEl) { errEl.textContent = S.authErr; errEl.hidden = false; }
      return;
    }
    await sendRegisterOtp();
    return;
  }
  if (e.target.id === "regVerifyForm") {
    e.preventDefault();
    const otp = String(new FormData(e.target).get("otp") || "").trim();
    if (!/^\d{6}$/.test(otp)) {
      S.authErr = "Enter the 6-digit code sent to your email.";
      renderAuthDialog();
      $("#a_reg_otp")?.focus();
      return;
    }
    S.regFlow.busy = true; S.authErr = ""; renderAuthDialog();
    try {
      const res = await api("/auth/register/verify", {
        method: "POST",
        body: JSON.stringify({
          name: S.regFlow.name,
          email: S.regFlow.email,
          phone: S.regFlow.phone,
          password: S.regFlow.password,
          otp,
          challengeToken: S.regFlow.challengeToken,
        }),
      });
      clearInterval(otpCountdownTimer);
      saveCustomerSession(res.customerToken || res.token, res.user || res.customer);
      S.regFlow = { step: "form", name: "", email: "", phone: "", password: "", challengeToken: "", resendAt: 0, busy: false };
      S.authMode = "login";
      renderAccountBtn();
      $("#authDialog").close();
      toast(`Welcome to YARNICORN, ${(res.user?.name || res.customer?.name || "friend").split(" ")[0]}! 🧶`);
      const next = S.pendingAction; S.pendingAction = null;
      if (typeof next === "function") next();
    } catch (err) {
      S.regFlow.busy = false; S.authErr = err.message; S.authErrCode = err.code || "";
      renderAuthDialog();
      $("#a_reg_otp")?.focus();
    }
    return;
  }
  if (e.target.id === "forgotRequestForm") {
    e.preventDefault();
    const email = String(new FormData(e.target).get("email") || "").trim().toLowerCase();
    await sendForgotPasswordOtp(email);
    return;
  }
  if (e.target.id === "forgotResetForm") {
    e.preventDefault();
    const fd = new FormData(e.target);
    const otp = String(fd.get("otp") || "").trim();
    const newPassword = String(fd.get("newPassword") || "");
    if (!/^\d{6}$/.test(otp)) {
      S.authErr = "Enter the 6-digit reset code sent to your email.";
      renderAuthDialog();
      $("#a_reset_otp")?.focus();
      return;
    }
    if (!updatePasswordChecklist(newPassword)) {
      S.authErr = "Password must be at least 8 characters and include at least 1 letter and 1 number.";
      const errEl = $("#authErr");
      if (errEl) { errEl.textContent = S.authErr; errEl.hidden = false; }
      return;
    }
    S.resetFlow.busy = true; S.authErr = ""; renderAuthDialog();
    try {
      const res = await api("/auth/forgot-password/reset", {
        method: "POST",
        body: JSON.stringify({
          email: S.resetFlow.email,
          otp,
          challengeToken: S.resetFlow.challengeToken,
          newPassword,
        }),
      });
      clearInterval(otpCountdownTimer);
      saveCustomerSession(res.customerToken || res.token, res.user || res.customer);
      S.resetFlow = { step: "email", email: "", challengeToken: "", resendAt: 0, busy: false };
      S.authMode = "login";
      renderAccountBtn();
      $("#authDialog").close();
      toast(`Password updated! Welcome back, ${(res.user?.name || res.customer?.name || "friend").split(" ")[0]}! 🧶`);
      const next = S.pendingAction; S.pendingAction = null;
      if (typeof next === "function") next();
    } catch (err) {
      S.resetFlow.busy = false; S.authErr = err.message; S.authErrCode = err.code || "";
      renderAuthDialog();
      $("#a_reset_otp")?.focus();
    }
  }
});
function openCustomOrderDialog(prefillItem = "") {
  const dlg = $("#customOrderDialog");
  if (!dlg) return;
  if (prefillItem && $("#co_item")) $("#co_item").value = prefillItem;
  if (!dlg.open) dlg.showModal();
}
$("#customOrderClose")?.addEventListener("click", () => $("#customOrderDialog").close());
$("#customOrderDialog")?.addEventListener("click", (e) => { if (e.target === $("#customOrderDialog")) $("#customOrderDialog").close(); });
$("#customOrderForm")?.addEventListener("submit", (e) => {
  e.preventDefault();
  const fd = new FormData(e.target);
  const d = Object.fromEntries(fd.entries());
  const msg = [
    `*YARNICORN — CUSTOM ORDER REQUEST*`,
    `Customer: ${S.user?.name || "Customer"} (${S.user?.phone || ""})`,
    `Item / Idea: ${d.item || ""}`,
    d.colors ? `Preferred Colours: ${d.colors}` : "",
    d.budget ? `Approx. Budget: ₹${d.budget}` : "",
    d.targetDate ? `Needed By: ${d.targetDate}` : "",
    d.details ? `Details / Note: ${d.details}` : "",
  ].filter(Boolean).join("\n");
  $("#customOrderDialog").close();
  window.open(`https://wa.me/${S.settings.whatsapp}?text=${encodeURIComponent(msg)}`, "_blank", "noopener");
});
$("#customWa")?.addEventListener("click", (e) => {
  e.preventDefault();
  requireCustomerAuth(() => openCustomOrderDialog(""));
});

/* ---------- Customer Reviews ---------- */
S.reviews = [];
function renderReviews() {
  const grid = $("#reviewsGrid");
  if (!grid) return;
  if (!S.reviews.length) {
    grid.innerHTML = `<article class="stitched review-card"><div class="review-stars">★★★★★</div><strong>Be the first to review!</strong><p class="muted">Ordered a handmade piece? Tap "Write a Review" above to share your experience.</p></article>`;
    return;
  }
  grid.innerHTML = S.reviews.slice(0, 6).map((r) => `<article class="stitched review-card">
    <div class="review-stars" aria-label="${r.rating} out of 5 stars">${"★".repeat(r.rating)}${"☆".repeat(5 - r.rating)}</div>
    <strong>${esc(r.name)}</strong>
    ${r.productName ? `<small class="muted">${esc(r.productName)}</small>` : ""}
    <p style="margin:.2rem 0 0">${esc(r.comment)}</p>
  </article>`).join("");
}
async function loadReviews() {
  try {
    const d = await api("/reviews");
    S.reviews = d.reviews || [];
  } catch { S.reviews = []; }
  renderReviews();
}
$("#writeReviewBtn")?.addEventListener("click", () => {
  requireCustomerAuth(() => {
    const err = $("#reviewErr");
    if (err) { err.hidden = true; err.textContent = ""; }
    if (!$("#reviewDialog").open) $("#reviewDialog").showModal();
  });
});
$("#reviewClose")?.addEventListener("click", () => $("#reviewDialog").close());
$("#reviewDialog")?.addEventListener("click", (e) => { if (e.target === $("#reviewDialog")) $("#reviewDialog").close(); });
$("#reviewForm")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const fd = new FormData(e.target);
  const payload = Object.fromEntries(fd.entries());
  const btn = $("#reviewSubmitBtn"), err = $("#reviewErr");
  if (btn) { btn.disabled = true; btn.textContent = "Posting…"; }
  if (err) err.hidden = true;
  try {
    const res = await api("/reviews", { method: "POST", body: JSON.stringify(payload) });
    S.reviews.unshift(res.review);
    renderReviews();
    e.target.reset();
    $("#reviewDialog").close();
    toast("Thank you for your review! 🧶");
  } catch (ex) {
    if (err) { err.textContent = ex.message; err.hidden = false; }
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = "Post Review"; }
  }
});

/* ---------- start ---------- */
renderAccountBtn();
renderCount();
load();
loadReviews();
setInterval(load, 300000);
})();
