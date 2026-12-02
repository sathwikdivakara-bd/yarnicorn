(() => {
"use strict";

/* ---------- helpers ---------- */
const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const inr = (n) => "₹" + Number(n).toLocaleString("en-IN");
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

/* ---------- state ---------- */
const S = {
  products: [], cats: [], cat: "all", collection: "", loaded: false, failed: false,
  settings: { whatsapp: "919035656708", instagram: "", email: "", upiId: "7975370066@ybl", deliveryCharge: 60, freeThreshold: 999, razorpayEnabled: false },
  sel: {}, cart: ls.get("yc_cart", []),
  wishlist: ls.get("yc_wishlist", []),
  view: "cart", form: ls.get("yc_form", {}), order: null, rz: null, msg: "", busy: false, formErr: "",
  search: "", sort: "newest", quickId: null, locations: [], locationMessage: "", pinLookup: 0, deepLinkHandled: false,
};
if (!Array.isArray(S.wishlist)) S.wishlist = [];
const pById = (id) => S.products.find((p) => p.id === id);
const inCart = (id) => S.cart.filter((l) => l.id === id).reduce((t, l) => t + l.qty, 0);
const saveCart = () => ls.set("yc_cart", S.cart);
const saveWishlist = () => ls.set("yc_wishlist", S.wishlist);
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
    if (!group.values.some((entry) => entry.name === selection.options?.[name])) selection.options[name] = value;
  }
  selection.options = Object.fromEntries(Object.entries(defaults).map(([name, value]) => [name, selection.options?.[name] || value]));
  selection.qty = Math.max(1, Number(selection.qty) || 1);
  selection.note = String(selection.note || "").slice(0, 80);
  return selection;
}
function unitPrice(p, selected = {}) {
  return p.price + groupsFor(p).reduce((sum, group) => {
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
    if (!p || p.stock <= 0) return false;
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
  const subtotal = S.cart.reduce((t, l) => {
    const p = pById(l.id);
    return t + (p ? unitPrice(p, l.options) : 0) * l.qty;
  }, 0);
  const { deliveryCharge: dc, freeThreshold: ft } = S.settings;
  const delivery = !S.cart.length ? 0 : (ft > 0 && subtotal >= ft ? 0 : dc);
  return { subtotal, delivery, total: subtotal + delivery };
}
function toast(msg) {
  const t = $("#toast"); t.textContent = msg; t.classList.add("on");
  clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove("on"), 2400);
}

/* ---------- loading ---------- */
async function load() {
  try {
    const [p, s] = await Promise.all([api("/products"), api("/settings")]);
    S.products = p.products; S.cats = p.categories; S.settings = { ...S.settings, ...s.settings };
    const availableIds = new Set(S.products.map((product) => product.id));
    S.wishlist = [...new Set(S.wishlist.filter((id) => availableIds.has(id)))];
    saveWishlist();
    S.loaded = true; S.failed = false;
    syncCart(); applySettings(); renderNav(); renderChips(); renderCategories(); renderCollections(); renderSchema();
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
function applySettings() {
  const { whatsapp, instagram, email } = S.settings;
  $("#waBtn").href = $("#waFloat").href = `https://wa.me/${whatsapp}`;
  if (instagram) { $("#igBtn").href = instagram; $("#footerIg").href = instagram; }
  if (email) { $("#mailBtn").href = "mailto:" + email; $("#mailText").textContent = email; $("#footerMail").href = "mailto:" + email; }
  const threshold = Number(S.settings.freeThreshold) || 0;
  $("#announcement").textContent = S.settings.announcement || `Free delivery above ₹${threshold} · Made to order, shipped across India`;
  const wa = `https://wa.me/${whatsapp}`;
  $("#customWa").href = `${wa}?text=${encodeURIComponent("Hi YARNICORN, I'd like to place a custom order.")}`;
  $("#updatesWa").href = `${wa}?text=${encodeURIComponent("Hi YARNICORN, please add me to updates.")}`;
  $("#waBtn").href = $("#waFloat").href = $("#footerWa").href = wa;
  $("#year").textContent = new Date().getFullYear();
}

/* ---------- shop ---------- */
function renderSchema() {
  $("#storeSchema").textContent = JSON.stringify({ "@context":"https://schema.org", "@type":"Store", name:"YARNICORN", description:"Handmade crochet gifts stitched with love in India.", url:"https://yarnicorn.in/" });
  $("#productSchema").textContent = JSON.stringify(S.products.map((p) => ({ "@context":"https://schema.org", "@type":"Product", name:p.name, description:p.description, image:p.image ? `https://yarnicorn.in${p.image}` : undefined, offers:{"@type":"Offer",priceCurrency:"INR",price:p.price,availability:p.stock>0?"https://schema.org/InStock":"https://schema.org/OutOfStock"} })));
}
function renderCategories() {
  const icons = { flowers:"🌸", keychains:"🔑", bags:"👜", scarves:"🧣", "spiderman-collection":"🕸️" };
  $("#categoryGrid").innerHTML = S.cats.map((c) => {
    const slug = typeof c === "string" ? c : c.slug;
    const name = typeof c === "string" ? c : c.name;
    const ps = S.products.filter((p) => p.category === slug);
    const photo = ps.find((p) => p.image)?.image;
    return `<button type="button" class="category-tile" data-cat="${esc(slug)}"><span class="category-art">${photo ? `<img src="${esc(photo)}" alt="" loading="lazy">` : icons[slug] || "🧶"}</span><strong>${esc(name)}</strong><small>${ps.length} piece${ps.length === 1 ? "" : "s"}</small></button>`;
  }).join("");
}
function renderNav() {
  const links = S.cats.map((c) => {
    const slug = typeof c === "string" ? c : c.slug;
    const name = typeof c === "string" ? c : c.name;
    return `<a href="#shop" data-nav-cat="${esc(slug)}">${esc(name)}</a>`;
  }).join("");
  $("#nav").innerHTML = `${links}<button type="button" class="nav-wishlist" id="navWishlist">♡ Wishlist <span class="count" id="mobileWishlistCount" aria-live="polite">${S.wishlist.length}</span></button>`;
  $("#footerCategories").innerHTML = links;
}
function collectionCard(p) { return `<article class="collection-card" data-id="${esc(p.id)}" role="button" tabindex="0" aria-label="Quick view ${esc(p.name)}"><span>${p.image ? `<img src="${esc(p.image)}" alt="${esc(p.name)}" loading="lazy">` : esc(p.emoji)}</span><div><strong>${esc(p.name)}</strong><small>${inr(p.price)}</small></div></article>`; }
function renderCollections() {
  const newest = [...S.products].sort((a,b) => (b.createdAt || b.updatedAt || 0) - (a.createdAt || a.updatedAt || 0)).slice(0,4);
  const blocks = [
    ["Bestsellers", S.products.filter((p) => /bestseller/i.test(p.tag || "")).slice(0,4), "bestsellers"],
    ["New in", newest, "newest"],
    ["Gift favourites", S.products.filter((p) => /gift favourite/i.test(p.tag || "")).slice(0,4), "gift-favourites"],
  ].filter((x) => x[1].length);
  $("#collectionBlocks").innerHTML = blocks.map(([title, ps, key]) => `<section class="collection"><div class="collection-head"><h3>${esc(title)}</h3><button type="button" class="link" data-viewall="${esc(key)}">View all</button></div><div class="collection-grid">${ps.map(collectionCard).join("")}</div></section>`).join("");
}
function renderChips() {
  const cats = [{ slug: "all", name: "All" }, ...S.cats.map((c) => typeof c === "string" ? { slug: c, name: c } : c)];
  $("#chips").innerHTML = cats.map((c) => `<button class="chip${c.slug === S.cat ? " on" : ""}" data-cat="${esc(c.slug)}" role="tab" aria-selected="${c.slug === S.cat}">${esc(c.name)}</button>`).join("");
}
function stockLabel(p) {
  if (p.stock <= 0) return `<span class="stock out">Out of stock</span>`;
  if (p.stock <= 5) return `<span class="stock low">Only ${p.stock} left</span>`;
  return `<span class="stock in">In stock</span>`;
}
function card(p) {
  const sel = selectionFor(p);
  const avail = p.stock - inCart(p.id);
  sel.qty = Math.max(1, Math.min(sel.qty, Math.max(avail, 1)));
  const out = p.stock <= 0, maxed = !out && avail <= 0;
  const images = p.images?.length ? p.images : (p.image ? [p.image] : []);
  return `<article class="card" data-id="${esc(p.id)}">
    <div class="thumb-wrap"><button class="thumb quick-trigger" data-act="quick" aria-label="Quick view ${esc(p.name)}">${images.length ? `<img class="photo-cover" src="${esc(images[0])}" alt="${esc(p.name)}" loading="lazy">${images[1] ? `<img class="photo-second" src="${esc(images[1])}" alt="" loading="lazy">` : ""}` : esc(p.emoji)}${p.tag ? `<span class="tag">${esc(p.tag)}</span>` : ""}</button><button class="wishlist-toggle${S.wishlist.includes(p.id) ? " saved" : ""}" data-act="wish" aria-label="${S.wishlist.includes(p.id) ? "Remove from" : "Add to"} wishlist" aria-pressed="${S.wishlist.includes(p.id)}">${S.wishlist.includes(p.id) ? "♥" : "♡"}</button></div>
    <div class="card-body">
      <button class="card-title quick-trigger" data-act="quick">${esc(p.name)}</button>
      <div class="row" style="justify-content:space-between"><span class="price">${inr(unitPrice(p, sel.options))}</span>${stockLabel(p)}</div>
      <p class="desc">${esc(p.description)}</p>
      <p class="delivery-note">Made in 3–7 days · Delivery in 4–8 days after dispatch</p>
      <div class="product-options">${optionsMarkup(p, sel.options, "card", out || maxed)}</div>
      <div class="row">
        <div class="qty"><button data-act="minus" aria-label="Decrease" ${out || maxed ? "disabled" : ""}>−</button><span>${out || maxed ? 0 : sel.qty}</span><button data-act="plus" aria-label="Increase" ${out || maxed ? "disabled" : ""}>+</button></div>
        <span class="hint">${maxed ? "All available are in your cart" : ""}</span>
      </div>
      <div class="card-actions">
        <button class="btn ghost" data-act="add" ${out || maxed ? "disabled" : ""}>${out ? "Out of stock" : "Add to Cart"}</button>
        <button class="btn primary" data-act="buy" ${out || maxed ? "disabled" : ""}>Buy Now</button>
      </div>
    </div></article>`;
}
function renderGrid() {
  const g = $("#grid");
  if (!S.loaded) { g.innerHTML = `<div class="skeletons">${Array.from({length:4},()=>'<div class="card skeleton"><div class="thumb"></div><div class="card-body"><div class="sk-line"></div><div class="sk-line short"></div></div></div>').join("")}</div>`; return; }
  if (S.failed) { g.innerHTML = `<p class="muted">We could not load the shop. <button class="btn small ghost" id="retry">Try again</button></p>`; return; }
  let list = S.products.filter((p) => S.cat === "all" || p.category === S.cat);
  if (S.collection === "bestsellers") list = list.filter((p) => /bestseller/i.test(p.tag || ""));
  else if (S.collection === "gift-favourites") list = list.filter((p) => /gift favourite/i.test(p.tag || ""));
  const q = S.search.trim().toLowerCase();
  if (q) list = list.filter((p) => `${p.name} ${p.description} ${p.category} ${p.tag}`.toLowerCase().includes(q));
  if (S.sort === "price-low") list.sort((a,b) => a.price-b.price);
  if (S.sort === "price-high") list.sort((a,b) => b.price-a.price);
  if (S.sort === "name") list.sort((a,b) => a.name.localeCompare(b.name));
  if (S.sort === "newest") list.sort((a,b) => (b.createdAt||b.updatedAt||0)-(a.createdAt||a.updatedAt||0));
  g.innerHTML = list.length ? list.map(card).join("") : `<p class="muted">No pieces match this view. Try another category or search. 🧶</p>`;
}
function renderCount() {
  const count = S.cart.reduce((t, l) => t + l.qty, 0);
  $("#cartCount").textContent = count;
  $("#wishlistCount").textContent = S.wishlist.length;
  const mobileWishlistCount = $("#mobileWishlistCount");
  if (mobileWishlistCount) mobileWishlistCount.textContent = S.wishlist.length;
  const bar = $("#mobileCartBar");
  bar.hidden = count === 0;
  if (count) {
    $("#mobileCartLabel").textContent = `${count} item${count === 1 ? "" : "s"} · View cart`;
    $("#mobileCartTotal").textContent = inr(totals().total);
  }
}

function addToCart(p, sel) {
  const avail = p.stock - inCart(p.id);
  const qty = Math.min(sel.qty, avail);
  if (qty <= 0) return false;
  const options = { ...sel.options };
  const note = p.allowNote ? String(sel.note || "").slice(0, 80) : "";
  const key = JSON.stringify(options);
  const line = S.cart.find((l) => l.id === p.id && JSON.stringify(l.options || {}) === key && (l.note || "") === note);
  if (line) line.qty += qty; else S.cart.push({ id: p.id, options, color: options.Colour || options.Color || "", note, qty });
  sel.qty = 1; saveCart(); renderGrid(); renderCount();
  return true;
}

function toggleWishlist(productId) {
  S.wishlist = S.wishlist.includes(productId)
    ? S.wishlist.filter((id) => id !== productId)
    : [...S.wishlist, productId];
  saveWishlist(); renderGrid(); renderCount();
  if (isOpen() && S.view === "wishlist") renderDrawer();
}

$("#chips").addEventListener("click", (e) => {
  const b = e.target.closest("[data-cat]"); if (!b) return;
  S.cat = b.dataset.cat; S.collection = ""; renderChips(); renderGrid();
});
$("#grid").addEventListener("click", (e) => {
  if (e.target.id === "retry") { load(); return; }
  const b = e.target.closest("[data-act]"); const c = e.target.closest(".card");
  if (!b || !c || b.tagName === "SELECT") return;
  const p = pById(c.dataset.id); if (!p) return;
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

/* ---------- category, search and quick view ---------- */
function filterCategory(cat, collection = "") {
  S.cat = cat;
  S.collection = collection;
  S.search = "";
  if ($("#shopSearch")) $("#shopSearch").value = "";
  if ($("#siteSearch")) $("#siteSearch").value = "";
  if (collection === "newest") {
    S.sort = "newest";
    if ($("#sortSelect")) $("#sortSelect").value = "newest";
  }
  renderChips();
  renderGrid();
  $("#shop")?.scrollIntoView({ behavior: "smooth", block: "start" });
  if (location.hash !== "#shop") history.replaceState(null, "", "#shop");
}
$("#categoryGrid").addEventListener("click", (e) => {
  const b = e.target.closest("[data-cat]"); if (b) filterCategory(b.dataset.cat);
});
$("#collectionBlocks").addEventListener("click", (e) => {
  const b = e.target.closest("[data-viewall]");
  if (b) {
    const v = b.dataset.viewall;
    if (v === "bestsellers" || v === "gift-favourites" || v === "newest") filterCategory("all", v);
    else filterCategory(v);
    return;
  }
  const cardEl = e.target.closest(".collection-card[data-id]");
  if (cardEl) {
    const p = pById(cardEl.dataset.id);
    if (p) openQuickView(p);
  }
});
$("#collectionBlocks").addEventListener("keydown", (e) => {
  if (e.key !== "Enter" && e.key !== " ") return;
  const cardEl = e.target.closest(".collection-card[data-id]");
  if (!cardEl) return;
  e.preventDefault();
  const p = pById(cardEl.dataset.id);
  if (p) openQuickView(p);
});
document.addEventListener("click", (e) => {
  if (e.target.closest("#navWishlist")) {
    openDrawer("wishlist");
    $("#nav").classList.remove("open"); $("#menuBtn").setAttribute("aria-expanded", "false");
    return;
  }
  const a = e.target.closest("[data-nav-cat]");
  if (!a) return;
  filterCategory(a.dataset.navCat);
  $("#nav").classList.remove("open"); $("#menuBtn").setAttribute("aria-expanded", "false");
});
$("#shopSearch").addEventListener("input", (e) => { S.search = e.target.value; renderGrid(); });
$("#headerSearch").addEventListener("input", (e) => { S.search = e.target.value; $("#shopSearch").value = e.target.value; renderGrid(); });
$("#sortSelect").addEventListener("change", (e) => { S.sort = e.target.value; renderGrid(); });
$("#searchBtn").addEventListener("click", () => { const box = $("#headerSearch"); box.hidden = !box.hidden; if (!box.hidden) $("#siteSearch").focus(); });
$("#menuBtn").addEventListener("click", () => { const open = $("#nav").classList.toggle("open"); $("#menuBtn").setAttribute("aria-expanded", String(open)); });
$("#wishlistBtn").addEventListener("click", () => openDrawer("wishlist"));

function openQuickView(p) {
  S.quickId = p.id;
  S.galleryIndex = 0;
  const images = p.images?.length ? p.images : (p.image ? [p.image] : []);
  const sel = selectionFor(p);
  const saved = S.wishlist.includes(p.id);
  const available = p.stock - inCart(p.id);
  const wa = `https://wa.me/${S.settings.whatsapp}?text=${encodeURIComponent(`Hi YARNICORN, I’m interested in ${p.name}. Could I ask about a custom order?`)}`;
  const category = S.cats.find((entry) => entry.slug === p.category)?.name || p.category;
  $("#quickBody").innerHTML = `<div class="quick-gallery" id="quickGallery">${renderQuickGallery(p, images, 0)}</div><div class="quick-info"><button type="button" class="wishlist-toggle${saved ? " saved" : ""}" data-qwish aria-label="${saved ? "Remove from" : "Add to"} wishlist" aria-pressed="${saved}">${saved ? "♥" : "♡"}</button><p class="muted">${esc(category)}</p><h2 id="quickTitle">${esc(p.name)}</h2><div class="row"><strong class="price" id="quickPrice">${inr(unitPrice(p, sel.options))}</strong>${stockLabel(p)}</div><p>${esc(p.description)}</p><div class="detail-list">${p.materials ? `<div><strong>Materials:</strong> ${esc(p.materials)}</div>` : ""}${p.dimensions ? `<div><strong>Size:</strong> ${esc(p.dimensions)}</div>` : ""}<div><strong>Made to order:</strong> 3–7 days</div><div><strong>Delivery:</strong> 4–8 days after dispatch</div></div><div class="product-options">${optionsMarkup(p, sel.options, "quick", available <= 0)}</div>${p.allowNote ? `<label class="option-field" for="quickNote"><span>Name or personalisation (optional)</span><input id="quickNote" data-qnote maxlength="80" value="${esc(sel.note)}" ${available <= 0 ? "disabled" : ""}></label>` : ""}<div class="qty quick-qty"><button type="button" data-qqty="-1" aria-label="Decrease quantity" ${available <= 0 || sel.qty <= 1 ? "disabled" : ""}>−</button><span id="quickQty">${Math.min(sel.qty, Math.max(available, 1))}</span><button type="button" data-qqty="1" aria-label="Increase quantity" ${available <= 0 || sel.qty >= available ? "disabled" : ""}>+</button></div><div class="stack" style="margin-top:.8rem"><button class="btn ghost" data-qadd="${esc(p.id)}" ${available<=0?'disabled':''}>${p.stock<=0?'Out of stock':available<=0?'Already in cart':'Add to cart'}</button><button class="btn primary" data-qbuy="${esc(p.id)}" ${available<=0?'disabled':''}>Buy Now</button><a class="btn ghost" href="${esc(wa)}" data-qcustom target="_blank" rel="noopener">Ask about a custom order</a></div></div>`;
  $("#quickView").showModal();
}
function renderQuickGallery(p, images, active) {
  if (!images.length) return `<div class="quick-emoji">${esc(p.emoji)}</div>`;
  return `<img class="quick-main-image" id="quickMainImage" src="${esc(images[active])}" alt="${esc(p.name)} photo ${active + 1}"><div class="quick-thumbs" aria-label="Product photos">${images.map((src, i) => `<button type="button" class="quick-thumb${i === active ? " on" : ""}" data-gallery="${i}" aria-label="Show photo ${i + 1}" aria-pressed="${i === active}"><img src="${esc(src)}" alt="" loading="lazy"></button>`).join("")}</div>`;
}
$("#quickClose").addEventListener("click", () => $("#quickView").close());
$("#quickView").addEventListener("click", (e) => { if (e.target === $("#quickView")) $("#quickView").close(); });
$("#quickBody").addEventListener("click", (e) => {
  const thumb = e.target.closest("[data-gallery]");
  if (thumb) {
    const p = pById(S.quickId); if (!p) return;
    const images = p.images?.length ? p.images : (p.image ? [p.image] : []);
    S.galleryIndex = Number(thumb.dataset.gallery);
    $("#quickGallery").innerHTML = renderQuickGallery(p, images, S.galleryIndex);
    return;
  }
  const qwish = e.target.closest("[data-qwish]");
  if (qwish) {
    toggleWishlist(S.quickId);
    const saved = S.wishlist.includes(S.quickId);
    qwish.classList.toggle("saved", saved); qwish.setAttribute("aria-pressed", String(saved));
    qwish.setAttribute("aria-label", `${saved ? "Remove from" : "Add to"} wishlist`);
    qwish.textContent = saved ? "♥" : "♡";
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
  const custom = e.target.closest("[data-qcustom]");
  if (custom) {
    const p = pById(S.quickId);
    if (p) custom.href = `https://wa.me/${S.settings.whatsapp}?text=${encodeURIComponent(`Hi YARNICORN, I’m interested in ${p.name} (${optionsText(selectionFor(p).options)}). Could I ask about a custom order?`)}`;
    return;
  }
  const b = e.target.closest("[data-qadd], [data-qbuy]"); if (!b) return;
  const p = pById(b.dataset.qadd);
  const product = p || pById(b.dataset.qbuy);
  if (product) {
    const sel = selectionFor(product);
    if (addToCart(product, sel)) {
      toast("Added to cart 🧶");
      $("#quickView").close();
      if (S.view === "wishlist" && isOpen()) renderDrawer();
      if (b.matches("[data-qbuy]")) openDrawer("checkout");
    }
  }
});
$("#quickBody").addEventListener("change", (e) => {
  if (!e.target.matches("[data-option-group]")) return;
  const p = pById(S.quickId), sel = p && selectionFor(p);
  if (!p || !sel) return;
  sel.options[e.target.dataset.optionGroup] = e.target.value;
  $("#quickPrice").textContent = inr(unitPrice(p, sel.options));
});
$("#quickBody").addEventListener("input", (e) => {
  if (e.target.matches("[data-qnote]")) {
    const p = pById(S.quickId);
    if (p) selectionFor(p).note = e.target.value.slice(0, 80);
  }
});
$("#quickBody").addEventListener("touchstart", (e) => {
  S.galleryTouchX = e.changedTouches[0].clientX;
}, { passive: true });
$("#quickBody").addEventListener("touchend", (e) => {
  const delta = e.changedTouches[0].clientX - S.galleryTouchX;
  if (Math.abs(delta) < 40) return;
  const p = pById(S.quickId);
  const images = p?.images?.length ? p.images : (p?.image ? [p.image] : []);
  if (!p || images.length < 2) return;
  S.galleryIndex = (S.galleryIndex + (delta < 0 ? 1 : images.length - 1)) % images.length;
  $("#quickGallery").innerHTML = renderQuickGallery(p, images, S.galleryIndex);
});

/* ---------- drawer ---------- */
const isOpen = () => $("#drawer").classList.contains("on");
let drawerReturnFocus = null;
function openDrawer(view) {
  S.view = view || "cart"; S.msg = ""; S.formErr = "";
  if (S.view === "checkout" && !S.cart.length) S.view = "cart";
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
  if (S.view === "done" && (!S.order || S.order.paymentStatus === "Paid")) S.view = "cart";
}
$("#cartBtn").addEventListener("click", () => openDrawer(!S.cart.length && S.view === "done" ? "done" : "cart"));
$("#mobileCartBtn").addEventListener("click", () => openDrawer("cart"));
$("#closeDrawer").addEventListener("click", closeDrawer);
$("#overlay").addEventListener("click", closeDrawer);
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && isOpen()) { closeDrawer(); return; }
  if (e.key !== "Tab" || !isOpen()) return;
  const drawer = $("#drawer");
  const focusable = [...drawer.querySelectorAll('a[href],button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea:not(:disabled),[tabindex]:not([tabindex="-1"])')];
  if (!focusable.length) { e.preventDefault(); return; }
  const first = focusable[0], last = focusable[focusable.length - 1];
  if (e.shiftKey && (document.activeElement === first || !drawer.contains(document.activeElement))) {
    e.preventDefault(); last.focus();
  } else if (!e.shiftKey && (document.activeElement === last || !drawer.contains(document.activeElement))) {
    e.preventDefault(); first.focus();
  }
});

function sumBox(t) {
  const left = S.settings.freeThreshold > 0 && t.subtotal < S.settings.freeThreshold ? S.settings.freeThreshold - t.subtotal : 0;
  return `<div class="sum">
    <div><span>Subtotal</span><span>${inr(t.subtotal)}</span></div>
    <div><span>Delivery</span><span>${t.delivery ? inr(t.delivery) : "Free"}</span></div>
    <div class="total"><span>Total</span><span>${inr(t.total)}</span></div>
    ${left ? `<p class="hint">Add ${inr(left)} more for free delivery.</p>` : ""}</div>`;
}
function renderDrawer() {
  const body = $("#drawerBody"), title = $("#drawerTitle"), t = totals();
  if (S.view === "wishlist") {
    title.textContent = "Your wishlist";
    const saved = S.wishlist.map((id) => pById(id)).filter(Boolean);
    if (!saved.length) {
      body.innerHTML = `<p class="muted" style="text-align:center;margin:2rem 0">Your wishlist is waiting for something lovely. 🧶</p><button class="btn primary" style="width:100%" data-d="close">Browse the shop</button>`;
      return;
    }
    body.innerHTML = `<div class="wishlist-actions"><button class="btn ghost" data-w="move-all">Move all in-stock to cart</button><button class="btn ghost" data-w="share">Share on WhatsApp</button></div>${saved.map((p) => {
      const sel = selectionFor(p, `wishlist-${p.id}`);
      const available = p.stock - inCart(p.id);
      return `<article class="wishlist-line" data-id="${esc(p.id)}"><div class="mini">${p.image ? `<img src="${esc(p.image)}" alt="">` : esc(p.emoji)}</div><div><strong>${esc(p.name)}</strong><small>${inr(unitPrice(p, sel.options))} · ${p.stock > 0 ? `${p.stock} in stock` : "Out of stock"}</small><div class="product-options">${optionsMarkup(p, sel.options, "wishlist")}</div><div class="row"><button class="btn primary small" data-w="add" data-id="${esc(p.id)}" ${available <= 0 ? "disabled" : ""}>Add to cart</button><button class="link-btn" data-w="remove" data-id="${esc(p.id)}">Remove</button></div></div></article>`;
    }).join("")}`;
  } else if (S.view === "cart") {
    title.textContent = "Your cart";
    if (!S.cart.length) { body.innerHTML = `<p class="muted" style="text-align:center;margin:2rem 0">Your cart is empty 🧶</p><button class="btn primary" style="width:100%" data-d="close">Browse the shop</button>`; return; }
    body.innerHTML = S.cart.map((l, i) => {
      const p = pById(l.id); if (!p) return "";
      const price = unitPrice(p, l.options);
      return `<div class="line">
        <div class="mini">${p.image ? `<img src="${esc(p.image)}" alt="">` : esc(p.emoji)}</div>
        <div><strong>${esc(p.name)}</strong><small>${esc(optionsText(l.options))} · ${inr(price)}${l.note ? `<br>Personalisation: ${esc(l.note)}` : ""}</small>
          <div class="qty" style="margin-top:.3rem"><button data-d="minus" data-i="${i}" aria-label="Decrease">−</button><span>${l.qty}</span><button data-d="plus" data-i="${i}" aria-label="Increase" ${inCart(p.id) >= p.stock ? "disabled" : ""}>+</button></div>
          <button class="link-btn" data-d="del" data-i="${i}">Remove</button></div>
        <strong>${inr(price * l.qty)}</strong></div>`;
    }).join("") + sumBox(t) + `<button class="btn primary" style="width:100%" data-d="checkout">Checkout</button>`;
  } else if (S.view === "checkout") {
    title.textContent = "Checkout";
    const f = S.form, v = (k) => esc(f[k] || "");
    const fld = (k, label, input) => `<div class="field" data-f="${k}"><label for="f_${k}">${label}</label>${input}<div class="err"></div></div>`;
    body.innerHTML = `<form id="coForm" novalidate>
      ${fld("name", "Full name", `<input id="f_name" name="name" autocomplete="name" maxlength="80" value="${v("name")}">`)}
      ${fld("phone", "Phone (10 digits)", `<input id="f_phone" name="phone" inputmode="numeric" autocomplete="tel" maxlength="14" value="${v("phone")}">`)}
      ${fld("email", "Email", `<input id="f_email" name="email" type="email" autocomplete="email" maxlength="120" value="${v("email")}">`)}
      ${fld("pin", "PIN code", `<input id="f_pin" name="pin" inputmode="numeric" maxlength="6" autocomplete="postal-code" value="${v("pin")}">`)}
      <p class="hint pin-status" id="pinStatus" aria-live="polite">${esc(S.locationMessage || "Enter your PIN code to find nearby post offices.")}</p>
      ${fld("locality", "Post office / area", `<select id="f_locality" name="locality" ${S.locations.length ? "" : "disabled"}><option value="">${S.locations.length ? "Choose your post office or area" : "Enter a valid PIN code first"}</option>${S.locations.map((loc, i) => `<option value="${i}"${loc.name === f.locality && loc.district === f.district && loc.state === f.state ? " selected" : ""}>${esc(loc.name)} — ${esc(loc.district)}, ${esc(loc.state)}</option>`).join("")}</select>`)}
      ${fld("district", "District", `<input id="f_district" name="district" value="${v("district")}" readonly>`)}
      ${fld("state", "State", `<input id="f_state" name="state" value="${v("state")}" readonly>`)}
      ${fld("address", "House, street and landmark", `<textarea id="f_address" name="address" rows="3" maxlength="300" autocomplete="street-address">${v("address")}</textarea>`)}
      ${fld("notes", "Notes (optional)", `<textarea id="f_notes" name="notes" rows="2" maxlength="300">${v("notes")}</textarea>`)}
      ${sumBox(t)}
      <div class="msg" id="formErr" ${S.formErr ? "" : "hidden"}>${esc(S.formErr)}</div>
      <div class="stack"><button class="btn primary" type="submit" id="placeBtn">Place order &amp; pay</button>
      <button class="btn ghost" type="button" data-d="cart">Back to cart</button></div></form>`;
    renderPincodeLocations();
    if (/^\d{6}$/.test(String(f.pin || "")) && !S.locations.length && !S.locationMessage) queuePincodeLookup(f.pin, true);
  } else {
    renderDone(body, title);
  }
}
function renderDone(body, title) {
  const o = S.order; if (!o) { S.view = "cart"; renderDrawer(); return; }
  title.textContent = "Order confirmed";
  const destination = [o.customer.address, o.customer.locality, o.customer.district, o.customer.state].filter(Boolean).join(", ");
  const st = S.settings, paid = o.paymentStatus === "Paid";
  const upi = `upi://pay?pa=${encodeURIComponent(st.upiId)}&pn=${encodeURIComponent("YARNICORN")}&am=${o.total}&cu=INR&tn=${encodeURIComponent("Order " + o.orderNo)}`;
  const wa = `https://wa.me/${st.whatsapp}?text=${encodeURIComponent(`Hi YARNICORN! I placed order ${o.orderNo} for ${inr(o.total)}${paid ? " (paid online)" : " and have paid via UPI"}. Name: ${o.customer.name}, Phone: ${o.customer.phone}. Please confirm.`)}`;
  let pay = "";
  if (!paid && S.rz) pay = `<button class="btn primary" style="width:100%" data-d="paynow">Pay ${inr(o.total)} now</button>`;
  else if (!paid) pay = `<div class="stack"><a class="btn primary" href="${esc(upi)}">Pay with UPI app</a>
      <p class="hint">UPI ID: <strong>${esc(st.upiId)}</strong> · Amount: <strong>${inr(o.total)}</strong> · Note: ${esc(o.orderNo)}</p>
      <a class="btn wa" href="${esc(wa)}" target="_blank" rel="noopener">Send payment confirmation on WhatsApp</a>
      <p class="hint">We mark your order Paid after checking the payment.</p></div>`;
  body.innerHTML = `<div class="done"><div class="big-emoji">${paid ? "🎉" : "🧶"}</div>
    <h3>Order ${esc(o.orderNo)}</h3>
    <p>Thank you for supporting handmade! Your order is being prepared with love.</p></div>
    ${S.msg ? `<div class="msg">${esc(S.msg)}</div>` : ""}
    <div class="box">${o.items.map((i) => `<div class="row order-line" style="justify-content:space-between"><span>${esc(i.emoji)} ${esc(i.name)} (${esc(optionsText(i.options || { Colour: i.color }))}) × ${i.qty}${i.note ? `<small>Personalisation: ${esc(i.note)}</small>` : ""}</span><span>${inr(i.price * i.qty)}</span></div>`).join("")}
      <div class="sum"><div><span>Delivery</span><span>${o.delivery ? inr(o.delivery) : "Free"}</span></div><div class="total"><span>Total</span><span>${inr(o.total)}</span></div></div></div>
    <div class="box"><strong>Delivering to</strong><br>${esc(o.customer.name)}, ${esc(o.customer.phone)}<br>${esc(destination)} - ${esc(o.customer.pin)}</div>
    <p>Payment status: <span class="pill ${esc(o.paymentStatus)}">${esc(o.paymentStatus)}</span></p>
    ${pay}
    <button class="btn ghost" style="width:100%;margin-top:.8rem" data-d="close">Continue shopping</button>`;
}

$("#drawerBody").addEventListener("click", (e) => {
  const wish = e.target.closest("[data-w]");
  if (wish) {
    if (wish.dataset.w === "remove") toggleWishlist(wish.dataset.id);
    if (wish.dataset.w === "add" && addWishlistProduct(wish.dataset.id)) toast("Added to cart 🧶");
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
  if (a === "close") { closeDrawer(); location.hash = "#shop"; }
  else if (a === "minus" && l) { l.qty = Math.max(1, l.qty - 1); saveCart(); renderDrawer(); renderCount(); renderGrid(); }
  else if (a === "plus" && l) {
    const p = pById(l.id);
    if (p && inCart(p.id) < p.stock) l.qty++; else toast("That is all we have in stock");
    saveCart(); renderDrawer(); renderCount(); renderGrid();
  }
  else if (a === "del" && l) { S.cart.splice(i, 1); saveCart(); renderDrawer(); renderCount(); renderGrid(); }
  else if (a === "checkout") { S.view = "checkout"; S.formErr = ""; renderDrawer(); }
  else if (a === "cart") { S.view = "cart"; renderDrawer(); }
  else if (a === "paynow") { S.msg = ""; startRazorpay(); }
});
$("#drawerBody").addEventListener("input", (e) => {
  if (e.target.name && S.view === "checkout") {
    if (e.target.name === "pin") e.target.value = e.target.value.replace(/\D/g, "").slice(0, 6);
    S.form[e.target.name] = e.target.value;
    ls.set("yc_form", S.form);
    if (e.target.name === "pin") queuePincodeLookup(e.target.value);
  }
});
$("#drawerBody").addEventListener("change", (e) => {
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
  $("#f_district").value = S.form.district;
  $("#f_state").value = S.form.state;
  ls.set("yc_form", S.form);
});
$("#drawerBody").addEventListener("submit", (e) => { e.preventDefault(); if (e.target.id === "coForm") placeOrder(); });

/* ---------- checkout ---------- */
function validate(f) {
  const e = {};
  let ph = String(f.phone || "").replace(/\D/g, "");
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
  select.disabled = !S.locations.length;
  select.value = index >= 0 ? String(index) : "";
  const location = index >= 0 ? S.locations[index] : null;
  $("#f_district").value = location?.district || S.form.district || "";
  $("#f_state").value = location?.state || S.form.state || "";
  $("#pinStatus").textContent = S.locationMessage || "Enter your PIN code to find nearby post offices.";
}
function queuePincodeLookup(value, preserveSelection = false) {
  const pin = String(value || "").replace(/\D/g, "");
  const requestId = ++S.pinLookup;
  clearTimeout(queuePincodeLookup.timer);
  S.locations = [];
  if (!preserveSelection) {
    S.form.locality = ""; S.form.district = ""; S.form.state = "";
  }
  S.locationMessage = pin.length === 6 ? "Looking up post offices…" : "";
  renderPincodeLocations();
  ls.set("yc_form", S.form);
  if (pin.length !== 6) return;
  queuePincodeLookup.timer = setTimeout(async () => {
    try {
      const { locations } = await api("/pincode?code=" + encodeURIComponent(pin));
      if (requestId !== S.pinLookup) return;
      S.locations = locations;
      if (locations.length === 1) {
        S.form.locality = locations[0].name;
        S.form.district = locations[0].district;
        S.form.state = locations[0].state;
        S.locationMessage = "Location filled from your PIN code.";
      } else {
        S.locationMessage = locations.length ? `${locations.length} post offices found. Choose the closest match.` : "No post offices found. Enter your location in the address manually.";
      }
      renderPincodeLocations();
      ls.set("yc_form", S.form);
    } catch (err) {
      if (requestId !== S.pinLookup) return;
      S.locationMessage = err instanceof TypeError
        ? "Post office lookup is unavailable. Include your area, district and state in the full address."
        : err.message || "Location lookup unavailable. Enter your location in the address manually.";
      renderPincodeLocations();
    }
  }, 350);
}
async function placeOrder() {
  if (S.busy) return;
  const errs = validate(S.form);
  document.querySelectorAll("#coForm .field").forEach((el) => {
    const m = errs[el.dataset.f] || ""; el.classList.toggle("bad", !!m); $(".err", el).textContent = m;
  });
  const first = Object.keys(errs)[0];
  if (first) { $("#f_" + first).focus(); return; }
  S.busy = true; const btn = $("#placeBtn"); btn.disabled = true; btn.textContent = "Placing your order…";
  try {
    const d = await api("/order", { method: "POST", body: JSON.stringify({ customer: S.form, items: S.cart.map(({ id, color, options, note, qty }) => ({ id, color, options, note, qty })) }) });
    S.order = d.order; S.rz = d.razorpay; S.cart = []; saveCart(); S.msg = ""; S.view = "done";
    renderCount(); renderDrawer(); load();
    if (d.razorpay) startRazorpay();
  } catch (err) {
    S.formErr = err.message; const box = $("#formErr");
    if (box) { box.textContent = err.message; box.hidden = false; }
    btn.disabled = false; btn.textContent = "Place order & pay";
    if (err.status === 409 || err.status === 400) load();
  } finally { S.busy = false; }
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
  try { await loadRzp(); } catch { S.msg = "Could not open the payment window. Check your connection and tap Pay now."; renderDrawer(); return; }
  const rp = new window.Razorpay({
    key: z.keyId, amount: z.amount, currency: "INR", name: "YARNICORN", description: "Order " + o.orderNo, order_id: z.orderId,
    prefill: { name: o.customer.name, email: o.customer.email, contact: o.customer.phone },
    notes: { orderNo: o.orderNo }, theme: { color: getComputedStyle(document.documentElement).getPropertyValue("--accent").trim() },
    handler: async (r) => {
      try {
        const v = await api("/verify", { method: "POST", body: JSON.stringify({ orderNo: o.orderNo, razorpay_order_id: r.razorpay_order_id, razorpay_payment_id: r.razorpay_payment_id, razorpay_signature: r.razorpay_signature }) });
        S.order = v.order; S.msg = "";
      } catch {
        S.msg = `We received your payment but could not confirm it yet. Please WhatsApp us your order number ${o.orderNo}.`;
      }
      renderDrawer(); load();
    },
    modal: { ondismiss: () => { if (S.order.paymentStatus !== "Paid" && !S.msg) { S.msg = "Payment not completed. Your order is saved. Tap Pay now to finish."; renderDrawer(); } } },
  });
  rp.on("payment.failed", (r) => { S.msg = `Payment failed: ${r.error?.description || "please try again"}. Tap Pay now to retry.`; renderDrawer(); });
  rp.open();
}

/* ---------- tracking ---------- */
$("#trackForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = e.target, out = $("#trackOut");
  out.textContent = "Looking it up…";
  try {
    const q = new URLSearchParams({ order: f.order.value.trim(), phone: f.phone.value.trim() });
    const { order: o } = await api("/track?" + q);
    out.innerHTML = `<div class="box"><strong>${esc(o.orderNo)}</strong><br>Order status: <span class="pill">${esc(o.orderStatus)}</span> · Payment: <span class="pill ${esc(o.paymentStatus)}">${esc(o.paymentStatus)}</span><br>${o.items.map((i) => `${esc(i.name)}${i.options ? ` (${esc(optionsText(i.options))})` : ""} × ${i.qty}${i.note ? ` — ${esc(i.note)}` : ""}`).join(", ")}<br>Total: ${inr(o.total)}</div>`;
  } catch (err) { out.textContent = err.message; }
});

/* ---------- start ---------- */
renderCount();
load();
setInterval(load, 30000);
})();
