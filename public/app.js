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
  const r = await fetch("/api" + path, { headers: { "content-type": "application/json" }, ...opts });
  let d = {};
  try { d = await r.json(); } catch { /* ignore */ }
  if (!r.ok) { const e = new Error(d.error || "Something went wrong"); e.status = r.status; throw e; }
  return d;
}
function newId(prefix = "yc") {
  if (window.crypto?.randomUUID) return `${prefix}_${window.crypto.randomUUID()}`;
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

/* ---------- state ---------- */
const S = {
  products: [], cats: [], cat: "all", collection: "", loaded: false, failed: false,
  settings: {
    whatsapp: "919035656708", instagram: "", email: "hello@yarnicorn.in", upiId: "7975370066@ybl",
    deliveryCharge: 60, freeThreshold: 999, razorpayEnabled: false, emailOtpConfigured: false,
    paymentMethods: { razorpay: true, cod: true, upiOnDelivery: true }, featuredProductIds: [],
  },
  sel: {}, cart: ls.get("yc_cart", []),
  wishlist: ls.get("yc_wishlist", []),
  recentIds: ls.get("yc_recent", []),
  view: "cart", form: ls.get("yc_form", {}), order: null, rz: null, msg: "", busy: false, formErr: "",
  search: "", sort: "newest", quickId: null, galleryIndex: 0, galleryZoomed: false,
  locations: [], locationMessage: "", pinLookup: 0, deepLinkHandled: false,
  searchResults: [], searchOpenIndex: -1,
  checkoutSessionId: ls.get("yc_csid", "") || newId("cs"),
  idempotencyKey: "",
  otp: { sent: false, verified: false, email: "", token: "", cooldown: 0, timer: null, busy: false, msg: "", err: "" },
  paymentMethod: "razorpay",
};
ls.set("yc_csid", S.checkoutSessionId);
if (!Array.isArray(S.wishlist)) S.wishlist = [];
if (!Array.isArray(S.recentIds)) S.recentIds = [];

const pById = (id) => S.products.find((p) => p.id === id);
const inCart = (id) => S.cart.filter((l) => l.id === id).reduce((t, l) => t + l.qty, 0);
const saveCart = () => ls.set("yc_cart", S.cart);
const saveWishlist = () => ls.set("yc_wishlist", S.wishlist);
const saveRecent = () => ls.set("yc_recent", S.recentIds);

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
  const delivery = !S.cart.length ? 0 : (ft > 0 && subtotal >= ft ? 0 : dc);
  return { subtotal, savings, delivery, total: subtotal + delivery };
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
    S.recentIds = S.recentIds.filter((id) => availableIds.has(id));
    saveRecent();
    chooseDefaultPaymentMethod();
    S.loaded = true; S.failed = false;
    syncCart(); applySettings(); renderCategories(); renderShowcaseSections(); renderChips(); renderSchema();
    if (!$("#grid").contains(document.activeElement)) renderGrid();
    renderCount();
    if (isOpen()) renderDrawer();
    if (!S.deepLinkHandled) {
      const product = pById(new URLSearchParams(location.search).get("p"));
      if (product) openQuickView(product);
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
  if (pm.cod !== false) list.push("cod");
  if (pm.upiOnDelivery !== false) list.push("upi_on_delivery");
  return list;
}
function chooseDefaultPaymentMethod() {
  const avail = availablePaymentMethods();
  if (!avail.includes(S.paymentMethod)) S.paymentMethod = avail[0] || "cod";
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
    $("#announcement").textContent = S.settings.announcement || `Free delivery above ₹${threshold} · Handmade to order, shipped across India`;
  }
  if ($("#customWa")) $("#customWa").href = `${wa}?text=${encodeURIComponent("Hi YARNICORN, I'd like to place a custom order.")}`;
  if ($("#customGiftWa")) $("#customGiftWa").href = `${wa}?text=${encodeURIComponent("Hi YARNICORN, I'd love to order a customized crochet gift!")}`;
  if ($("#updatesWa")) $("#updatesWa").href = `${wa}?text=${encodeURIComponent("Hi YARNICORN, please add me to updates.")}`;
  if ($("#year")) $("#year").textContent = new Date().getFullYear();

  if ($("#footerCategories")) {
    $("#footerCategories").innerHTML = S.cats.map((c) => {
      const slug = typeof c === "string" ? c : c.slug;
      const name = typeof c === "string" ? c : c.name;
      return `<a href="#shop" data-nav-cat="${esc(slug)}">${esc(name)}</a>`;
    }).join("");
  }
}

function renderSchema() {
  const origin = location.origin;
  $("#storeSchema").textContent = JSON.stringify({
    "@context": "https://schema.org", "@type": "Store", name: "YARNICORN",
    description: "Handmade crochet bags, keychains, flowers, scarves and customized gifts stitched with love in India.",
    url: origin + "/",
  });
  $("#productSchema").textContent = JSON.stringify(S.products.map((p) => ({
    "@context": "https://schema.org", "@type": "Product", name: p.name, description: p.description,
    image: p.image ? `${origin}${p.image}` : undefined,
    offers: {
      "@type": "Offer", priceCurrency: "INR", price: baseSellingPrice(p),
      availability: p.stock > 0 ? "https://schema.org/InStock" : "https://schema.org/OutOfStock",
    },
  })));
}

/* ---------- rendering sections ---------- */
function renderCategories() {
  const icons = { flowers: "🌸", keychains: "🔑", bags: "👜", scarves: "🧣", "spiderman-collection": "🕸️" };
  $("#categoryGrid").innerHTML = S.cats.map((c) => {
    const slug = typeof c === "string" ? c : c.slug;
    const name = typeof c === "string" ? c : c.name;
    const ps = S.products.filter((p) => p.category === slug);
    const photo = ps.find((p) => p.image)?.image;
    return `<button type="button" class="category-tile" data-cat="${esc(slug)}">
      <span class="category-art">${photo ? `<img src="${esc(photo)}" alt="${esc(name)}" loading="lazy">` : (icons[slug] || "🧶")}</span>
      <strong>${esc(name)}</strong>
      <small>${ps.length} piece${ps.length === 1 ? "" : "s"}</small>
    </button>`;
  }).join("");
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
  const out = p.stock <= 0;
  const maxed = !out && avail <= 0;
  const images = p.images?.length ? p.images : (p.image ? [p.image] : []);
  const sell = unitPrice(p, sel.options);
  const orig = originalUnitPrice(p, sel.options);
  const offPct = orig > sell ? Math.round(((orig - sell) / orig) * 100) : 0;
  const saved = S.wishlist.includes(p.id);

  return `<article class="card" data-id="${esc(p.id)}" data-scope="${esc(scope)}">
    <div class="thumb-wrap">
      <button type="button" class="thumb quick-trigger" data-act="quick" aria-label="View details for ${esc(p.name)}">
        ${images.length ? `<img class="photo-cover" src="${esc(images[0])}" alt="${esc(p.name)}" loading="lazy">${images[1] ? `<img class="photo-second" src="${esc(images[1])}" alt="" loading="lazy">` : ""}` : esc(p.emoji)}
        ${p.tag ? `<span class="tag">${esc(p.tag)}</span>` : ""}
        ${offPct > 0 ? `<span class="discount-badge">${offPct}% OFF</span>` : ""}
      </button>
      <button type="button" class="wishlist-toggle${saved ? " saved" : ""}" data-act="wish" aria-label="${saved ? "Remove from" : "Add to"} wishlist" aria-pressed="${saved}">${saved ? "♥" : "♡"}</button>
    </div>
    <div class="card-body">
      <button type="button" class="card-title quick-trigger" data-act="quick">${esc(p.name)}</button>
      <div class="row" style="justify-content:space-between">
        <div class="price-wrap">
          <span class="price">${inr(sell)}</span>
          ${orig > sell ? `<span class="price-old">${inr(orig)}</span>` : ""}
        </div>
        ${stockLabel(p)}
      </div>
      <p class="desc">${esc(p.description)}</p>
      <p class="delivery-note">${esc(p.estimatedDelivery || "Made in 3–7 days · Delivery in 4–8 days")}</p>
      ${scope === "card" ? `<div class="product-options">${optionsMarkup(p, sel.options, scope, out || maxed)}</div>
      <div class="row">
        <div class="qty"><button type="button" data-act="minus" aria-label="Decrease" ${out || maxed ? "disabled" : ""}>−</button><span>${out || maxed ? 0 : sel.qty}</span><button type="button" data-act="plus" aria-label="Increase" ${out || maxed ? "disabled" : ""}>+</button></div>
        <span class="hint">${maxed ? "All in cart" : ""}</span>
      </div>` : ""}
      <div class="card-actions">
        <button type="button" class="btn ghost" data-act="add" ${out || maxed ? "disabled" : ""}>${out ? "Out of stock" : "Add to Cart"}</button>
        <button type="button" class="btn primary" data-act="buy" ${out || maxed ? "disabled" : ""}>Buy Now</button>
      </div>
    </div>
  </article>`;
}

function renderShowcaseSections() {
  const bestsellers = S.products.filter((p) => /bestseller/i.test(p.tag || "") || (p.tags || []).includes("bestseller"));
  const newest = [...S.products].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  const featured = S.products.filter((p) => p.featured || (S.settings.featuredProductIds || []).includes(p.id));
  const trending = S.products.filter((p) => /trending/i.test(p.tag || "") || (p.tags || []).includes("trending"));

  const pick = (primary, fallback) => (primary.length ? primary : fallback).slice(0, 4);
  if ($("#bestsellersGrid")) $("#bestsellersGrid").innerHTML = pick(bestsellers, S.products).map((p) => card(p, "best")).join("");
  if ($("#newArrivalsGrid")) $("#newArrivalsGrid").innerHTML = newest.slice(0, 4).map((p) => card(p, "new")).join("");
  if ($("#featuredGrid")) $("#featuredGrid").innerHTML = pick(featured, S.products).map((p) => card(p, "feat")).join("");
  if ($("#trendingGrid")) $("#trendingGrid").innerHTML = pick(trending, newest).map((p) => card(p, "trend")).join("");
}

function renderChips() {
  const cats = [{ slug: "all", name: "All" }, ...S.cats.map((c) => (typeof c === "string" ? { slug: c, name: c } : c))];
  $("#chips").innerHTML = cats.map((c) => `<button type="button" class="chip${c.slug === S.cat ? " on" : ""}" data-cat="${esc(c.slug)}" role="tab" aria-selected="${c.slug === S.cat}">${esc(c.name)}</button>`).join("");
}

function renderGrid() {
  const g = $("#grid");
  if (!S.loaded) {
    g.innerHTML = `<div class="skeletons">${Array.from({ length: 4 }, () => '<div class="card skeleton"><div class="thumb"></div><div class="card-body"><div class="sk-line"></div><div class="sk-line short"></div></div></div>').join("")}</div>`;
    return;
  }
  if (S.failed) {
    g.innerHTML = `<p class="muted">We could not load the shop. <button type="button" class="btn small ghost" id="retry">Try again</button></p>`;
    return;
  }
  let list = S.products.filter((p) => S.cat === "all" || p.category === S.cat);
  if (S.collection === "bestsellers") list = list.filter((p) => /bestseller/i.test(p.tag || "") || (p.tags || []).includes("bestseller"));
  else if (S.collection === "featured") list = list.filter((p) => p.featured || (S.settings.featuredProductIds || []).includes(p.id));
  else if (S.collection === "trending") list = list.filter((p) => /trending/i.test(p.tag || "") || (p.tags || []).includes("trending"));

  const q = S.search.trim().toLowerCase();
  if (q) {
    list = list.filter((p) => `${p.name} ${p.description} ${p.category} ${p.tag} ${(p.tags || []).join(" ")} ${p.materials}`.toLowerCase().includes(q));
  }
  if (S.sort === "price-low") list.sort((a, b) => baseSellingPrice(a) - baseSellingPrice(b));
  else if (S.sort === "price-high") list.sort((a, b) => baseSellingPrice(b) - baseSellingPrice(a));
  else if (S.sort === "name") list.sort((a, b) => a.name.localeCompare(b.name));
  else list.sort((a, b) => (b.createdAt || b.updatedAt || 0) - (a.createdAt || a.updatedAt || 0));

  if ($("#shopCountLabel")) $("#shopCountLabel").textContent = `${list.length} piece${list.length === 1 ? "" : "s"}`;
  g.innerHTML = list.length ? list.map((p) => card(p, "card")).join("") : `<div class="stitched" style="grid-column:1/-1;text-align:center;"><p class="muted">No pieces match your search or filter. Try another category or clear search. 🧶</p><button type="button" class="btn ghost small" id="resetFiltersBtn">Show all products</button></div>`;
}

function renderCount() {
  const count = S.cart.reduce((t, l) => t + l.qty, 0);
  if ($("#cartCount")) $("#cartCount").textContent = count;
  if ($("#mbnCartCount")) $("#mbnCartCount").textContent = count;
  if ($("#wishlistCount")) $("#wishlistCount").textContent = S.wishlist.length;
  if ($("#mbnWishlistCount")) $("#mbnWishlistCount").textContent = S.wishlist.length;
}

/* ---------- Cart & Wishlist Actions ---------- */
function addToCart(p, sel) {
  const avail = p.stock - inCart(p.id);
  const qty = Math.min(sel.qty || 1, avail);
  if (qty <= 0) {
    toast(p.stock <= 0 ? `${p.name} is out of stock` : `Only ${p.stock} available`);
    return false;
  }
  const options = { ...sel.options };
  const note = p.allowNote ? String(sel.note || "").slice(0, 80) : "";
  const key = JSON.stringify(options);
  const line = S.cart.find((l) => l.id === p.id && JSON.stringify(l.options || {}) === key && (l.note || "") === note);
  if (line) line.qty += qty;
  else S.cart.push({ id: p.id, options, color: options.Colour || options.Color || "", note, qty });
  sel.qty = 1;
  saveCart();
  renderShowcaseSections();
  renderGrid();
  renderCount();
  return true;
}

function toggleWishlist(productId) {
  const exists = S.wishlist.includes(productId);
  S.wishlist = exists ? S.wishlist.filter((id) => id !== productId) : [...S.wishlist, productId];
  saveWishlist();
  renderShowcaseSections();
  renderGrid();
  renderCount();
  toast(exists ? "Removed from wishlist" : "Saved to wishlist ♥");
  if (isOpen() && S.view === "wishlist") renderDrawer();
  if ($("#quickView").open && S.quickId) {
    const qwish = $("#quickBody [data-qwish]");
    if (qwish && S.quickId === productId) {
      const saved = S.wishlist.includes(productId);
      qwish.classList.toggle("saved", saved);
      qwish.setAttribute("aria-pressed", String(saved));
      qwish.textContent = saved ? "♥" : "♡";
    }
    renderQuickRecommendations(pById(S.quickId));
  }
}

function addWishlistProduct(productId, qty = 1) {
  const product = pById(productId);
  if (!product) return false;
  const selection = selectionFor(product, `wishlist-${product.id}`);
  selection.qty = qty;
  return addToCart(product, selection);
}

function wishlistShareUrl() {
  const lines = S.wishlist.map((id) => pById(id)).filter(Boolean)
    .map((product) => `${product.name}: ${location.origin}/?p=${encodeURIComponent(product.id)}`);
  return `https://wa.me/${S.settings.whatsapp}?text=${encodeURIComponent(`My YARNICORN wishlist:\n${lines.join("\n")}`)}`;
}

function handleCardGridInteraction(container) {
  if (!container) return;
  container.addEventListener("click", (e) => {
    if (e.target.id === "retry") { load(); return; }
    if (e.target.id === "resetFiltersBtn") { filterCategory("all"); return; }
    const b = e.target.closest("[data-act]");
    const c = e.target.closest(".card");
    if (!b || !c || b.tagName === "SELECT") return;
    const p = pById(c.dataset.id); if (!p) return;
    const scope = c.dataset.scope || "card";
    const sel = selectionFor(p, `${scope}-${p.id}`);
    const avail = p.stock - inCart(p.id);
    if (b.dataset.act === "wish") { toggleWishlist(p.id); return; }
    if (b.dataset.act === "minus") {
      sel.qty = Math.max(1, sel.qty - 1);
      const qEl = c.querySelector(".qty span"); if (qEl) qEl.textContent = sel.qty;
    }
    if (b.dataset.act === "plus") {
      if (sel.qty < avail) sel.qty++; else toast(`Only ${p.stock} available`);
      const qEl = c.querySelector(".qty span"); if (qEl) qEl.textContent = sel.qty;
    }
    if (b.dataset.act === "add" && addToCart(p, sel)) toast("Added to cart 🧶");
    if (b.dataset.act === "buy" && addToCart(p, sel)) openDrawer("checkout");
    if (b.dataset.act === "quick") openQuickView(p);
  });

  container.addEventListener("change", (e) => {
    if (!e.target.matches("[data-option-group]")) return;
    const c = e.target.closest(".card"); if (!c) return;
    const p = pById(c.dataset.id);
    const scope = c.dataset.scope || "card";
    const sel = p && selectionFor(p, `${scope}-${p.id}`);
    if (!p || !sel) return;
    sel.options[e.target.dataset.optionGroup] = e.target.value;
    const priceEl = $(".price", c);
    if (priceEl) priceEl.textContent = inr(unitPrice(p, sel.options));
  });
}

handleCardGridInteraction($("#grid"));
handleCardGridInteraction($("#bestsellersGrid"));
handleCardGridInteraction($("#newArrivalsGrid"));
handleCardGridInteraction($("#featuredGrid"));
handleCardGridInteraction($("#trendingGrid"));

$("#chips").addEventListener("click", (e) => {
  const b = e.target.closest("[data-cat]"); if (!b) return;
  S.cat = b.dataset.cat; S.collection = ""; renderChips(); renderGrid();
});

function filterCategory(cat, collection = "") {
  S.cat = cat;
  S.collection = collection;
  S.search = "";
  if ($("#shopSearch")) $("#shopSearch").value = "";
  if ($("#clearShopSearch")) $("#clearShopSearch").hidden = true;
  if (collection === "newest") {
    S.sort = "newest";
    if ($("#sortSelect")) $("#sortSelect").value = "newest";
  }
  renderChips();
  renderGrid();
  $("#shop")?.scrollIntoView({ behavior: "smooth", block: "start" });
}

$("#categoryGrid").addEventListener("click", (e) => {
  const b = e.target.closest("[data-cat]"); if (b) filterCategory(b.dataset.cat);
});
document.addEventListener("click", (e) => {
  const jump = e.target.closest("[data-jump-collection]");
  if (jump) { filterCategory("all", jump.dataset.jumpCollection); return; }
  const navCat = e.target.closest("[data-nav-cat]");
  if (navCat) {
    e.preventDefault();
    filterCategory(navCat.dataset.navCat);
    closeMobileNav();
  }
  if (e.target.closest("[data-nav-link]")) closeMobileNav();
});

/* ---------- Navigation & Search ---------- */
function closeMobileNav() {
  $("#nav")?.classList.remove("open");
  $("#menuBtn")?.setAttribute("aria-expanded", "false");
}
$("#menuBtn").addEventListener("click", () => {
  const open = $("#nav").classList.toggle("open");
  $("#menuBtn").setAttribute("aria-expanded", String(open));
});

function toggleHeaderSearch(forceState) {
  const box = $("#headerSearch");
  const nextHidden = forceState !== undefined ? !forceState : !box.hidden;
  box.hidden = nextHidden;
  $("#searchBtn").setAttribute("aria-expanded", String(!nextHidden));
  if (!nextHidden) {
    $("#siteSearch").focus();
    runHeaderSearch($("#siteSearch").value);
  }
}
$("#searchBtn").addEventListener("click", () => toggleHeaderSearch());
$("#mbnSearch")?.addEventListener("click", () => {
  window.scrollTo({ top: 0, behavior: "smooth" });
  toggleHeaderSearch(true);
});

let searchTimer = null;
async function runHeaderSearch(rawQuery) {
  const q = String(rawQuery || "").trim();
  $("#clearHeaderSearch").hidden = !q;
  const drop = $("#searchDropdown");
  if (!q) {
    S.searchResults = [];
    S.searchOpenIndex = -1;
    const popular = S.products.slice(0, 4);
    drop.innerHTML = popular.length
      ? `<div class="search-meta"><span>Popular pieces</span><span>${S.products.length} in catalog</span></div>` + popular.map((p, idx) => renderSearchItem(p, idx)).join("")
      : "";
    return;
  }
  try {
    const data = await api(`/search?q=${encodeURIComponent(q)}&limit=8`);
    S.searchResults = data.products || [];
    S.searchOpenIndex = -1;
    if (!S.searchResults.length) {
      drop.innerHTML = `<div class="search-empty">No products found for “<strong>${esc(q)}</strong>”. Try searching flowers, bags, keychains or gifts.</div>`;
      return;
    }
    drop.innerHTML = `<div class="search-meta"><span>${data.count} result${data.count === 1 ? "" : "s"} found</span><span>Press Enter to view</span></div>` +
      S.searchResults.map((p, idx) => renderSearchItem(p, idx)).join("");
  } catch {
    const ql = q.toLowerCase();
    S.searchResults = S.products.filter((p) => `${p.name} ${p.category} ${p.description} ${p.tag}`.toLowerCase().includes(ql)).slice(0, 8);
    drop.innerHTML = S.searchResults.length
      ? `<div class="search-meta"><span>${S.searchResults.length} result(s)</span></div>` + S.searchResults.map((p, idx) => renderSearchItem(p, idx)).join("")
      : `<div class="search-empty">No products found for “<strong>${esc(q)}</strong>”.</div>`;
  }
}

function renderSearchItem(p, idx) {
  const catName = S.cats.find((c) => c.slug === p.category)?.name || p.category;
  return `<button type="button" class="search-item${idx === S.searchOpenIndex ? " active" : ""}" data-search-id="${esc(p.id)}" data-idx="${idx}">
    <span class="search-item-thumb">${p.image ? `<img src="${esc(p.image)}" alt="">` : esc(p.emoji)}</span>
    <span><strong>${esc(p.name)}</strong><br><small class="muted">${esc(catName)}</small></span>
    <strong>${inr(baseSellingPrice(p))}</strong>
  </button>`;
}

$("#siteSearch").addEventListener("input", (e) => {
  const val = e.target.value;
  S.search = val;
  if ($("#shopSearch")) $("#shopSearch").value = val;
  if ($("#clearShopSearch")) $("#clearShopSearch").hidden = !val.trim();
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    runHeaderSearch(val);
    renderGrid();
  }, 180);
});

$("#siteSearch").addEventListener("keydown", (e) => {
  const items = [...$("#searchDropdown").querySelectorAll(".search-item")];
  if (e.key === "Escape") { toggleHeaderSearch(false); $("#searchBtn").focus(); return; }
  if (!items.length) return;
  if (e.key === "ArrowDown") {
    e.preventDefault();
    S.searchOpenIndex = (S.searchOpenIndex + 1) % items.length;
    items.forEach((el, i) => el.classList.toggle("active", i === S.searchOpenIndex));
  } else if (e.key === "ArrowUp") {
    e.preventDefault();
    S.searchOpenIndex = (S.searchOpenIndex - 1 + items.length) % items.length;
    items.forEach((el, i) => el.classList.toggle("active", i === S.searchOpenIndex));
  } else if (e.key === "Enter") {
    e.preventDefault();
    const target = items[S.searchOpenIndex >= 0 ? S.searchOpenIndex : 0];
    const p = target && pById(target.dataset.searchId);
    if (p) { toggleHeaderSearch(false); openQuickView(p); }
  }
});

$("#searchDropdown").addEventListener("click", (e) => {
  const item = e.target.closest("[data-search-id]");
  if (!item) return;
  const p = pById(item.dataset.searchId);
  if (p) { toggleHeaderSearch(false); openQuickView(p); }
});

$("#clearHeaderSearch").addEventListener("click", () => {
  $("#siteSearch").value = ""; S.search = "";
  if ($("#shopSearch")) $("#shopSearch").value = "";
  if ($("#clearShopSearch")) $("#clearShopSearch").hidden = true;
  runHeaderSearch(""); renderGrid(); $("#siteSearch").focus();
});

$("#shopSearch").addEventListener("input", (e) => {
  S.search = e.target.value;
  $("#clearShopSearch").hidden = !S.search.trim();
  clearTimeout(searchTimer);
  searchTimer = setTimeout(renderGrid, 150);
});
$("#clearShopSearch").addEventListener("click", () => {
  $("#shopSearch").value = ""; S.search = "";
  $("#clearShopSearch").hidden = true;
  renderGrid(); $("#shopSearch").focus();
});
$("#sortSelect").addEventListener("change", (e) => { S.sort = e.target.value; renderGrid(); });

/* ---------- Quick View / Product Details & Recommendations ---------- */
function recordRecentlyViewed(productId) {
  S.recentIds = [productId, ...S.recentIds.filter((id) => id !== productId)].slice(0, 8);
  saveRecent();
}

function getRecommendations(product) {
  const active = S.products.filter((p) => p.id !== product.id && p.active !== false);
  const price = baseSellingPrice(product);
  const tags = new Set((product.tags || []).map((t) => t.toLowerCase()));
  const used = new Set();

  const related = active
    .filter((p) => p.category === product.category)
    .sort((a, b) => (b.featured ? 1 : 0) - (a.featured ? 1 : 0) || b.stock - a.stock)
    .slice(0, 4);
  related.forEach((p) => used.add(p.id));

  const similar = active
    .filter((p) => !used.has(p.id))
    .map((p) => {
      const pTags = (p.tags || []).map((t) => t.toLowerCase());
      const tagOverlap = pTags.filter((t) => tags.has(t)).length;
      const priceDiff = Math.abs(baseSellingPrice(p) - price);
      const priceScore = price > 0 ? Math.max(0, 1 - priceDiff / Math.max(price, 300)) : 0;
      return { p, score: tagOverlap * 3 + priceScore + (p.stock > 0 ? 1 : 0) };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, 4)
    .map((x) => x.p);
  similar.forEach((p) => used.add(p.id));

  const youMayLike = active
    .filter((p) => !used.has(p.id))
    .sort((a, b) => (b.featured ? 1 : 0) - (a.featured ? 1 : 0) || (b.createdAt || 0) - (a.createdAt || 0))
    .slice(0, 4);

  const recent = S.recentIds
    .filter((id) => id !== product.id)
    .map((id) => pById(id))
    .filter((p) => p && p.active !== false)
    .slice(0, 4);

  return { related, similar, youMayLike, recent };
}

function renderQuickGallery(p, images, active) {
  if (!images.length) return `<div class="quick-emoji">${esc(p.emoji)}</div>`;
  return `<div class="quick-zoom-wrap${S.galleryZoomed ? " zoomed" : ""}" id="quickZoomWrap" title="Click to zoom">
      <img class="quick-main-image" id="quickMainImage" src="${esc(images[active])}" alt="${esc(p.name)} photo ${active + 1}">
    </div>
    <div class="quick-thumbs" aria-label="Product photos">
      ${images.map((src, i) => `<button type="button" class="quick-thumb${i === active ? " on" : ""}" data-gallery="${i}" aria-label="Show photo ${i + 1}" aria-pressed="${i === active}"><img src="${esc(src)}" alt="" loading="lazy"></button>`).join("")}
    </div>`;
}

function renderQuickRecommendations(product) {
  const container = $("#quickRecs");
  if (!container || !product) return;
  const { related, similar, youMayLike, recent } = getRecommendations(product);
  const block = (title, list, scope) => list.length
    ? `<div class="rec-block"><h3>${esc(title)}</h3><div class="rec-grid">${list.map((p) => card(p, scope)).join("")}</div></div>`
    : "";
  container.innerHTML = [
    block("Related Products", related, "rec-rel"),
    block("Similar Products", similar, "rec-sim"),
    block("You May Also Like", youMayLike, "rec-like"),
    block("Recently Viewed", recent, "rec-recent"),
  ].join("");
}

function openQuickView(p) {
  S.quickId = p.id;
  S.galleryIndex = 0;
  S.galleryZoomed = false;
  recordRecentlyViewed(p.id);
  const images = p.images?.length ? p.images : (p.image ? [p.image] : []);
  const sel = selectionFor(p);
  const saved = S.wishlist.includes(p.id);
  const available = p.stock - inCart(p.id);
  const sell = unitPrice(p, sel.options);
  const orig = originalUnitPrice(p, sel.options);
  const wa = `https://wa.me/${S.settings.whatsapp}?text=${encodeURIComponent(`Hi YARNICORN, I’m interested in ${p.name}. Could I ask about a custom order?`)}`;
  const category = S.cats.find((entry) => entry.slug === p.category)?.name || p.category;

  $("#quickBody").innerHTML = `
    <div class="quick-top">
      <div class="quick-gallery" id="quickGallery">${renderQuickGallery(p, images, 0)}</div>
      <div class="quick-info">
        <button type="button" class="wishlist-toggle${saved ? " saved" : ""}" data-qwish aria-label="${saved ? "Remove from" : "Add to"} wishlist" aria-pressed="${saved}">${saved ? "♥" : "♡"}</button>
        <p class="section-kicker">${esc(category)}</p>
        <h2 id="quickTitle">${esc(p.name)}</h2>
        <div class="row">
          <div class="price-wrap">
            <strong class="price" id="quickPrice">${inr(sell)}</strong>
            ${orig > sell ? `<span class="price-old" id="quickPriceOld">${inr(orig)}</span>` : ""}
          </div>
          ${stockLabel(p)}
        </div>
        <p>${esc(p.description)}</p>
        <div class="detail-list">
          ${p.materials ? `<div><strong>Materials:</strong> ${esc(p.materials)}</div>` : ""}
          ${p.dimensions ? `<div><strong>Size:</strong> ${esc(p.dimensions)}</div>` : ""}
          ${p.careInstructions ? `<div><strong>Care instructions:</strong> ${esc(p.careInstructions)}</div>` : ""}
          <div><strong>Estimated delivery:</strong> ${esc(p.estimatedDelivery || "Made in 3–7 days · Delivery in 4–8 days after dispatch")}</div>
        </div>
        <div class="product-options">${optionsMarkup(p, sel.options, "quick", available <= 0)}</div>
        ${p.allowNote ? `<label class="option-field" for="quickNote" style="margin-top:.5rem"><span>Name or personalisation (optional)</span><input id="quickNote" data-qnote maxlength="80" value="${esc(sel.note)}" ${available <= 0 ? "disabled" : ""}></label>` : ""}
        <div class="row" style="margin-top:.8rem">
          <div class="qty"><button type="button" data-qqty="-1" aria-label="Decrease quantity" ${available <= 0 || sel.qty <= 1 ? "disabled" : ""}>−</button><span id="quickQty">${Math.min(sel.qty, Math.max(available, 1))}</span><button type="button" data-qqty="1" aria-label="Increase quantity" ${available <= 0 || sel.qty >= available ? "disabled" : ""}>+</button></div>
          <button type="button" class="btn ghost small" data-qshare>Share</button>
        </div>
        <div class="stack" style="margin-top:.85rem">
          <button type="button" class="btn ghost" data-qadd="${esc(p.id)}" ${available <= 0 ? "disabled" : ""}>${p.stock <= 0 ? "Out of stock" : available <= 0 ? "Already in cart" : "Add to Cart"}</button>
          <button type="button" class="btn primary" data-qbuy="${esc(p.id)}" ${available <= 0 ? "disabled" : ""}>Buy Now</button>
          <a class="btn lavender" href="${esc(wa)}" data-qcustom target="_blank" rel="noopener">Customise on WhatsApp</a>
        </div>
      </div>
    </div>
    <div class="quick-recs" id="quickRecs"></div>`;
  renderQuickRecommendations(p);
  if (!$("#quickView").open) $("#quickView").showModal();
}

$("#quickClose").addEventListener("click", () => $("#quickView").close());
$("#quickView").addEventListener("click", (e) => { if (e.target === $("#quickView")) $("#quickView").close(); });
$("#quickBody").addEventListener("mousemove", (e) => {
  const wrap = e.target.closest("#quickZoomWrap.zoomed");
  if (!wrap) return;
  const img = $("#quickMainImage");
  if (!img) return;
  const r = wrap.getBoundingClientRect();
  const x = ((e.clientX - r.left) / r.width) * 100;
  const y = ((e.clientY - r.top) / r.height) * 100;
  img.style.transformOrigin = `${x}% ${y}%`;
});
$("#quickBody").addEventListener("click", async (e) => {
  const zoomWrap = e.target.closest("#quickZoomWrap");
  if (zoomWrap) {
    S.galleryZoomed = !S.galleryZoomed;
    zoomWrap.classList.toggle("zoomed", S.galleryZoomed);
    return;
  }
  const thumb = e.target.closest("[data-gallery]");
  if (thumb) {
    const p = pById(S.quickId); if (!p) return;
    const images = p.images?.length ? p.images : (p.image ? [p.image] : []);
    S.galleryIndex = Number(thumb.dataset.gallery);
    S.galleryZoomed = false;
    $("#quickGallery").innerHTML = renderQuickGallery(p, images, S.galleryIndex);
    return;
  }
  const qwish = e.target.closest("[data-qwish]");
  if (qwish) { toggleWishlist(S.quickId); return; }
  const qshare = e.target.closest("[data-qshare]");
  if (qshare) {
    const p = pById(S.quickId); if (!p) return;
    const shareUrl = `${location.origin}/?p=${encodeURIComponent(p.id)}`;
    if (navigator.share) {
      try { await navigator.share({ title: `${p.name} · YARNICORN`, text: p.description, url: shareUrl }); return; } catch { /* fallback */ }
    }
    try { await navigator.clipboard.writeText(shareUrl); toast("Product link copied!"); } catch { toast(shareUrl); }
    return;
  }
  const qtyButton = e.target.closest("[data-qqty]");
  if (qtyButton) {
    const p = pById(S.quickId), sel = p && selectionFor(p);
    if (!p || !sel) return;
    const available = p.stock - inCart(p.id);
    sel.qty = Math.max(1, Math.min(Math.max(available, 1), sel.qty + Number(qtyButton.dataset.qqty)));
    $("#quickQty").textContent = sel.qty;
    $("#quickBody").querySelectorAll("[data-qqty]").forEach((button) => {
      button.disabled = available <= 0 || (button.dataset.qqty === "-1" ? sel.qty <= 1 : sel.qty >= available);
    });
    return;
  }
  const b = e.target.closest("[data-qadd], [data-qbuy]");
  if (b) {
    const product = pById(b.dataset.qadd || b.dataset.qbuy);
    if (product && addToCart(product, selectionFor(product))) {
      toast("Added to cart 🧶");
      $("#quickView").close();
      if (b.matches("[data-qbuy]")) openDrawer("checkout");
    }
    return;
  }
  const recCard = e.target.closest("#quickRecs .card");
  if (recCard) {
    const act = e.target.closest("[data-act]");
    const rp = pById(recCard.dataset.id);
    if (!rp || !act) return;
    const sel = selectionFor(rp, `${recCard.dataset.scope}-${rp.id}`);
    if (act.dataset.act === "wish") toggleWishlist(rp.id);
    else if (act.dataset.act === "add" && addToCart(rp, sel)) toast("Added to cart 🧶");
    else if (act.dataset.act === "buy" && addToCart(rp, sel)) { $("#quickView").close(); openDrawer("checkout"); }
    else if (act.dataset.act === "quick") openQuickView(rp);
  }
});
$("#quickBody").addEventListener("change", (e) => {
  if (!e.target.matches("[data-option-group]") || e.target.closest("#quickRecs")) return;
  const p = pById(S.quickId), sel = p && selectionFor(p);
  if (!p || !sel) return;
  sel.options[e.target.dataset.optionGroup] = e.target.value;
  $("#quickPrice").textContent = inr(unitPrice(p, sel.options));
  if ($("#quickPriceOld")) $("#quickPriceOld").textContent = inr(originalUnitPrice(p, sel.options));
});
$("#quickBody").addEventListener("input", (e) => {
  if (e.target.matches("[data-qnote]")) {
    const p = pById(S.quickId);
    if (p) selectionFor(p).note = e.target.value.slice(0, 80);
  }
});

/* ---------- Drawer: Wishlist, Cart, Checkout + OTP + Payment ---------- */
const isOpen = () => $("#drawer").classList.contains("on");
let drawerReturnFocus = null;
function openDrawer(view) {
  S.view = view || "cart"; S.msg = ""; S.formErr = "";
  if (S.view === "checkout" && !S.cart.length) S.view = "cart";
  if (S.view === "checkout" && !S.idempotencyKey) S.idempotencyKey = newId("idem");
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
  return `<div class="sum">
    <div><span>Subtotal</span><span>${inr(t.subtotal)}</span></div>
    ${t.savings > 0 ? `<div><span>Discount savings</span><span style="color:var(--ok)">−${inr(t.savings)}</span></div>` : ""}
    <div><span>Delivery</span><span>${t.delivery ? inr(t.delivery) : "Free"}</span></div>
    <div class="total"><span>Total Payable</span><span>${inr(t.total)}</span></div>
    ${left ? `<p class="hint" style="margin:.4rem 0 0">Add ${inr(left)} more for free delivery.</p>` : ""}</div>`;
}

function renderDrawer() {
  const body = $("#drawerBody"), title = $("#drawerTitle"), t = totals();
  if (S.view === "wishlist") {
    title.textContent = `Your Wishlist (${S.wishlist.length})`;
    const saved = S.wishlist.map((id) => pById(id)).filter(Boolean);
    if (!saved.length) {
      body.innerHTML = `<div style="text-align:center;padding:2.5rem 1rem;"><div style="font-size:3rem">♡</div><p class="muted">Your wishlist is empty. Tap the heart on any crochet piece to save it here.</p><button type="button" class="btn primary" style="width:100%" data-d="close">Browse the Shop</button></div>`;
      return;
    }
    body.innerHTML = `<div class="wishlist-actions">
        <button type="button" class="btn primary small" data-w="move-all">Move all in-stock to cart</button>
        <div class="row">
          <button type="button" class="btn ghost small" style="flex:1" data-w="share">Share on WhatsApp</button>
          <button type="button" class="btn ghost small" style="flex:1" data-w="clear">Clear wishlist</button>
        </div>
      </div>` + saved.map((p) => {
      const sel = selectionFor(p, `wishlist-${p.id}`);
      const available = p.stock - inCart(p.id);
      return `<article class="wishlist-line" data-id="${esc(p.id)}">
        <div class="mini">${p.image ? `<img src="${esc(p.image)}" alt="">` : esc(p.emoji)}</div>
        <div>
          <strong>${esc(p.name)}</strong>
          <small>${inr(unitPrice(p, sel.options))} · ${p.stock > 0 ? `${p.stock} in stock` : "Out of stock"}</small>
          <div class="product-options">${optionsMarkup(p, sel.options, "wishlist")}</div>
          <div class="row" style="margin-top:.45rem">
            <button type="button" class="btn primary small" data-w="add" data-id="${esc(p.id)}" ${available <= 0 ? "disabled" : ""}>Move to Cart</button>
            <button type="button" class="link-btn" data-w="remove" data-id="${esc(p.id)}">Remove</button>
          </div>
        </div>
      </article>`;
    }).join("");
  } else if (S.view === "cart") {
    title.textContent = "Your Shopping Cart";
    if (!S.cart.length) {
      body.innerHTML = `<div style="text-align:center;padding:2.5rem 1rem;"><div style="font-size:3rem">🛍️</div><p class="muted">Your cart is empty. Explore our handmade crochet pieces!</p><button type="button" class="btn primary" style="width:100%" data-d="close">Continue Shopping</button></div>`;
      return;
    }
    body.innerHTML = S.cart.map((l, i) => {
      const p = pById(l.id); if (!p) return "";
      const price = unitPrice(p, l.options);
      return `<div class="line">
        <div class="mini">${p.image ? `<img src="${esc(p.image)}" alt="">` : esc(p.emoji)}</div>
        <div>
          <strong>${esc(p.name)}</strong>
          <small>${esc(optionsText(l.options))} · ${inr(price)}${l.note ? `<br>Note: ${esc(l.note)}` : ""}</small>
          <div class="qty" style="margin-top:.35rem">
            <button type="button" data-d="minus" data-i="${i}" aria-label="Decrease">−</button>
            <span>${l.qty}</span>
            <button type="button" data-d="plus" data-i="${i}" aria-label="Increase" ${inCart(p.id) >= p.stock ? "disabled" : ""}>+</button>
          </div>
          <button type="button" class="link-btn" data-d="del" data-i="${i}">Remove</button>
        </div>
        <strong>${inr(price * l.qty)}</strong>
      </div>`;
    }).join("") + sumBox(t) + `<div class="stack"><button type="button" class="btn primary" style="width:100%" data-d="checkout">Proceed to Checkout</button><button type="button" class="btn ghost" style="width:100%" data-d="close">Continue Shopping</button></div>`;
  } else if (S.view === "checkout") {
    title.textContent = "Checkout";
    const f = S.form, v = (k) => esc(f[k] || "");
    const fld = (k, label, input) => `<div class="field" data-f="${k}"><label for="f_${k}">${label}</label>${input}<div class="err"></div></div>`;
    const emailNorm = String(f.email || "").trim().toLowerCase();
    const isVerified = S.otp.verified && S.otp.email === emailNorm && !!S.otp.token;
    const availPay = availablePaymentMethods();

    body.innerHTML = `
      <div class="checkout-stepper" aria-label="Checkout progress">
        <span class="step-pill done">1. Cart</span><span>→</span>
        <span class="step-pill on">2. Details</span><span>→</span>
        <span class="step-pill ${isVerified ? "done" : "on"}">3. Email OTP</span><span>→</span>
        <span class="step-pill ${isVerified ? "on" : ""}">4. Payment</span><span>→</span>
        <span class="step-pill">5. Done</span>
      </div>
      <form id="coForm" novalidate>
        ${fld("name", "Full Name *", `<input id="f_name" name="name" autocomplete="name" maxlength="80" value="${v("name")}">`)}
        ${fld("phone", "Mobile Number (10 digits) *", `<input id="f_phone" name="phone" inputmode="numeric" autocomplete="tel" maxlength="14" value="${v("phone")}">`)}
        ${fld("email", "Email Address (OTP verification required) *", `<input id="f_email" name="email" type="email" autocomplete="email" maxlength="120" value="${v("email")}">`)}

        <div class="otp-card">
          <div class="row" style="justify-content:space-between;flex-wrap:wrap;">
            <strong>Email Verification</strong>
            ${isVerified ? `<span class="otp-verified-badge">✓ Verified</span>` : `<button type="button" class="btn small lavender" id="sendOtpBtn" ${S.otp.busy || S.otp.cooldown > 0 ? "disabled" : ""}>${S.otp.cooldown > 0 ? `Resend in ${S.otp.cooldown}s` : (S.otp.sent ? "Resend OTP" : "Send OTP")}</button>`}
          </div>
          ${!isVerified && S.otp.sent ? `<div class="otp-row">
            <input id="otpInput" inputmode="numeric" maxlength="6" placeholder="Enter 6-digit OTP" aria-label="6-digit OTP">
            <button type="button" class="btn small primary" id="verifyOtpBtn" ${S.otp.busy ? "disabled" : ""}>Verify OTP</button>
          </div>` : ""}
          ${S.otp.msg ? `<p class="hint" style="margin:.4rem 0 0;color:var(--ok)">${esc(S.otp.msg)}</p>` : ""}
          ${S.otp.err ? `<p class="hint" style="margin:.4rem 0 0;color:var(--danger)">${esc(S.otp.err)}</p>` : ""}
          ${!S.settings.emailOtpConfigured ? `<p class="hint" style="margin:.4rem 0 0">Note: Server requires <code>RESEND_API_KEY</code> and <code>EMAIL_FROM</code> to send verification codes.</p>` : ""}
        </div>

        ${fld("pin", "PIN Code *", `<input id="f_pin" name="pin" inputmode="numeric" maxlength="6" autocomplete="postal-code" value="${v("pin")}">`)}
        <p class="hint pin-status" id="pinStatus" aria-live="polite">${esc(S.locationMessage || "Enter your 6-digit PIN code to auto-fill city & state.")}</p>
        ${fld("locality", "City / Post Office / Area *", `<select id="f_locality" name="locality" ${S.locations.length ? "" : "disabled"}><option value="">${S.locations.length ? "Choose your area" : "Enter a valid PIN code first"}</option>${S.locations.map((loc, i) => `<option value="${i}"${loc.name === f.locality && loc.district === f.district && loc.state === f.state ? " selected" : ""}>${esc(loc.name)} — ${esc(loc.district)}, ${esc(loc.state)}</option>`).join("")}</select>`)}
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:.6rem">
          ${fld("district", "City / District *", `<input id="f_district" name="district" value="${v("district")}">`)}
          ${fld("state", "State *", `<input id="f_state" name="state" value="${v("state")}">`)}
        </div>
        ${fld("address", "House/Flat No., Street &amp; Landmark *", `<textarea id="f_address" name="address" rows="3" maxlength="300" autocomplete="street-address" placeholder="House/Flat no., building, street, landmark">${v("address")}</textarea>`)}
        ${fld("notes", "Order Notes (optional)", `<textarea id="f_notes" name="notes" rows="2" maxlength="300" placeholder="Gift note or delivery instructions">${v("notes")}</textarea>`)}

        <div class="field">
          <label>Select Payment Method *</label>
          <div class="pay-methods" id="payMethods">
            ${availPay.includes("razorpay") ? `<label class="pay-option${S.paymentMethod === "razorpay" ? " selected" : ""}">
              <input type="radio" name="paymentMethod" value="razorpay" ${S.paymentMethod === "razorpay" ? "checked" : ""}>
              <div><strong>Pay Online (Razorpay)</strong><small>UPI, Debit/Credit Cards, Net Banking &amp; Wallets</small></div>
            </label>` : ""}
            ${availPay.includes("cod") ? `<label class="pay-option${S.paymentMethod === "cod" ? " selected" : ""}">
              <input type="radio" name="paymentMethod" value="cod" ${S.paymentMethod === "cod" ? "checked" : ""}>
              <div><strong>Cash on Delivery (COD)</strong><small>Pay with cash when your handmade order arrives at your doorstep</small></div>
            </label>` : ""}
            ${availPay.includes("upi_on_delivery") ? `<label class="pay-option${S.paymentMethod === "upi_on_delivery" ? " selected" : ""}">
              <input type="radio" name="paymentMethod" value="upi_on_delivery" ${S.paymentMethod === "upi_on_delivery" ? "checked" : ""}>
              <div><strong>UPI on Delivery</strong><small>Place your order now and pay via any UPI app (GPay, PhonePe, Paytm) upon delivery</small></div>
            </label>` : ""}
          </div>
        </div>

        ${sumBox(t)}
        <div class="msg" id="formErr" ${S.formErr ? "" : "hidden"}>${esc(S.formErr)}</div>
        <div class="stack">
          <button class="btn primary" type="submit" id="placeBtn" ${S.busy ? "disabled" : ""}>${S.paymentMethod === "razorpay" ? `Place Order &amp; Pay ${inr(t.total)}` : `Confirm Order (${inr(t.total)})`}</button>
          <button class="btn ghost" type="button" data-d="cart">Back to Cart</button>
        </div>
      </form>`;
    renderPincodeLocations();
    if (/^\d{6}$/.test(String(f.pin || "")) && !S.locations.length && !S.locationMessage) queuePincodeLookup(f.pin, true);
  } else {
    renderDone(body, title);
  }
}

function renderDone(body, title) {
  const o = S.order; if (!o) { S.view = "cart"; renderDrawer(); return; }
  title.textContent = "Order Confirmed";
  const destination = [o.customer.address, o.customer.locality, o.customer.district, o.customer.state].filter(Boolean).join(", ");
  const st = S.settings;
  const paid = o.paymentStatus === "Paid";
  const methodLabel = o.paymentMethod === "cod"
    ? "Cash on Delivery"
    : o.paymentMethod === "upi_on_delivery"
      ? "UPI on Delivery"
      : "Online Payment (Razorpay)";
  const wa = `https://wa.me/${st.whatsapp}?text=${encodeURIComponent(`Hi YARNICORN! I placed order ${o.orderNo} (${methodLabel}) for ${inr(o.total)}. Name: ${o.customer.name}, Phone: ${o.customer.phone}.`)}`;
  let payHtml = "";
  if (!paid && o.paymentMethod === "razorpay" && S.rz) {
    payHtml = `<button type="button" class="btn primary" style="width:100%" data-d="paynow">Complete Payment (${inr(o.total)})</button>`;
  } else if (o.paymentMethod === "cod") {
    payHtml = `<div class="msg">Pay <strong>${inr(o.total)}</strong> in cash when your order is delivered.</div>`;
  } else if (o.paymentMethod === "upi_on_delivery") {
    payHtml = `<div class="msg">Pay <strong>${inr(o.total)}</strong> via UPI when your order is delivered.</div>`;
  }

  body.innerHTML = `
    <div class="done">
      <div class="big-emoji">${paid ? "🎉" : "🧶"}</div>
      <h3>Order ${esc(o.orderNo)}</h3>
      <p>Thank you, <strong>${esc(o.customer.name)}</strong>! Your handmade order is confirmed.</p>
    </div>
    ${S.msg ? `<div class="msg">${esc(S.msg)}</div>` : ""}
    <div class="box">
      ${o.items.map((i) => `<div class="row" style="justify-content:space-between"><span>${esc(i.emoji)} ${esc(i.name)} (${esc(optionsText(i.options || { Colour: i.color }))}) × ${i.qty}${i.note ? `<br><small class="muted">Note: ${esc(i.note)}</small>` : ""}</span><strong>${inr(i.price * i.qty)}</strong></div>`).join("")}
      <div class="sum" style="margin:.7rem 0 0;padding:.6rem 0 0;border:0;border-top:1px dashed var(--stitch);border-radius:0;">
        <div><span>Delivery</span><span>${o.delivery ? inr(o.delivery) : "Free"}</span></div>
        <div class="total"><span>Total</span><span>${inr(o.total)}</span></div>
      </div>
    </div>
    <div class="box">
      <strong>Delivery Address</strong><br>
      ${esc(o.customer.name)} · ${esc(o.customer.phone)}<br>
      ${esc(destination)} - ${esc(o.customer.pin)}<br>
      <small class="muted">Estimated delivery: ${esc(o.estimatedDelivery)}</small>
    </div>
    <div class="box">
      <div><strong>Payment Method:</strong> ${esc(methodLabel)}</div>
      <div><strong>Payment Status:</strong> <span class="pill ${esc(o.paymentStatus)}">${esc(o.paymentStatus)}</span></div>
      <div><strong>Order Status:</strong> <span class="pill">${esc(o.orderStatus)}</span></div>
    </div>
    ${payHtml}
    <div class="stack" style="margin-top:.8rem">
      <button type="button" class="btn lavender" data-d="track-order" data-order="${esc(o.orderNo)}" data-phone="${esc(o.customer.phone)}">Track This Order</button>
      <a class="btn wa" href="${esc(wa)}" target="_blank" rel="noopener">💬 WhatsApp Support</a>
      <button type="button" class="btn ghost" data-d="close">Continue Shopping</button>
    </div>`;
}

/* ---------- Drawer Events ---------- */
$("#drawerBody").addEventListener("click", async (e) => {
  if (e.target.id === "sendOtpBtn") { await handleSendOtp(); return; }
  if (e.target.id === "verifyOtpBtn") { await handleVerifyOtp(); return; }
  const wish = e.target.closest("[data-w]");
  if (wish) {
    if (wish.dataset.w === "remove") toggleWishlist(wish.dataset.id);
    if (wish.dataset.w === "add" && addWishlistProduct(wish.dataset.id)) { toast("Moved to cart 🧶"); renderDrawer(); }
    if (wish.dataset.w === "clear") {
      if (confirm("Clear all items from your wishlist?")) {
        S.wishlist = []; saveWishlist(); renderShowcaseSections(); renderGrid(); renderCount(); renderDrawer();
      }
    }
    if (wish.dataset.w === "move-all") {
      let moved = 0;
      for (const id of S.wishlist) {
        const product = pById(id);
        const available = product ? product.stock - inCart(product.id) : 0;
        if (available > 0 && addWishlistProduct(id, available)) moved++;
      }
      toast(moved ? "In-stock wishlist pieces moved to cart" : "No wishlist pieces are in stock");
      renderDrawer();
    }
    if (wish.dataset.w === "share") window.open(wishlistShareUrl(), "_blank", "noopener");
    return;
  }
  const b = e.target.closest("[data-d]"); if (!b) return;
  const i = +b.dataset.i, a = b.dataset.d, l = S.cart[i];
  if (a === "close") { closeDrawer(); $("#shop")?.scrollIntoView({ behavior: "smooth" }); }
  else if (a === "track-order") {
    closeDrawer();
    const tf = $("#trackForm");
    if (tf) { tf.order.value = b.dataset.order || ""; tf.phone.value = b.dataset.phone || ""; tf.requestSubmit(); }
    $("#track")?.scrollIntoView({ behavior: "smooth" });
  }
  else if (a === "minus" && l) { l.qty = Math.max(1, l.qty - 1); saveCart(); renderDrawer(); renderCount(); renderGrid(); }
  else if (a === "plus" && l) {
    const p = pById(l.id);
    if (p && inCart(p.id) < p.stock) l.qty++; else toast("That is all we have in stock");
    saveCart(); renderDrawer(); renderCount(); renderGrid();
  }
  else if (a === "del" && l) { S.cart.splice(i, 1); saveCart(); renderDrawer(); renderCount(); renderGrid(); }
  else if (a === "checkout") { S.view = "checkout"; S.formErr = ""; S.idempotencyKey = newId("idem"); renderDrawer(); }
  else if (a === "cart") { S.view = "cart"; renderDrawer(); }
  else if (a === "paynow") { S.msg = ""; startRazorpay(); }
});

$("#drawerBody").addEventListener("input", (e) => {
  if (e.target.name && S.view === "checkout" && e.target.name !== "paymentMethod") {
    if (e.target.name === "pin") e.target.value = e.target.value.replace(/\D/g, "").slice(0, 6);
    S.form[e.target.name] = e.target.value;
    ls.set("yc_form", S.form);
    if (e.target.name === "email") {
      const em = e.target.value.trim().toLowerCase();
      if (S.otp.email && S.otp.email !== em) {
        S.otp.verified = false; S.otp.token = ""; S.otp.sent = false; S.otp.msg = ""; S.otp.err = "";
        renderDrawer();
      }
    }
    if (e.target.name === "pin") queuePincodeLookup(e.target.value);
  }
});

$("#drawerBody").addEventListener("change", (e) => {
  if (e.target.name === "paymentMethod") {
    S.paymentMethod = e.target.value;
    renderDrawer();
    return;
  }
  const option = e.target.closest("[data-option-group]");
  if (option) {
    const productId = e.target.closest("[data-id]")?.dataset.id;
    const product = pById(productId);
    if (!product) return;
    const selection = selectionFor(product, `wishlist-${product.id}`);
    selection.options[option.dataset.optionGroup] = option.value;
    const price = option.closest(".wishlist-line")?.querySelector("small");
    if (price) price.textContent = `${inr(unitPrice(product, selection.options))} · ${product.stock > 0 ? `${product.stock} in stock` : "Out of stock"}`;
    return;
  }
  if (e.target.name !== "locality") return;
  const location = S.locations[Number(e.target.value)];
  S.form.locality = location?.name || "";
  S.form.district = location?.district || "";
  S.form.state = location?.state || "";
  if ($("#f_district")) $("#f_district").value = S.form.district;
  if ($("#f_state")) $("#f_state").value = S.form.state;
  ls.set("yc_form", S.form);
});

$("#drawerBody").addEventListener("submit", (e) => {
  e.preventDefault();
  if (e.target.id === "coForm") placeOrder();
});

/* ---------- OTP Verification ---------- */
function startOtpCooldown(seconds = 60) {
  clearInterval(S.otp.timer);
  S.otp.cooldown = seconds;
  S.otp.timer = setInterval(() => {
    S.otp.cooldown = Math.max(0, S.otp.cooldown - 1);
    const btn = $("#sendOtpBtn");
    if (btn) {
      btn.disabled = S.otp.busy || S.otp.cooldown > 0;
      btn.textContent = S.otp.cooldown > 0 ? `Resend in ${S.otp.cooldown}s` : (S.otp.sent ? "Resend OTP" : "Send OTP");
    }
    if (S.otp.cooldown <= 0) clearInterval(S.otp.timer);
  }, 1000);
}

async function handleSendOtp() {
  const email = String(S.form.email || "").trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
    S.otp.err = "Please enter a valid email address first.";
    renderDrawer(); $("#f_email")?.focus(); return;
  }
  S.otp.busy = true; S.otp.err = ""; S.otp.msg = ""; S.otp.verified = false; S.otp.token = "";
  renderDrawer();
  try {
    const res = await api("/otp/send", {
      method: "POST",
      body: JSON.stringify({ email, checkoutSessionId: S.checkoutSessionId }),
    });
    S.otp.sent = true;
    S.otp.email = email;
    S.otp.msg = "Verification code sent to your email. Valid for 5 minutes.";
    startOtpCooldown(res.cooldownSeconds || 60);
  } catch (err) {
    S.otp.err = err.message;
  } finally {
    S.otp.busy = false;
    renderDrawer();
  }
}

async function handleVerifyOtp() {
  const email = String(S.form.email || "").trim().toLowerCase();
  const code = String($("#otpInput")?.value || "").replace(/\D/g, "");
  if (!/^\d{6}$/.test(code)) {
    S.otp.err = "Enter the 6-digit verification code from your email.";
    renderDrawer(); return;
  }
  S.otp.busy = true; S.otp.err = ""; S.otp.msg = "";
  renderDrawer();
  try {
    const res = await api("/otp/verify", {
      method: "POST",
      body: JSON.stringify({ email, checkoutSessionId: S.checkoutSessionId, otp: code }),
    });
    S.otp.verified = true;
    S.otp.email = email;
    S.otp.token = res.verificationToken;
    S.otp.msg = "Email verified! You can now place your order.";
    clearInterval(S.otp.timer); S.otp.cooldown = 0;
  } catch (err) {
    S.otp.err = err.message;
  } finally {
    S.otp.busy = false;
    renderDrawer();
  }
}

/* ---------- Checkout & PIN Lookup ---------- */
function validate(f) {
  const e = {};
  let ph = String(f.phone || "").replace(/\D/g, "");
  if (ph.length === 12 && ph.startsWith("91")) ph = ph.slice(2);
  if (String(f.name || "").trim().length < 2) e.name = "Enter your full name";
  if (!/^[6-9]\d{9}$/.test(ph)) e.phone = "Enter a valid 10-digit Indian mobile number";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(f.email || "").trim())) e.email = "Enter a valid email address";
  if (String(f.address || "").trim().length < 10) e.address = "Enter your complete house/flat, street and landmark";
  if (!/^[1-9]\d{5}$/.test(String(f.pin || "").trim())) e.pin = "Enter a valid 6-digit Indian PIN code";
  if (S.locations.length > 1 && !f.locality) e.locality = "Choose your area or post office";
  if (!String(f.district || "").trim()) e.district = "Enter your city or district";
  if (!String(f.state || "").trim()) e.state = "Enter your state";
  return e;
}

function renderPincodeLocations() {
  const select = $("#f_locality"); if (!select) return;
  const index = S.locations.findIndex((loc) => loc.name === S.form.locality && loc.district === S.form.district && loc.state === S.form.state);
  select.innerHTML = `<option value="">${S.locations.length ? "Choose your post office or area" : "Enter a valid PIN code first"}</option>${S.locations.map((loc, i) => `<option value="${i}">${esc(loc.name)} — ${esc(loc.district)}, ${esc(loc.state)}</option>`).join("")}`;
  select.disabled = !S.locations.length;
  select.value = index >= 0 ? String(index) : "";
  const location = index >= 0 ? S.locations[index] : null;
  if ($("#f_district") && location?.district) $("#f_district").value = location.district;
  if ($("#f_state") && location?.state) $("#f_state").value = location.state;
  if ($("#pinStatus")) $("#pinStatus").textContent = S.locationMessage || "Enter your 6-digit PIN code to auto-fill city & state.";
}

function queuePincodeLookup(value, preserveSelection = false) {
  const pin = String(value || "").replace(/\D/g, "");
  const requestId = ++S.pinLookup;
  clearTimeout(queuePincodeLookup.timer);
  S.locations = [];
  if (!preserveSelection) { S.form.locality = ""; S.form.district = ""; S.form.state = ""; }
  S.locationMessage = pin.length === 6 ? "Looking up PIN code…" : "";
  renderPincodeLocations();
  ls.set("yc_form", S.form);
  if (pin.length !== 6) return;
  queuePincodeLookup.timer = setTimeout(async () => {
    try {
      const { locations } = await api("/pincode?code=" + encodeURIComponent(pin));
      if (requestId !== S.pinLookup) return;
      S.locations = locations;
      if (locations.length >= 1) {
        S.form.locality = locations[0].name;
        S.form.district = locations[0].district;
        S.form.state = locations[0].state;
        S.locationMessage = locations.length === 1 ? "City & state filled from PIN code." : `${locations.length} areas found. Select the closest match.`;
      } else {
        S.locationMessage = "No post offices found. Please enter your city and state manually.";
      }
      renderPincodeLocations();
      ls.set("yc_form", S.form);
    } catch {
      if (requestId !== S.pinLookup) return;
      S.locationMessage = "PIN lookup unavailable. Please enter your city and state manually.";
      renderPincodeLocations();
    }
  }, 350);
}

async function placeOrder() {
  if (S.busy) return;
  const errs = validate(S.form);
  document.querySelectorAll("#coForm .field").forEach((el) => {
    const m = errs[el.dataset.f] || ""; el.classList.toggle("bad", !!m);
    const errEl = $(".err", el); if (errEl) errEl.textContent = m;
  });
  const first = Object.keys(errs)[0];
  if (first) { $("#f_" + first)?.focus(); return; }

  const emailNorm = String(S.form.email || "").trim().toLowerCase();
  if (!S.otp.verified || S.otp.email !== emailNorm || !S.otp.token) {
    S.formErr = "Please verify your email address with OTP before placing your order.";
    const box = $("#formErr"); if (box) { box.textContent = S.formErr; box.hidden = false; }
    return;
  }

  S.busy = true;
  const btn = $("#placeBtn");
  if (btn) { btn.disabled = true; btn.textContent = "Processing order…"; }
  try {
    const d = await api("/order", {
      method: "POST",
      body: JSON.stringify({
        customer: S.form,
        items: S.cart.map(({ id, color, options, note, qty }) => ({ id, color, options, note, qty })),
        paymentMethod: S.paymentMethod,
        verificationToken: S.otp.token,
        checkoutSessionId: S.checkoutSessionId,
        idempotencyKey: S.idempotencyKey,
      }),
    });
    S.order = d.order; S.rz = d.razorpay; S.cart = []; saveCart();
    S.otp = { sent: false, verified: false, email: "", token: "", cooldown: 0, timer: null, busy: false, msg: "", err: "" };
    S.idempotencyKey = "";
    S.msg = ""; S.view = "done";
    renderCount(); renderDrawer(); load();
    if (d.razorpay) startRazorpay();
  } catch (err) {
    S.formErr = err.message;
    const box = $("#formErr"); if (box) { box.textContent = err.message; box.hidden = false; }
    if (btn) { btn.disabled = false; btn.textContent = S.paymentMethod === "razorpay" ? "Place Order & Pay" : "Confirm Order"; }
    if (err.status === 409 || err.status === 400) load();
  } finally {
    S.busy = false;
  }
}

function loadRzp() {
  if (window.Razorpay) return Promise.resolve();
  return new Promise((res, rej) => {
    const s = document.createElement("script"); s.src = "https://checkout.razorpay.com/v1/checkout.js";
    s.onload = res; s.onerror = rej; document.head.appendChild(s);
  });
}
async function startRazorpay() {
  const o = S.order, z = S.rz; if (!o || !z) return;
  try { await loadRzp(); } catch { S.msg = "Could not open the payment window. Check your connection and tap Complete Payment."; renderDrawer(); return; }
  const rp = new window.Razorpay({
    key: z.keyId, amount: z.amount, currency: "INR", name: "YARNICORN", description: "Order " + o.orderNo, order_id: z.orderId,
    prefill: { name: o.customer.name, email: o.customer.email, contact: o.customer.phone },
    notes: { orderNo: o.orderNo }, theme: { color: getComputedStyle(document.documentElement).getPropertyValue("--accent").trim() },
    handler: async (r) => {
      try {
        const v = await api("/verify", { method: "POST", body: JSON.stringify({ orderNo: o.orderNo, razorpay_order_id: r.razorpay_order_id, razorpay_payment_id: r.razorpay_payment_id, razorpay_signature: r.razorpay_signature }) });
        S.order = v.order; S.msg = "Payment verified successfully!";
      } catch {
        S.msg = `We received your payment but could not verify it immediately. Please WhatsApp us your order number ${o.orderNo}.`;
      }
      renderDrawer(); load();
    },
    modal: {
      ondismiss: () => {
        if (S.order.paymentStatus !== "Paid" && !S.msg) {
          S.msg = "Payment was cancelled. Your order is saved—tap Complete Payment to retry.";
          renderDrawer();
        }
      },
    },
  });
  rp.on("payment.failed", (r) => {
    S.msg = `Payment failed: ${r.error?.description || "please try again"}. Tap Complete Payment to retry.`;
    renderDrawer();
  });
  rp.open();
}

/* ---------- Tracking, Newsletter, Contact, Back-to-top ---------- */
const TRACK_STEPS = ["Order Placed", "Confirmed", "Preparing", "Packed", "Shipped", "Out for Delivery", "Delivered"];
$("#trackForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = e.target, out = $("#trackOut");
  const identifier = f.phone.value.trim();
  out.textContent = "Looking up your order…";
  try {
    const q = new URLSearchParams({ order: f.order.value.trim() });
    if (identifier.includes("@")) q.set("email", identifier);
    else q.set("phone", identifier);
    const { order: o } = await api("/track?" + q);
    const normStatus = o.orderStatus === "Placed" ? "Order Placed" : o.orderStatus;
    const stepIndex = TRACK_STEPS.indexOf(normStatus);
    const stepsHtml = normStatus === "Cancelled"
      ? `<div class="track-steps"><span class="track-step" style="background:var(--danger-bg);color:var(--danger)">Cancelled</span></div>`
      : `<div class="track-steps">${TRACK_STEPS.map((st, idx) => `<span class="track-step ${idx < stepIndex ? "done" : idx === stepIndex ? "current" : ""}">${esc(st)}</span>`).join("")}</div>`;
    out.innerHTML = `<div class="box">
      <strong>${esc(o.orderNo)}</strong> · <span class="pill ${esc(o.paymentStatus)}">${esc(o.paymentStatus)}</span>
      ${stepsHtml}
      <div>${o.items.map((i) => `${esc(i.name)}${i.options ? ` (${esc(optionsText(i.options))})` : ""} × ${i.qty}`).join(", ")}</div>
      <div style="margin-top:.4rem"><strong>Total: ${inr(o.total)}</strong> · <small class="muted">${esc(o.estimatedDelivery || "")}</small></div>
    </div>`;
  } catch (err) {
    out.innerHTML = `<p class="hint" style="color:var(--danger)">${esc(err.message)}</p>`;
  }
});

$("#newsletterForm")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const emailEl = $("#newsletterEmail"), msgEl = $("#newsletterMsg"), btn = $("#newsletterBtn");
  btn.disabled = true; msgEl.textContent = "Subscribing…";
  try {
    const res = await api("/newsletter", { method: "POST", body: JSON.stringify({ email: emailEl.value }) });
    msgEl.style.color = "var(--ok)";
    msgEl.textContent = res.alreadySubscribed ? "You are already subscribed to YARNICORN updates! 🧶" : "Thank you for subscribing to YARNICORN updates! 🧶";
    emailEl.value = "";
  } catch (err) {
    msgEl.style.color = "var(--danger)";
    msgEl.textContent = err.message;
  } finally { btn.disabled = false; }
});

$("#contactForm")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const out = $("#contactOut"), btn = $("#contactSubmitBtn");
  btn.disabled = true; out.textContent = "Sending…";
  try {
    await api("/contact", { method: "POST", body: JSON.stringify({ name: $("#c_name").value, email: $("#c_email").value, message: $("#c_msg").value }) });
    out.style.color = "var(--ok)";
    out.textContent = "Message received! We will get back to you soon. 🧶";
    $("#contactForm").reset();
  } catch (err) {
    out.style.color = "var(--danger)";
    out.textContent = err.message;
  } finally { btn.disabled = false; }
});

const backBtn = $("#backToTop");
if (backBtn) {
  window.addEventListener("scroll", () => { backBtn.hidden = window.scrollY < 420; }, { passive: true });
  backBtn.addEventListener("click", () => window.scrollTo({ top: 0, behavior: "smooth" }));
}

/* ---------- start ---------- */
renderCount();
load();
setInterval(load, 30000);
})();
