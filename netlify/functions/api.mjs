import { getStore } from "@netlify/blobs";
import { del as deleteVercelBlob, get as getVercelBlob, list as listVercelBlobs, put as putVercelBlob } from "@vercel/blob";
import crypto from "node:crypto";

export const config = { path: "/api/*" };

const CATEGORIES = ["flowers", "bouquets", "plushies", "keychains", "bags", "accessories", "custom gifts"];
const PAY = ["Pending", "Paid", "Failed", "Refunded"];
const STAT = ["Placed", "Preparing", "Shipped", "Delivered", "Cancelled"];
const DEF_SETTINGS = {
  whatsapp: "919108186610",
  instagram: "https://instagram.com/yarnicorn",
  email: "hello@yarnicorn.in",
  upiId: "7975370066@ybl",
  deliveryCharge: 60,
  freeThreshold: 999,
  announcement: "",
};

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

/* ---------- helpers ---------- */
const J = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers },
  });
const bad = (status, msg) => { throw new HttpError(status, msg); };
const clean = (v, max) =>
  String(v ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
const int = (v, min, max, def) => {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : def;
};
const sha = (s) => crypto.createHash("sha256").update(s).digest();
const safeEq = (a, b) => crypto.timingSafeEqual(sha(String(a)), sha(String(b)));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const env = (k) => process.env[k] || "";
function vercelStore() {
  const options = { access: "private" };
  return {
    async get(key, opts = {}) {
      const blob = await getVercelBlob(key, { ...options, useCache: false });
      if (!blob || blob.statusCode !== 200) return null;
      const value = await new Response(blob.stream).text();
      return opts.type === "json" ? JSON.parse(value) : value;
    },
    async setJSON(key, value) {
      await putVercelBlob(key, JSON.stringify(value), { ...options, allowOverwrite: true, contentType: "application/json" });
    },
    async set(key, value) {
      await putVercelBlob(key, value, { ...options, allowOverwrite: true, contentType: "text/plain; charset=utf-8" });
    },
    async delete(key) {
      await deleteVercelBlob(key);
    },
    async list({ prefix }) {
      const blobs = [];
      let cursor;
      do {
        const page = await listVercelBlobs({ prefix, limit: 1000, cursor });
        blobs.push(...page.blobs.map((blob) => ({ key: blob.pathname })));
        cursor = page.hasMore ? page.cursor : undefined;
      } while (cursor);
      return { blobs };
    },
  };
}
const usingVercelStorage = () => env("VERCEL") === "1" || env("YARNICORN_STORAGE") === "vercel";
const store = () => {
  if (!usingVercelStorage()) return getStore({ name: "yarnicorn", consistency: "strong" });
  if (!env("BLOB_READ_WRITE_TOKEN") && !(env("BLOB_STORE_ID") && env("VERCEL_OIDC_TOKEN"))) {
    bad(500, "Server storage is not configured. Connect a private Vercel Blob store to this project.");
  }
  return vercelStore();
};

const clientIp = (req) => (req.headers.get("x-nf-client-connection-ip") || req.headers.get("x-forwarded-for") || "unknown").split(",")[0].trim().slice(0,100);
async function rateLimit(s, req, scope, max, windowMs) {
  const key = `rate:${scope}:${crypto.createHash("sha256").update(clientIp(req)).digest("hex")}`;
  const now = Date.now();
  let record = await s.get(key, { type: "json" });
  record = record && record.until > now ? record : { until: now + windowMs, count: 0 };
  record.count++;
  await s.setJSON(key, record);
  if (record.count > max) bad(429, scope === "login" ? "Too many login attempts. Try again later." : "Too many requests. Try again later.");
}

async function readBody(req, limit = 20000) {
  const text = await req.text();
  if (text.length > limit) bad(413, "Request is too large");
  try { return JSON.parse(text || "{}"); } catch { return bad(400, "Invalid JSON"); }
}

/* ---------- admin tokens ---------- */
const sign = (payload) => crypto.createHmac("sha256", env("TOKEN_SECRET")).update(payload).digest("base64url");
function makeToken() {
  const payload = Buffer.from(JSON.stringify({ exp: Date.now() + 12 * 3600 * 1000 })).toString("base64url");
  return `${payload}.${sign(payload)}`;
}
function requireAdmin(req) {
  if (!env("TOKEN_SECRET")) bad(500, "Server is not configured");
  const token = req.headers.get("x-token") || "";
  const [payload, sig] = token.split(".");
  if (!payload || !sig || !safeEq(sig, sign(payload))) bad(401, "Please log in again");
  let data;
  try { data = JSON.parse(Buffer.from(payload, "base64url").toString()); } catch { bad(401, "Please log in again"); }
  if (!data.exp || data.exp < Date.now()) bad(401, "Session expired. Please log in again");
}

/* ---------- data ---------- */
async function getSettings(s) {
  const saved = (await s.get("settings", { type: "json" })) || {};
  return { ...DEF_SETTINGS, ...saved };
}
function seedProducts() {
  const now = Date.now();
  return [
    { id: "p_sunflower", name: "Sunflower Bloom", price: 199, stock: 15, category: "flowers", colors: ["Yellow", "Cream", "Blush Pink"], tag: "Bestseller", emoji: "🌻", description: "A cheerful hand-crocheted sunflower that never wilts. Perfect for desks and shelves.", images: [], imageVer: 0, featured: true, createdAt: now, updatedAt: now },
    { id: "p_bunny", name: "Bunny Plushie", price: 549, stock: 6, category: "plushies", colors: ["Cream", "Pastel Pink", "Sage"], tag: "New", emoji: "🐰", description: "Soft, huggable amigurumi bunny made with baby-soft cotton yarn.", images: [], imageVer: 0, featured: false, createdAt: now - 86400000, updatedAt: now },
    { id: "p_bouquet", name: "Tulip Bouquet", price: 899, stock: 4, category: "bouquets", colors: ["Pastel Mix", "Pink", "Peach"], tag: "Gift favourite", emoji: "💐", description: "A bouquet of five crochet tulips wrapped in a ribbon. A gift that lasts forever.", images: [], imageVer: 0, featured: true, createdAt: now - 172800000, updatedAt: now },
  ];
}
async function getProducts(s) {
  let list = await s.get("products", { type: "json" });
  if (!Array.isArray(list)) { list = seedProducts(); await s.setJSON("products", list); }
  return list;
}
const pubProduct = (p) => ({
  id: p.id, name: p.name, price: p.price, stock: p.stock, category: p.category,
  colors: p.colors, tag: p.tag, emoji: p.emoji, description: p.description,
  materials: p.materials || "", dimensions: p.dimensions || "",
  featured: !!p.featured, createdAt: p.createdAt || p.updatedAt || 0, updatedAt: p.updatedAt || 0,
  image: p.imageVer ? `/api/image?id=${encodeURIComponent(p.id)}&n=0&v=${p.imageVer}` : "",
  images: Array.from({ length: p.imageCount || (p.imageVer ? 1 : 0) }, (_, n) => `/api/image?id=${encodeURIComponent(p.id)}&n=${n}&v=${p.imageVer || 0}`),
});
const pubOrder = (o) => ({
  orderNo: o.orderNo, createdAt: o.createdAt, updatedAt: o.updatedAt || o.createdAt, customer: o.customer, items: o.items,
  subtotal: o.subtotal, delivery: o.delivery, total: o.total,
  paymentStatus: o.paymentStatus, orderStatus: o.orderStatus, paymentMethod: o.paymentMethod || "upi",
  needsAttention: !!o.needsAttention, stockReduced: !!o.stockReduced, stockRestored: !!o.stockRestored,
  history: Array.isArray(o.history) ? o.history.slice(-20) : [],
});
const getOrder = (s, no) => s.get(`order:${no}`, { type: "json" });
const saveOrder = (s, o) => s.setJSON(`order:${o.orderNo}`, o);

async function mutateStock(s, order, direction) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const products = await getProducts(s);
    let needsAttention = false;
    for (const it of order.items) {
      const p = products.find((x) => x.id === it.id);
      if (!p) continue;
      if (direction === "reduce") {
        if (p.stock < it.qty) needsAttention = true;
        p.stock = Math.max(0, p.stock - it.qty);
      } else p.stock = Math.min(9999, p.stock + it.qty);
      p.updatedAt = Date.now();
    }
    await s.setJSON("products", products);
    return needsAttention;
  }
  bad(409, "Stock changed during checkout. Please try again.");
}
async function reduceStock(s, order) {
  if (order.stockReduced && !order.stockRestored) return false;
  const needsAttention = await mutateStock(s, order, "reduce");
  order.stockReduced = true;
  order.stockRestored = false;
  order.needsAttention = needsAttention || false;
  return needsAttention;
}
async function restoreStock(s, order) {
  if (!order.stockReduced || order.stockRestored) return false;
  await mutateStock(s, order, "restore");
  order.stockRestored = true;
  order.needsAttention = false;
  return true;
}

/* ---------- Razorpay ---------- */
const rzpOn = () => !!(env("RAZORPAY_KEY_ID") && env("RAZORPAY_KEY_SECRET"));
async function createRzpOrder(order) {
  const auth = Buffer.from(`${env("RAZORPAY_KEY_ID")}:${env("RAZORPAY_KEY_SECRET")}`).toString("base64");
  let r, d = {};
  try {
    r = await fetch("https://api.razorpay.com/v1/orders", {
      method: "POST",
      headers: { Authorization: `Basic ${auth}`, "content-type": "application/json" },
      body: JSON.stringify({ amount: order.total * 100, currency: "INR", receipt: order.orderNo, notes: { orderNo: order.orderNo } }),
    });
    d = await r.json();
  } catch { /* handled below */ }
  if (!r || !r.ok || !d.id) bad(502, "Could not start the payment. Please try again.");
  return d.id;
}

/* ---------- public handlers ---------- */
async function placeOrder(req, s) {
  const b = await readBody(req);
  const c = b.customer || {};
  let phone = String(c.phone || "").replace(/\D/g, "");
  if (phone.length === 12 && phone.startsWith("91")) phone = phone.slice(2);
  const customer = {
    name: clean(c.name, 80), phone,
    email: clean(c.email, 120).toLowerCase(),
    address: clean(c.address, 300),
    pin: String(c.pin || "").replace(/\D/g, ""),
    locality: clean(c.locality, 100), district: clean(c.district, 100), state: clean(c.state, 100),
    notes: clean(c.notes, 300),
  };
  if (customer.name.length < 2) bad(400, "Please enter your name");
  if (!/^[6-9]\d{9}$/.test(customer.phone)) bad(400, "Enter a valid 10-digit phone number");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(customer.email)) bad(400, "Enter a valid email address");
  if (customer.address.length < 10) bad(400, "Please enter your full address");
  if (!/^[1-9]\d{5}$/.test(customer.pin)) bad(400, "Enter a valid 6-digit PIN code");

  if (!Array.isArray(b.items) || !b.items.length || b.items.length > 30) bad(400, "Your cart is empty");
  const products = await getProducts(s);
  const lines = new Map();
  const perProduct = new Map();
  for (const raw of b.items) {
    const p = products.find((x) => x.id === raw?.id);
    if (!p) bad(400, "A product in your cart is no longer available");
    const qty = int(raw.qty, 1, 99, 0);
    if (!qty) bad(400, "Invalid quantity");
    const color = p.colors.includes(raw.color) ? raw.color : p.colors[0];
    const total = (perProduct.get(p.id) || 0) + qty;
    if (total > p.stock) bad(409, p.stock > 0 ? `Only ${p.stock} left of ${p.name}` : `${p.name} is out of stock`);
    perProduct.set(p.id, total);
    const key = `${p.id}|${color}`;
    const line = lines.get(key) || { id: p.id, name: p.name, color, qty: 0, price: p.price, emoji: p.emoji };
    line.qty += qty;
    lines.set(key, line);
  }
  const items = [...lines.values()];
  const settings = await getSettings(s);
  const subtotal = items.reduce((t, i) => t + i.price * i.qty, 0);
  const delivery = settings.freeThreshold > 0 && subtotal >= settings.freeThreshold ? 0 : settings.deliveryCharge;
  const d = new Date();
  const orderNo = `YC-${String(d.getFullYear()).slice(2)}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
  const order = {
    orderNo, createdAt: d.toISOString(), updatedAt: d.toISOString(), customer, items, subtotal, delivery, total: subtotal + delivery,
    paymentStatus: "Pending", orderStatus: "Placed", razorpayOrderId: "", razorpayPaymentId: "",
    paymentMethod: rzpOn() ? "razorpay" : "upi", stockReduced: false, stockRestored: false, needsAttention: false,
    history: [{ at: d.toISOString(), who: "customer", what: "Order placed" }],
  };
  let razorpay = null;
  if (rzpOn()) {
    order.razorpayOrderId = await createRzpOrder(order);
    razorpay = { keyId: env("RAZORPAY_KEY_ID"), orderId: order.razorpayOrderId, amount: order.total * 100 };
  }
  await saveOrder(s, order);
  return J({ order: pubOrder(order), razorpay }, 201);
}

async function markPaidFromRazorpay(s, rid, pid = "") {
  const { blobs } = await s.list({ prefix: "order:" });
  for (const x of blobs) {
    const order = await s.get(x.key, { type: "json" });
    if (!order || order.razorpayOrderId !== rid) continue;
    if (order.paymentStatus !== "Paid") {
      order.paymentStatus = "Paid";
      order.razorpayPaymentId = pid.slice(0, 60);
      await reduceStock(s, order);
      order.updatedAt = new Date().toISOString();
      order.history = order.history || [];
      order.history.push({ at: order.updatedAt, who: "Razorpay", what: "Payment captured" });
      await saveOrder(s, order);
    }
    return order;
  }
  return null;
}

async function verifyPayment(req, s) {
  if (!rzpOn()) bad(400, "Online payments are not enabled");
  const b = await readBody(req);
  const order = await getOrder(s, clean(b.orderNo, 40));
  const rid = String(b.razorpay_order_id || "");
  const pid = String(b.razorpay_payment_id || "");
  const sig = String(b.razorpay_signature || "");
  if (!order || !order.razorpayOrderId || order.razorpayOrderId !== rid || !pid || !sig) bad(400, "Invalid payment details");
  const expected = crypto.createHmac("sha256", env("RAZORPAY_KEY_SECRET")).update(`${rid}|${pid}`).digest("hex");
  if (!safeEq(expected, sig)) bad(400, "Payment verification failed");
  if (order.paymentStatus !== "Paid") {
    order.paymentStatus = "Paid";
    order.razorpayPaymentId = pid.slice(0, 60);
    await reduceStock(s, order);
    order.updatedAt = new Date().toISOString();
    order.history = order.history || [];
    order.history.push({ at: order.updatedAt, who: "Razorpay", what: "Payment verified" });
    await saveOrder(s, order);
  }
  return J({ order: pubOrder(order) });
}

async function track(req, url, s) {
  await rateLimit(s, req, "track", 20, 10 * 60 * 1000);
  const no = clean(url.searchParams.get("order"), 40).toUpperCase();
  let phone = String(url.searchParams.get("phone") || "").replace(/\D/g, "");
  if (phone.length > 10) phone = phone.slice(-10);
  const order = no ? await getOrder(s, no) : null;
  if (!order || order.customer.phone !== phone) bad(404, "No order found with those details");
  return J({ order: pubOrder(order) });
}

async function lookupPincode(req, url, s) {
  await rateLimit(s, req, "pincode", 60, 15 * 60 * 1000);
  const pin = url.searchParams.get("code") || "";
  if (!/^\d{6}$/.test(pin)) bad(400, "Enter a valid 6-digit PIN code");

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 6000);
  let response;
  try {
    response = await fetch(`https://api.postalpincode.in/pincode/${pin}`, { signal: controller.signal });
  } catch {
    bad(502, "Postal lookup is temporarily unavailable. Enter your location in the address manually.");
  } finally {
    clearTimeout(timeout);
  }
  if (!response.ok) bad(502, "Postal lookup is temporarily unavailable. Enter your location in the address manually.");

  let result;
  try { result = await response.json(); } catch { bad(502, "Postal lookup returned an invalid response."); }
  const offices = Array.isArray(result) && result[0]?.Status === "Success" && Array.isArray(result[0].PostOffice)
    ? result[0].PostOffice : [];
  const locations = offices.map((office) => ({
    name: clean(office.Name, 100),
    district: clean(office.District, 100),
    state: clean(office.State, 100),
  })).filter((office) => office.name && office.district && office.state);
  return J({ locations });
}

async function image(url, s) {
  const id = url.searchParams.get("id") || "";
  const n = int(url.searchParams.get("n"), 0, 2, 0);
  if (!/^[\w-]+$/.test(id)) bad(404, "Not found");
  const data = await s.get(`img:${id}:${n}`) || (n === 0 ? await s.get(`img:${id}`) : null);
  const m = data && /^data:(image\/(?:jpeg|png|webp));base64,(.+)$/.exec(data);
  if (!m) bad(404, "Not found");
  return new Response(Buffer.from(m[2], "base64"), {
    headers: { "content-type": m[1], "cache-control": "public, max-age=31536000, immutable" },
  });
}

/* ---------- admin handlers ---------- */
async function adminLogin(req, s) {
  await rateLimit(s, req, "login", 8, 15 * 60 * 1000);
  const b = await readBody(req, 2000);
  if (!env("ADMIN_PASSWORD") || !env("TOKEN_SECRET")) bad(500, "Server is not configured: set ADMIN_PASSWORD and TOKEN_SECRET");
  if (!safeEq(String(b.password || ""), env("ADMIN_PASSWORD"))) { await sleep(1000); bad(401, "Wrong password"); }
  return J({ token: makeToken(), expiresInHours: 12 });
}

async function adminStats(s) {
  const { blobs } = await s.list({ prefix: "order:" });
  const orders = (await Promise.all(blobs.map((x) => s.get(x.key, { type: "json" })))).filter(Boolean);
  const today = new Date().toISOString().slice(0, 10);
  const products = await getProducts(s);
  return J({ stats: {
    totalOrders: orders.length,
    unpaidCount: orders.filter((o) => o.paymentStatus === "Pending" || o.paymentStatus === "Failed").length,
    paidRevenue: orders.filter((o) => o.paymentStatus === "Paid" && o.orderStatus !== "Cancelled").reduce((n, o) => n + o.total, 0),
    ordersToday: orders.filter((o) => String(o.createdAt).startsWith(today)).length,
    lowStockCount: products.filter((p) => p.stock <= 3).length,
  } });
}

async function adminOrders(s) {
  const { blobs } = await s.list({ prefix: "order:" });
  const orders = (await Promise.all(blobs.map((x) => s.get(x.key, { type: "json" })))).filter(Boolean);
  orders.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return J({ orders });
}

async function adminOrderUpdate(req, s) {
  const b = await readBody(req);
  const order = await getOrder(s, clean(b.orderNo, 40));
  if (!order) bad(404, "Order not found");
  if (b.paymentStatus !== undefined) {
    if (!PAY.includes(b.paymentStatus)) bad(400, "Invalid payment status");
    const next = b.paymentStatus;
    if (next === "Paid") await reduceStock(s, order);
    if (next === "Cancelled" || next === "Refunded") await restoreStock(s, order);
    order.paymentStatus = next;
  }
  if (b.orderStatus !== undefined) {
    if (!STAT.includes(b.orderStatus)) bad(400, "Invalid order status");
    order.orderStatus = b.orderStatus;
    if (b.orderStatus === "Cancelled") await restoreStock(s, order);
  }
  order.updatedAt = new Date().toISOString();
  order.history = order.history || [];
  order.history.push({ at: order.updatedAt, who: "admin", what: `${b.paymentStatus ? `Payment: ${b.paymentStatus}` : ""}${b.paymentStatus && b.orderStatus ? "; " : ""}${b.orderStatus ? `Order: ${b.orderStatus}` : ""}` });
  await saveOrder(s, order);
  return J({ order });
}

async function adminProductSave(req, s) {
  const b = await readBody(req, 1400000);
  const products = await getProducts(s);
  const existing = b.id ? products.find((p) => p.id === b.id) : null;
  if (b.id && !existing) bad(404, "Product not found");
  const name = clean(b.name, 80);
  if (name.length < 2) bad(400, "Product name is required");
  const price = int(b.price, 1, 1000000, 0);
  if (!price) bad(400, "Enter a valid price");
  if (!CATEGORIES.includes(b.category)) bad(400, "Choose a valid category");
  const colorSrc = Array.isArray(b.colors) ? b.colors.join(",") : String(b.colors || "");
  let colors = colorSrc.split(",").map((x) => clean(x, 30)).filter(Boolean).slice(0, 12);
  if (!colors.length) colors = ["Default"];
  const p = existing || { id: `p_${crypto.randomBytes(5).toString("hex")}`, imageVer: 0, createdAt: Date.now() };
  Object.assign(p, {
    name, price, stock: int(b.stock, 0, 9999, 0), category: b.category, colors,
    tag: clean(b.tag, 24), emoji: clean(b.emoji, 8) || "🧶", description: clean(b.description, 600),
    materials: clean(b.materials, 160), dimensions: clean(b.dimensions, 100),
    featured: b.featured === true, updatedAt: Date.now(),
  });
  if (Array.isArray(b.images)) {
    if (b.images.length > 3) bad(400, "A maximum of 3 photos is allowed");
    for (const image of b.images) {
      if (typeof image !== "string" || image.length > 450000 || !/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(image)) bad(400, "An image is invalid or too large");
    }
    const storedImages = await s.list({ prefix: `img:${p.id}` }).then((r) => r.blobs.map((x) => x.key))
      .then((keys) => keys.filter((key) => key === `img:${p.id}` || key.startsWith(`img:${p.id}:`)));
    for (const key of storedImages) await s.delete(key);
    for (let n = 0; n < b.images.length; n++) {
      await s.set(`img:${p.id}:${n}`, b.images[n]);
    }
    p.imageCount = b.images.length;
    p.imageVer = b.images.length ? Date.now() : 0;
  } else if (typeof b.image === "string" && b.image) {
    if (b.image.length > 450000 || !/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(b.image)) bad(400, "Image is invalid or too large");
    await s.set(`img:${p.id}:0`, b.image);
    await s.delete(`img:${p.id}`);
    p.imageCount = 1;
    p.imageVer = Date.now();
  } else if (b.removeImage) {
    const storedImages = await s.list({ prefix: `img:${p.id}` }).then((r) => r.blobs.map((x) => x.key))
      .then((keys) => keys.filter((key) => key === `img:${p.id}` || key.startsWith(`img:${p.id}:`)));
    for (const key of storedImages) await s.delete(key);
    p.imageCount = 0;
    p.imageVer = 0;
  }
  if (!existing) products.push(p);
  await s.setJSON("products", products);
  return J({ product: pubProduct(p) }, existing ? 200 : 201);
}

async function adminProductDelete(url, s) {
  const id = url.searchParams.get("id") || "";
  const products = await getProducts(s);
  const next = products.filter((p) => p.id !== id);
  if (next.length === products.length) bad(404, "Product not found");
  await s.setJSON("products", next);
  if (/^[\w-]+$/.test(id)) {
    const storedImages = await s.list({ prefix: `img:${id}` }).then((r) => r.blobs.map((x) => x.key))
      .then((keys) => keys.filter((key) => key === `img:${id}` || key.startsWith(`img:${id}:`)));
    for (const key of storedImages) await s.delete(key);
  }
  return J({ deleted: true });
}

async function adminSettingsSave(req, s) {
  const b = await readBody(req);
  const cur = await getSettings(s);
  const whatsapp = String(b.whatsapp ?? cur.whatsapp).replace(/\D/g, "");
  if (!/^\d{10,15}$/.test(whatsapp)) bad(400, "WhatsApp number must include country code, e.g. 919108186610");
  const instagram = clean(b.instagram ?? cur.instagram, 200);
  if (instagram && !/^https?:\/\//i.test(instagram)) bad(400, "Instagram link must start with https://");
  const email = clean(b.email ?? cur.email, 120);
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) bad(400, "Enter a valid email");
  const upiId = clean(b.upiId ?? cur.upiId, 80);
  if (upiId && !/^[\w.\-]{2,}@[\w]{2,}$/.test(upiId)) bad(400, "Enter a valid UPI ID, e.g. name@ybl");
  const next = {
    whatsapp, instagram, email, upiId,
    deliveryCharge: int(b.deliveryCharge, 0, 5000, cur.deliveryCharge),
    freeThreshold: int(b.freeThreshold, 0, 100000, cur.freeThreshold),
    announcement: clean(b.announcement ?? cur.announcement, 160),
  };
  await s.setJSON("settings", next);
  return J({ settings: next });
}

/* ---------- router ---------- */
export default async (req) => {
  try {
    const url = new URL(req.url);
    const routedPath = url.searchParams.get("_route");
    if (routedPath !== null) url.searchParams.delete("_route");
    const path = (routedPath === null ? url.pathname.replace(/^\/api/, "") : `/${routedPath}`)
      .replace(/\/+$/, "") || "/";
    const m = req.method;
    let requestStore;
    const getRequestStore = () => {
      if (!requestStore) requestStore = store();
      return requestStore;
    };

    if (path === "/products" && m === "GET") {
      const products = (await getProducts(getRequestStore())).map(pubProduct).sort((a, b) => (b.createdAt || b.updatedAt || 0) - (a.createdAt || a.updatedAt || 0));
      return J({ products, categories: CATEGORIES });
    }
    if (path === "/settings" && m === "GET") {
      const st = await getSettings(getRequestStore());
      return J({ settings: { ...st, razorpayEnabled: rzpOn() } });
    }
    if (path === "/pincode" && m === "GET") return await lookupPincode(req, url, getRequestStore());
    if (path === "/image" && m === "GET") return await image(url, getRequestStore());
    if (path === "/order" && m === "POST") return await placeOrder(req, getRequestStore());
    if (path === "/verify" && m === "POST") return await verifyPayment(req, getRequestStore());
    if (path === "/track" && m === "GET") return await track(req, url, getRequestStore());
    if (path === "/razorpay-webhook" && m === "POST") {
      if (!env("RAZORPAY_WEBHOOK_SECRET")) return J({ error: "Webhook is not configured" }, 500);
      const raw = await req.text();
      if (raw.length > 100000) return J({ error: "Payload too large" }, 413);
      const signature = req.headers.get("x-razorpay-signature") || "";
      const expected = crypto.createHmac("sha256", env("RAZORPAY_WEBHOOK_SECRET")).update(raw).digest("hex");
      if (!safeEq(expected, signature)) return J({ error: "Invalid webhook signature" }, 400);
      let payload;
      try { payload = JSON.parse(raw); } catch { return J({ error: "Invalid JSON" }, 400); }
      if (payload.event === "payment.captured" || payload.event === "order.paid") {
        const entity = payload.payload?.payment?.entity || payload.payload?.order?.entity || {};
        const rid = entity.order_id || entity.id || "";
        if (rid) await markPaidFromRazorpay(getRequestStore(), rid, entity.id || "");
      }
      return J({ received: true });
    }
    if (path === "/admin/login" && m === "POST") return await adminLogin(req, getRequestStore());

    if (path.startsWith("/admin/")) {
      requireAdmin(req);
      if (path === "/admin/orders" && m === "GET") return await adminOrders(getRequestStore());
      if (path === "/admin/stats" && m === "GET") return await adminStats(getRequestStore());
      if (path === "/admin/order" && m === "POST") return await adminOrderUpdate(req, getRequestStore());
      if (path === "/admin/product" && m === "POST") return await adminProductSave(req, getRequestStore());
      if (path === "/admin/product" && m === "DELETE") return await adminProductDelete(url, getRequestStore());
      if (path === "/admin/settings" && m === "GET") return J({ settings: await getSettings(getRequestStore()) });
      if (path === "/admin/settings" && m === "POST") return await adminSettingsSave(req, getRequestStore());
    }
    return J({ error: "Not found" }, 404);
  } catch (e) {
    if (e instanceof HttpError) return J({ error: e.message }, e.status);
    console.error(e);
    return J({ error: "Something went wrong. Please try again." }, 500);
  }
};
