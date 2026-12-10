import crypto from "node:crypto";
import {
  TRACKING_STAGES,
  isEmailConfigured as defaultIsEmailConfigured,
  normalizeTrackingStage,
  renderOrderCancelledEmail,
  renderOrderConfirmationEmail,
  renderOrderStatusEmail,
  renderOtpEmail,
  sanitizeTrackingUrl,
  sendOrderTrackingEmail,
  sendTransactionalEmail,
  verifyOrderTrackToken,
} from "../../lib/email-service.mjs";
import {
  OTP_TTL_SECONDS,
  createOtpChallenge,
  generateOtp,
  hashCart,
  isValidEmail,
  normalizeEmail,
  verifyOtpChallenge,
} from "../../lib/otp.mjs";

export const config = { path: "/api/*" };

const DEFAULT_CATEGORIES = [
  { slug: "bags", name: "Bags" },
  { slug: "keychains", name: "Keychains" },
  { slug: "flowers", name: "Flowers" },
  { slug: "scarves", name: "Scarves" },
  { slug: "spiderman-collection", name: "Spider-Man Collection" },
];
const PAY = ["Pending", "Paid", "Failed", "Refunded"];
const STAT = [
  "Order Placed",
  "Placed",
  "Confirmed",
  "Preparing",
  "Packed",
  "Shipped",
  "Out for Delivery",
  "Delivered",
  "Cancelled",
];
const DEF_SETTINGS = {
  whatsapp: "919035656708",
  instagram: "https://instagram.com/yarnicorn",
  email: "hello@yarnicorn.in",
  upiId: "7975370066@ybl",
  upiQrUrl: "/assets/images/upi-qr.jpg",
  deliveryCharge: 60,
  freeThreshold: 999,
  announcement: "",
  categories: DEFAULT_CATEGORIES,
  paymentMethods: { razorpay: true, upiScanner: true, cod: true, upiOnDelivery: true },
  featuredProductIds: [],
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
const shaHex = (s) => crypto.createHash("sha256").update(s).digest("hex");
const safeEq = (a, b) => crypto.timingSafeEqual(sha(String(a)), sha(String(b)));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const env = (k) => process.env[k] || "";
const locks = new Map();
async function withLock(key, action) {
  const previous = locks.get(key) || Promise.resolve();
  let release;
  const current = new Promise((resolve) => { release = resolve; });
  locks.set(key, current);
  await previous;
  try { return await action(); }
  finally {
    release();
    if (locks.get(key) === current) locks.delete(key);
  }
}
const store = async () => {
  const { getStore } = await import("@netlify/blobs");
  return getStore({ name: "yarnicorn", consistency: "strong" });
};

const clientIp = (req) => (
  req.headers.get("x-nf-client-connection-ip")
  || req.headers.get("x-forwarded-for")
  || req.headers.get("x-real-ip")
  || "unknown"
).split(",")[0].trim().slice(0, 100);

async function rateLimit(s, req, scope, max, windowMs, extraKey = "") {
  const ipHash = shaHex(`${clientIp(req)}:${extraKey}`);
  const key = `rate:${scope}:${ipHash}`;
  const now = Date.now();
  let record = await s.get(key, { type: "json" });
  record = record && record.until > now ? record : { until: now + windowMs, count: 0 };
  record.count++;
  await s.setJSON(key, record);
  if (record.count > max) {
    bad(429, scope === "login" ? "Too many login attempts. Try again later." : "Too many requests. Try again later.");
  }
}

async function loginRateLimit(s, req, action) {
  const key = `rate:login:${shaHex(clientIp(req))}`;
  const now = Date.now();
  const current = await s.get(key, { type: "json" });
  const record = current && current.until > now ? current : { until: now + 15 * 60 * 1000, count: 0 };
  if (record.count >= 8) bad(429, "Too many login attempts. Try again later.");
  if (action === "failure") {
    record.count++;
    await s.setJSON(key, record);
  } else if (action === "success" && current) {
    await s.delete(key);
  }
}

async function readBody(req, limit = 20000) {
  const text = await req.text();
  if (text.length > limit) bad(413, "Request is too large");
  try { return JSON.parse(text || "{}"); } catch { return bad(400, "Invalid JSON"); }
}

/* ---------- tokens ---------- */
const sign = (payload) => crypto.createHmac("sha256", env("TOKEN_SECRET")).update(payload).digest("base64url");
function makeToken() {
  const payload = Buffer.from(JSON.stringify({ exp: Date.now() + 12 * 3600 * 1000 })).toString("base64url");
  return `${payload}.${sign(payload)}`;
}
function hasValidAdminToken(req) {
  if (!env("TOKEN_SECRET")) return false;
  const token = req.headers.get("x-token") || "";
  const [payload, sig] = token.split(".");
  if (!payload || !sig || !safeEq(sig, sign(payload))) return false;
  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString());
    return !!(data.exp && data.exp >= Date.now());
  } catch { return false; }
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

function hashPasswordWithSalt(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = crypto.scryptSync(String(password), salt, 64).toString("hex");
  return { salt, passwordHash: `${salt}:${hash}` };
}
function hashPassword(password) {
  return hashPasswordWithSalt(password).passwordHash;
}
function verifyPassword(password, stored, explicitSalt = "") {
  const str = String(stored || "");
  let salt = explicitSalt;
  let expected = str;
  if (str.includes(":")) {
    const parts = str.split(":");
    salt = parts[0];
    expected = parts[1];
  }
  if (!salt || !expected) return false;
  const actual = crypto.scryptSync(String(password), salt, 64).toString("hex");
  return safeEq(actual, expected);
}
function makeCustomerToken(user) {
  if (!env("TOKEN_SECRET")) bad(500, "Server is not configured: set TOKEN_SECRET");
  const email = normalizeEmail(user.email);
  const payload = Buffer.from(JSON.stringify({
    type: "customer",
    role: "customer",
    phone: user.phone || "",
    email,
    name: user.name || (email ? email.split("@")[0] : ""),
    pwdAt: Number(user.passwordUpdatedAt) || 0,
    exp: Date.now() + 30 * 24 * 3600 * 1000,
  })).toString("base64url");
  return `${payload}.${sign(payload)}`;
}
function extractCustomerToken(req) {
  const auth = req.headers.get("authorization") || "";
  if (/^Bearer\s+/i.test(auth)) return auth.replace(/^Bearer\s+/i, "").trim();
  return req.headers.get("x-customer-token") || "";
}
function requireCustomer(req) {
  if (!env("TOKEN_SECRET")) bad(500, "Server is not configured: set TOKEN_SECRET");
  const token = extractCustomerToken(req);
  const [payload, sig] = token.split(".");
  if (!payload || !sig || !safeEq(sig, sign(payload))) bad(401, "Please log in to continue");
  let data;
  try { data = JSON.parse(Buffer.from(payload, "base64url").toString()); } catch { bad(401, "Please log in to continue"); }
  const isCustomer = data.type === "customer" || data.role === "customer";
  if (!isCustomer || (!data.phone && !data.email) || !data.exp || data.exp < Date.now()) {
    bad(401, "Session expired. Please log in again");
  }
  return {
    name: data.name || "",
    phone: data.phone || "",
    email: normalizeEmail(data.email || ""),
    role: "customer",
    pwdAt: Number(data.pwdAt) || 0,
  };
}
async function getCustomerByEmail(s, email) {
  const norm = normalizeEmail(email);
  if (!norm) return null;
  const byAccount = await s.get(`customer_account:${shaHex(norm)}`, { type: "json" });
  if (byAccount) return byAccount;
  const emailMap = await s.get(`customer_email:${shaHex(norm)}`, { type: "json" });
  if (emailMap?.phone) {
    const byPhone = await s.get(`customer:${emailMap.phone}`, { type: "json" });
    if (byPhone) return byPhone;
  }
  return null;
}
async function saveCustomerRecord(s, user) {
  const email = normalizeEmail(user.email);
  const record = { ...user, email };
  const ops = [s.setJSON(`customer_account:${shaHex(email)}`, record)];
  if (record.phone) {
    ops.push(s.setJSON(`customer:${record.phone}`, record));
    ops.push(s.setJSON(`customer_email:${shaHex(email)}`, { phone: record.phone, savedAddress: record.savedAddress || null }));
  }
  await Promise.all(ops);
  return record;
}
async function requireCustomerSession(req, s) {
  const u = requireCustomer(req);
  const stored = u.email
    ? await getCustomerByEmail(s, u.email)
    : (u.phone ? await s.get(`customer:${u.phone}`, { type: "json" }) : null);
  if (stored?.passwordUpdatedAt && Number(u.pwdAt || 0) !== Number(stored.passwordUpdatedAt)) {
    bad(401, "Session expired because your password was changed. Please log in again.");
  }
  return u;
}

/* ---------- data ---------- */
function normalizePaymentMethods(raw, fallback = DEF_SETTINGS.paymentMethods) {
  if (!raw || typeof raw !== "object") return { ...fallback };
  return {
    razorpay: raw.razorpay !== undefined ? Boolean(raw.razorpay) : fallback.razorpay,
    upiScanner: raw.upiScanner !== undefined ? Boolean(raw.upiScanner) : fallback.upiScanner,
    cod: raw.cod !== undefined ? Boolean(raw.cod) : fallback.cod,
    upiOnDelivery: raw.upiOnDelivery !== undefined ? Boolean(raw.upiOnDelivery) : fallback.upiOnDelivery,
  };
}

async function getSettings(s) {
  const saved = (await s.get("settings", { type: "json" })) || {};
  if (saved.whatsapp === "919108186610") {
    saved.whatsapp = DEF_SETTINGS.whatsapp;
    await s.setJSON("settings", saved);
  }
  const categories = normalizeCategories(saved.categories, false);
  const paymentMethods = normalizePaymentMethods(saved.paymentMethods, DEF_SETTINGS.paymentMethods);
  const featuredProductIds = Array.isArray(saved.featuredProductIds)
    ? saved.featuredProductIds.map((x) => clean(x, 60)).filter(Boolean).slice(0, 24)
    : [];
  return { ...DEF_SETTINGS, ...saved, categories, paymentMethods, featuredProductIds };
}

function normalizeCategories(value, strict = true) {
  if (!Array.isArray(value)) {
    if (strict) bad(400, "Categories must be a list");
    return DEFAULT_CATEGORIES.map((category) => ({ ...category }));
  }
  const categories = [];
  const slugs = new Set();
  for (const raw of value) {
    const slug = clean(raw?.slug, 48).toLowerCase();
    const name = clean(raw?.name, 48);
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) || name.length < 2 || slugs.has(slug)) {
      if (strict) bad(400, "Each category needs a unique slug and a name");
      return DEFAULT_CATEGORIES.map((category) => ({ ...category }));
    }
    slugs.add(slug);
    categories.push({ slug, name });
  }
  if (categories.length > 30) {
    if (strict) bad(400, "A maximum of 30 categories is allowed");
    return DEFAULT_CATEGORIES.map((category) => ({ ...category }));
  }
  return categories;
}

async function readProductsVersioned(s) {
  if (typeof s.getWithMetadata === "function") {
    const result = await s.getWithMetadata("products", { type: "json" });
    const value = result.data;
    return {
      products: Array.isArray(value) ? value : Array.isArray(value?.products) ? value.products : null,
      etag: result.etag,
    };
  }
  const value = await s.get("products", { type: "json" });
  const serialized = value === null ? "" : JSON.stringify(value);
  return {
    products: Array.isArray(value) ? value : Array.isArray(value?.products) ? value.products : null,
    etag: shaHex(serialized),
  };
}

async function writeProducts(s, products, etag) {
  const value = { revision: crypto.randomBytes(12).toString("hex"), products };
  if (typeof s.compareAndSetJSON === "function") {
    return s.compareAndSetJSON("products", etag, value);
  }
  await s.setJSON("products", value);
  return true;
}

async function mutateProducts(s, update, message = "Products changed during this update. Please try again.") {
  return withLock("products", async () => {
    const conditionalWrites = typeof s.compareAndSetJSON === "function";
    for (let attempt = 0; attempt < 8; attempt++) {
      const snapshot = await readProductsVersioned(s);
      const products = snapshot.products || seedProducts();
      const result = await update(products);
      if (!conditionalWrites) {
        const latest = await readProductsVersioned(s);
        if (latest.etag !== snapshot.etag) {
          await sleep(10 * (attempt + 1) + crypto.randomInt(0, 20));
          continue;
        }
      }
      if (!await writeProducts(s, products, snapshot.etag)) {
        await sleep(10 * (attempt + 1) + crypto.randomInt(0, 20));
        continue;
      }
      if (conditionalWrites) return result;
      const saved = await readProductsVersioned(s);
      if (saved.products && JSON.stringify(saved.products) === JSON.stringify(products)) return result;
      await sleep(10 * (attempt + 1) + crypto.randomInt(0, 20));
    }
    bad(409, message);
  });
}

function seedProducts() {
  const now = Date.now();
  return [
    {
      id: "p_sunflower", name: "Sunflower Bloom", price: 199, discountPrice: null, stock: 15,
      category: "flowers", colors: ["Yellow", "Cream", "Blush Pink"], tag: "Bestseller",
      tags: ["bestseller", "flower", "desk", "gift"], emoji: "🌻",
      description: "A cheerful hand-crocheted sunflower that never wilts. Perfect for desks and shelves.",
      careInstructions: "Spot clean gently with a damp cloth and dry flat in shade.",
      estimatedDelivery: "Made in 3–5 days · Ships across India in 4–7 days",
      images: [], imageVer: 0, featured: true, active: true, createdAt: now, updatedAt: now,
    },
    {
      id: "p_keychain", name: "Little Loop Keychain", price: 149, discountPrice: null, stock: 12,
      category: "keychains", colors: ["Blush Pink", "Copper", "Cream"], tag: "Gift favourite",
      tags: ["gift", "keychain", "charm", "trending"], emoji: "🧶",
      description: "A compact hand-crocheted charm to add a little colour to your keys or bag.",
      careInstructions: "Hand wash in cold water with mild soap and air dry.",
      estimatedDelivery: "Ready to ship in 2–4 days · Delivery in 4–7 days",
      images: [], imageVer: 0, featured: false, active: true, createdAt: now - 86400000, updatedAt: now,
    },
    {
      id: "p_crochet_bag", name: "Everyday Crochet Pouch", price: 699, discountPrice: null, stock: 5,
      category: "bags", colors: ["Rose", "Cream", "Copper"], tag: "New",
      tags: ["new", "bag", "pouch", "trending"], emoji: "👜",
      description: "A soft, hand-crocheted pouch for the small things you like to keep close.",
      careInstructions: "Hand wash cold, reshape while damp, and dry flat.",
      estimatedDelivery: "Made in 4–7 days · Delivery in 4–8 days",
      images: [], imageVer: 0, featured: true, active: true, createdAt: now - 172800000, updatedAt: now,
    },
  ];
}

async function getProducts(s) {
  const snapshot = await readProductsVersioned(s);
  let list = snapshot.products;
  if (!Array.isArray(list) || !list.length) {
    list = seedProducts();
    await writeProducts(s, list, snapshot.etag);
  }
  return list;
}

function imageEntries(p) {
  if (Array.isArray(p.images) && p.images.length && p.images.every((image) => image && Number.isInteger(image.n) && Number.isFinite(image.v))) {
    return p.images.slice(0, 6);
  }
  const count = Math.min(6, p.imageCount || (p.imageVer ? 1 : 0));
  return Array.from({ length: count }, (_, n) => ({ n, v: p.imageVer || 0 }));
}

function normalizeOptions(value, colors = []) {
  const groups = [];
  const names = new Set();
  if (value !== undefined && value !== null && !Array.isArray(value)) bad(400, "Product options must be a list");
  if (Array.isArray(value)) {
    if (value.length > 3) bad(400, "A product can have at most 3 option groups");
    for (const raw of value) {
      const name = clean(raw?.name, 32);
      const key = name.toLowerCase();
      if (!name || names.has(key) || !Array.isArray(raw.values) || raw.values.length > 12) {
        bad(400, "Each option group needs a unique name and up to 12 values");
      }
      const values = [];
      const seen = new Set();
      for (const rawValue of raw.values) {
        const valueName = clean(typeof rawValue === "string" ? rawValue : rawValue?.name, 32);
        const extraPrice = int(typeof rawValue === "string" ? 0 : rawValue?.extraPrice, 0, 100000, -1);
        if (!valueName || extraPrice < 0 || seen.has(valueName.toLowerCase())) bad(400, "Option values or extra prices are invalid");
        seen.add(valueName.toLowerCase());
        values.push({ name: valueName, extraPrice });
      }
      if (!values.length) bad(400, "Each option group needs at least one value");
      names.add(key);
      groups.push({ name, values });
    }
  }
  const colourGroup = groups.find((group) => group.name.toLowerCase() === "colour" || group.name.toLowerCase() === "color");
  if (!colourGroup && colors.length) {
    if (groups.length >= 3) bad(400, "A product can have at most 3 option groups including Colour");
    groups.unshift({ name: "Colour", values: colors.map((name) => ({ name, extraPrice: 0 })) });
  }
  return groups;
}

const productOptions = (product) => normalizeOptions(product.options, Array.isArray(product.colors) ? product.colors : []);
const imageUrl = (p, image) => `/api/image?id=${encodeURIComponent(p.id)}&n=${image.n}&v=${image.v}`;
const effectiveBasePrice = (p) => (Number(p.discountPrice) > 0 && Number(p.discountPrice) < Number(p.price) ? Number(p.discountPrice) : Number(p.price));

const pubProduct = (p) => {
  const images = imageEntries(p).map((image) => imageUrl(p, image));
  const discountPrice = Number(p.discountPrice) > 0 && Number(p.discountPrice) < Number(p.price) ? Number(p.discountPrice) : null;
  return {
    id: p.id, name: p.name, price: p.price, discountPrice,
    stock: p.stock, category: p.category,
    colors: p.colors, tag: p.tag, tags: Array.isArray(p.tags) ? p.tags : [],
    emoji: p.emoji, description: p.description,
    materials: p.materials || "", dimensions: p.dimensions || "",
    careInstructions: p.careInstructions || "",
    estimatedDelivery: p.estimatedDelivery || "",
    featured: !!p.featured, active: p.active !== false,
    createdAt: p.createdAt || p.updatedAt || 0, updatedAt: p.updatedAt || 0,
    allowNote: !!p.allowNote, options: productOptions(p),
    image: images[0] || "", images,
  };
};

const pubOrder = (o) => ({
  id: o.orderNo,
  orderNo: o.orderNo, createdAt: o.createdAt, updatedAt: o.updatedAt || o.createdAt, customer: o.customer, items: o.items,
  subtotal: o.subtotal, discount: o.discount || 0, giftWrap: !!o.giftWrap, giftWrapCharge: o.giftWrapCharge || 0, giftNote: o.giftNote || "", delivery: o.delivery, total: o.total,
  paymentStatus: o.paymentStatus, status: o.orderStatus, orderStatus: o.orderStatus, paymentMethod: o.paymentMethod || "upi_scanner",
  deliveryCode: o.deliveryCode || "", trackingId: o.trackingId || o.shipment?.trackingNumber || "", utr: o.utr || "",
  shipment: o.shipment || null,
  statusHistory: Array.isArray(o.statusHistory) ? o.statusHistory : [{ status: normalizeTrackingStage(o.orderStatus), updatedAt: o.createdAt, note: "Order placed" }],
  lastTrackingEmailSentAt: o.lastTrackingEmailSentAt || "",
  lastTrackingEmailStatus: o.lastTrackingEmailStatus || "",
  estimatedDelivery: o.estimatedDelivery || "Made in 3–7 days · Delivery in 4–8 days after dispatch",
  needsAttention: !!o.needsAttention, stockReduced: !!o.stockReduced, stockRestored: !!o.stockRestored,
  history: Array.isArray(o.history) ? o.history.slice(-20) : [],
});

const pubTrackedOrder = (o) => ({
  id: o.orderNo,
  orderNo: o.orderNo, createdAt: o.createdAt, updatedAt: o.updatedAt || o.createdAt,
  paymentStatus: o.paymentStatus, status: o.orderStatus, orderStatus: o.orderStatus, paymentMethod: o.paymentMethod || "upi_scanner",
  deliveryCode: o.deliveryCode || "", trackingId: o.trackingId || o.shipment?.trackingNumber || "", utr: o.utr || "",
  shipment: o.shipment || null,
  statusHistory: Array.isArray(o.statusHistory) ? o.statusHistory : [{ status: normalizeTrackingStage(o.orderStatus), updatedAt: o.createdAt, note: "Order placed" }],
  giftWrap: !!o.giftWrap, giftWrapCharge: o.giftWrapCharge || 0, giftNote: o.giftNote || "",
  estimatedDelivery: o.estimatedDelivery || "Made in 3–7 days · Delivery in 4–8 days after dispatch",
  items: o.items.map(({ name, color, qty, options, note, price }) => ({
    name, color, qty, price, ...(options ? { options } : {}), ...(note ? { note } : {}),
  })),
  subtotal: o.subtotal, delivery: o.delivery, total: o.total,
  history: Array.isArray(o.history) ? o.history.slice(-15).map(({ at, what }) => ({ at, what })) : [],
});

const getOrder = (s, no) => s.get(`order:${no}`, { type: "json" });
const saveOrder = (s, o) => s.setJSON(`order:${o.orderNo}`, o);

async function mutateStock(s, order, direction, strictStock = false) {
  return mutateProducts(s, (products) => {
    let needsAttention = false;
    if (direction === "reduce" && strictStock) {
      for (const it of order.items) {
        const p = products.find((x) => x.id === it.id);
        if (!p || p.active === false) bad(400, `${it.name} is no longer available`);
        if (p.stock < it.qty) bad(409, p.stock > 0 ? `Only ${p.stock} left of ${p.name}` : `${p.name} is out of stock`);
      }
    }
    for (const it of order.items) {
      const p = products.find((x) => x.id === it.id);
      if (!p) continue;
      if (direction === "reduce") {
        if (p.stock < it.qty) needsAttention = true;
        p.stock = Math.max(0, p.stock - it.qty);
      } else {
        p.stock = Math.min(9999, p.stock + it.qty);
      }
      p.updatedAt = Date.now();
    }
    return needsAttention;
  }, "Stock changed during checkout. Please try again.");
}

async function reduceStock(s, order, strictStock = false) {
  if (order.stockReduced) {
    if (order.stockRestored) order.needsAttention = true;
    return !!order.needsAttention;
  }
  const needsAttention = await mutateStock(s, order, "reduce", strictStock);
  order.stockReduced = true;
  order.stockRestored = false;
  order.needsAttention = needsAttention || false;
  return needsAttention;
}

async function restoreStock(s, order) {
  if (!order.stockReduced || order.stockRestored) return false;
  await mutateStock(s, order, "restore", false);
  order.stockRestored = true;
  order.needsAttention = false;
  return true;
}

/* ---------- Razorpay ---------- */
const rzpOn = () => !!(env("RAZORPAY_KEY_ID") && env("RAZORPAY_KEY_SECRET"));
async function createRzpOrder(order) {
  const auth = Buffer.from(`${env("RAZORPAY_KEY_ID")}:${env("RAZORPAY_KEY_SECRET")}`).toString("base64");
  let r;
  let d = {};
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

async function trySendOrderTracking(order, sendEmail, emailConfigured, { force = false } = {}) {
  if (!sendEmail) return false;
  if (!force && !emailConfigured && process.env.NODE_ENV === "production" && process.env.VERCEL_ENV === "production") return false;
  try {
    await sendOrderTrackingEmail({ order, siteUrl: env("APP_URL"), sendEmail });
    order.confirmationEmailSent = true;
    order.lastTrackingEmailSentAt = new Date().toISOString();
    order.lastTrackingEmailStatus = normalizeTrackingStage(order.orderStatus);
    return true;
  } catch {
    return false;
  }
}

async function trySendOrderCancelled(order, sendEmail, emailConfigured) {
  if (!emailConfigured || order.cancellationEmailSent || !order.customer?.email) return false;
  try {
    const emailPayload = renderOrderCancelledEmail({ order, appUrl: env("APP_URL") });
    await sendEmail({ to: order.customer.email, ...emailPayload });
    order.cancellationEmailSent = true;
    return true;
  } catch {
    return false;
  }
}

async function trySendOrderConfirmation(order, sendEmail, emailConfigured) {
  if (order.confirmationEmailSent) return false;
  return trySendOrderTracking(order, sendEmail, emailConfigured);
}

/* ---------- customer auth handlers ---------- */
function validatePasswordRules(password) {
  const p = String(password || "");
  if (p.length < 8 || p.length > 100) bad(400, "Password must be 8–100 characters long");
  if (!/[A-Za-z]/.test(p) || !/\d/.test(p)) {
    bad(400, "Password must include at least 1 letter and 1 number");
  }
  return p;
}

function normalizePhone10(raw) {
  let phone = String(raw || "").replace(/\D/g, "");
  if (phone.length === 12 && phone.startsWith("91")) phone = phone.slice(2);
  return phone;
}

async function customerRegisterRequestOtp(req, s, { sendEmail }) {
  if (!env("TOKEN_SECRET")) bad(500, "Server is not configured: set TOKEN_SECRET");
  const b = await readBody(req, 4000);
  const name = clean(b.name, 80);
  const email = normalizeEmail(b.email);
  const phone = normalizePhone10(b.phone);
  validatePasswordRules(b.password);
  if (name.length < 2) bad(400, "Please enter your name");
  if (!isValidEmail(email)) bad(400, "Enter a valid email address");
  if (!/^[6-9]\d{9}$/.test(phone)) bad(400, "Enter a valid 10-digit phone number");

  const existingByEmail = await getCustomerByEmail(s, email);
  if (existingByEmail) bad(409, "An account with this email already exists. Please log in.");
  const existingByPhone = await s.get(`customer:${phone}`, { type: "json" });
  if (existingByPhone) bad(409, "An account with this phone number already exists. Please log in.");

  await rateLimit(s, req, "otp_register", 3, 10 * 60 * 1000, email);
  const otp = generateOtp();
  const challengeToken = createOtpChallenge({
    email,
    purpose: "register",
    otp,
    ttlSeconds: OTP_TTL_SECONDS,
  });
  await sendEmail({
    to: email,
    ...renderOtpEmail({ otp, purpose: "register", expiresMinutes: Math.round(OTP_TTL_SECONDS / 60) }),
  });
  return J({ ok: true, challengeToken, expiresIn: OTP_TTL_SECONDS });
}

async function customerRegisterVerify(req, s) {
  if (!env("TOKEN_SECRET")) bad(500, "Server is not configured: set TOKEN_SECRET");
  const b = await readBody(req, 4000);
  const name = clean(b.name, 80);
  const email = normalizeEmail(b.email);
  const phone = normalizePhone10(b.phone);
  const password = validatePasswordRules(b.password);
  if (name.length < 2) bad(400, "Please enter your name");
  if (!isValidEmail(email)) bad(400, "Enter a valid email address");
  if (!/^[6-9]\d{9}$/.test(phone)) bad(400, "Enter a valid 10-digit phone number");

  const existingByEmail = await getCustomerByEmail(s, email);
  if (existingByEmail) bad(409, "An account with this email already exists. Please log in.");

  const check = verifyOtpChallenge({
    token: b.challengeToken,
    email,
    purpose: "register",
    otp: b.otp,
  });
  if (!check.ok) bad(check.status, check.error);

  const now = Date.now();
  const { salt, passwordHash } = hashPasswordWithSalt(password);
  const user = {
    name,
    phone,
    email,
    salt,
    passwordHash,
    emailVerified: true,
    passwordUpdatedAt: now,
    createdAt: new Date(now).toISOString(),
    updatedAt: new Date(now).toISOString(),
  };
  await saveCustomerRecord(s, user);
  const customer = { name: user.name, email: user.email, phone: user.phone };
  const pubUser = { ...customer, savedAddress: null, passwordUpdatedAt: user.passwordUpdatedAt };
  const customerToken = makeCustomerToken(pubUser);
  return J({ ok: true, token: customerToken, customerToken, customer, user: { ...customer, savedAddress: null } }, 201);
}

async function customerForgotPasswordRequestOtp(req, s, { sendEmail }) {
  if (!env("TOKEN_SECRET")) bad(500, "Server is not configured: set TOKEN_SECRET");
  const b = await readBody(req, 2000);
  const email = normalizeEmail(b.email);
  if (!isValidEmail(email)) bad(400, "Enter a valid email address");
  await rateLimit(s, req, "otp_reset", 3, 10 * 60 * 1000, email);

  const user = await getCustomerByEmail(s, email);
  if (!user) {
    return J({ error: "No registered account found with this email. Please register first.", code: "USER_NOT_REGISTERED" }, 404);
  }
  const otp = generateOtp();
  const challengeToken = createOtpChallenge({
    email,
    purpose: "reset_password",
    otp,
    ttlSeconds: OTP_TTL_SECONDS,
  });
  await sendEmail({
    to: email,
    ...renderOtpEmail({ otp, purpose: "reset_password", expiresMinutes: Math.round(OTP_TTL_SECONDS / 60) }),
  });
  return J({ ok: true, challengeToken, expiresIn: OTP_TTL_SECONDS });
}

async function customerForgotPasswordReset(req, s) {
  if (!env("TOKEN_SECRET")) bad(500, "Server is not configured: set TOKEN_SECRET");
  const b = await readBody(req, 4000);
  const email = normalizeEmail(b.email);
  if (!isValidEmail(email)) bad(400, "Enter a valid email address");
  const newPassword = validatePasswordRules(b.newPassword ?? b.password);

  const check = verifyOtpChallenge({
    token: b.challengeToken,
    email,
    purpose: "reset_password",
    otp: b.otp,
  });
  if (!check.ok) bad(check.status, check.error);

  const user = await getCustomerByEmail(s, email);
  if (!user) {
    return J({ error: "No registered account found with this email. Please register first.", code: "USER_NOT_REGISTERED" }, 404);
  }
  const { salt, passwordHash } = hashPasswordWithSalt(newPassword);
  const nextPwdAt = Math.max(Date.now(), (Number(user.passwordUpdatedAt) || 0) + 1);
  user.salt = salt;
  user.passwordHash = passwordHash;
  user.passwordUpdatedAt = nextPwdAt;
  user.updatedAt = new Date().toISOString();
  await saveCustomerRecord(s, user);

  const customer = { name: user.name, email: user.email, phone: user.phone || "" };
  const customerToken = makeCustomerToken({ ...customer, passwordUpdatedAt: nextPwdAt });
  return J({ ok: true, token: customerToken, customerToken, customer, user: { ...customer, savedAddress: user.savedAddress || null } });
}

async function customerRegister(req, s) {
  await rateLimit(s, req, "cust_reg", 15, 15 * 60 * 1000);
  if (!env("TOKEN_SECRET")) bad(500, "Server is not configured: set TOKEN_SECRET");
  const b = await readBody(req, 4000);
  const name = clean(b.name, 80);
  const phone = normalizePhone10(b.phone);
  const email = normalizeEmail(b.email);
  const password = validatePasswordRules(b.password);
  if (name.length < 2) bad(400, "Please enter your name");
  if (!/^[6-9]\d{9}$/.test(phone)) bad(400, "Enter a valid 10-digit phone number");
  if (!isValidEmail(email)) bad(400, "Enter a valid email address");

  const [existingByPhone, existingByEmail] = await Promise.all([
    s.get(`customer:${phone}`, { type: "json" }),
    getCustomerByEmail(s, email),
  ]);
  if (existingByPhone) bad(409, "An account with this phone number already exists. Please log in.");
  if (existingByEmail) bad(409, "An account with this email already exists. Please log in.");

  const now = Date.now();
  const { salt, passwordHash } = hashPasswordWithSalt(password);
  const user = {
    name,
    phone,
    email,
    salt,
    passwordHash,
    emailVerified: true,
    passwordUpdatedAt: now,
    createdAt: new Date(now).toISOString(),
  };
  await saveCustomerRecord(s, user);
  const pubUser = { name: user.name, phone: user.phone, email: user.email };
  const token = makeCustomerToken({ ...pubUser, passwordUpdatedAt: now });
  return J({ ok: true, token, customerToken: token, customer: pubUser, user: pubUser }, 201);
}

async function customerResetPassword(req, s) {
  await rateLimit(s, req, "cust_reset", 10, 15 * 60 * 1000);
  if (!env("TOKEN_SECRET")) bad(500, "Server is not configured: set TOKEN_SECRET");
  const b = await readBody(req, 4000);
  const phone = normalizePhone10(b.phone);
  const email = normalizeEmail(b.email);
  const password = validatePasswordRules(b.password);
  if (!/^[6-9]\d{9}$/.test(phone)) bad(400, "Enter your registered 10-digit phone number");
  if (!isValidEmail(email)) bad(400, "Enter your registered email address");

  const user = await s.get(`customer:${phone}`, { type: "json" });
  if (!user || normalizeEmail(user.email) !== email) {
    await sleep(400);
    bad(400, "Phone number and email do not match any registered account");
  }
  const { salt, passwordHash } = hashPasswordWithSalt(password);
  const nextPwdAt = Math.max(Date.now(), (Number(user.passwordUpdatedAt) || 0) + 1);
  user.salt = salt;
  user.passwordHash = passwordHash;
  user.passwordUpdatedAt = nextPwdAt;
  user.updatedAt = new Date().toISOString();
  await saveCustomerRecord(s, user);
  const pubUser = { name: user.name, phone: user.phone, email: user.email };
  const token = makeCustomerToken({ ...pubUser, passwordUpdatedAt: nextPwdAt });
  return J({ ok: true, token, customerToken: token, customer: pubUser, user: pubUser });
}

async function customerRequestOtp(req, s, { sendEmail }) {
  const b = await readBody(req, 2000);
  const email = normalizeEmail(b.email);
  if (!isValidEmail(email)) bad(400, "Enter a valid email address");
  await rateLimit(s, req, "otp_login", 3, 10 * 60 * 1000, email);
  const otp = generateOtp();
  const challengeToken = createOtpChallenge({
    email,
    purpose: "login",
    otp,
    ttlSeconds: OTP_TTL_SECONDS,
  });
  await sendEmail({
    to: email,
    ...renderOtpEmail({ otp, purpose: "login", expiresMinutes: Math.round(OTP_TTL_SECONDS / 60) }),
  });
  return J({ ok: true, challengeToken, expiresIn: OTP_TTL_SECONDS });
}

async function customerVerifyOtp(req, s) {
  const b = await readBody(req, 4000);
  const email = normalizeEmail(b.email);
  if (!isValidEmail(email)) bad(400, "Enter a valid email address");
  const check = verifyOtpChallenge({
    token: b.challengeToken,
    email,
    purpose: "login",
    otp: b.otp,
  });
  if (!check.ok) bad(check.status, check.error);

  const emailMap = await s.get(`customer_email:${shaHex(email)}`, { type: "json" });
  const stored = emailMap?.phone ? await s.get(`customer:${emailMap.phone}`, { type: "json" }) : null;
  const pubUser = {
    name: stored?.name || email.split("@")[0],
    phone: stored?.phone || "",
    email,
    role: "customer",
    savedAddress: stored?.savedAddress || emailMap?.savedAddress || null,
  };
  const customerToken = makeCustomerToken(pubUser);
  return J({ ok: true, token: customerToken, customerToken, user: pubUser });
}

async function customerDeleteAccount(req, s) {
  const user = await requireCustomerSession(req, s);
  const ops = [];
  if (user.phone) ops.push(s.delete(`customer:${user.phone}`));
  if (user.email) {
    const h = shaHex(normalizeEmail(user.email));
    ops.push(s.delete(`customer_email:${h}`));
    ops.push(s.delete(`customer_account:${h}`));
  }
  await Promise.all(ops);
  return J({ deleted: true });
}

async function customerLogin(req, s) {
  await rateLimit(s, req, "cust_login", 20, 15 * 60 * 1000);
  if (!env("TOKEN_SECRET")) bad(500, "Server is not configured: set TOKEN_SECRET");
  const b = await readBody(req, 4000);
  const identifier = clean(b.email || b.identifier || b.phone, 120);
  const password = String(b.password || "");
  if (!identifier || !password) bad(400, "Enter your email and password");

  let user = null;
  if (identifier.includes("@")) {
    user = await getCustomerByEmail(s, identifier);
  } else {
    const phone = normalizePhone10(identifier);
    user = phone ? await s.get(`customer:${phone}`, { type: "json" }) : null;
  }
  if (!user) {
    await sleep(250);
    return J({ error: "Account not found. Please register first.", code: "USER_NOT_REGISTERED" }, 404);
  }
  if (!verifyPassword(password, user.passwordHash, user.salt || "")) {
    await sleep(400);
    bad(401, "Incorrect password.");
  }
  const customer = { name: user.name, email: user.email, phone: user.phone || "" };
  const pubUser = { ...customer, savedAddress: user.savedAddress || null };
  const customerToken = makeCustomerToken({ ...customer, passwordUpdatedAt: Number(user.passwordUpdatedAt) || 0 });
  return J({ ok: true, token: customerToken, customerToken, customer, user: pubUser });
}

async function customerOrders(req, s) {
  const user = await requireCustomerSession(req, s);
  const { blobs } = await s.list({ prefix: "order:" });
  const all = (await Promise.all(blobs.map((x) => s.get(x.key, { type: "json" })))).filter(Boolean);
  const mine = all
    .filter((o) => (
      (user.phone && (o.customerPhone === user.phone || o.customer?.phone === user.phone))
      || (user.email && normalizeEmail(o.customerEmail || o.customer?.email) === user.email)
    ))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .map(pubTrackedOrder);
  return J({ orders: mine });
}

async function submitOrderUtr(req, s) {
  const user = await requireCustomerSession(req, s);
  const b = await readBody(req, 2000);
  const orderNo = clean(b.orderNo, 40).toUpperCase();
  const utr = clean(b.utr, 40).replace(/\s+/g, "");
  if (!orderNo) bad(400, "Order number is required");
  if (!/^[A-Za-z0-9]{6,32}$/.test(utr)) bad(400, "Enter a valid UPI Transaction / UTR ID");

  const updated = await withLock(`order:${orderNo}`, async () => {
    const order = await getOrder(s, orderNo);
    const ownsByPhone = user.phone && (order?.customerPhone === user.phone || order?.customer?.phone === user.phone);
    const ownsByEmail = user.email && normalizeEmail(order?.customerEmail || order?.customer?.email) === user.email;
    if (!order || (!ownsByPhone && !ownsByEmail)) {
      bad(404, "Order not found");
    }
    order.utr = utr;
    order.updatedAt = new Date().toISOString();
    order.history = Array.isArray(order.history) ? order.history : [];
    order.history.push({ at: order.updatedAt, who: "customer", what: `UPI UTR submitted: ${utr}` });
    await saveOrder(s, order);
    return order;
  });
  return J({ order: pubOrder(updated) });
}

/* ---------- public handlers ---------- */
async function searchProducts(url, s) {
  const q = clean(url.searchParams.get("q"), 100).toLowerCase();
  const category = clean(url.searchParams.get("category"), 48).toLowerCase();
  const sort = clean(url.searchParams.get("sort"), 24);
  const limit = int(url.searchParams.get("limit"), 1, 100, 48);

  const allActive = (await getProducts(s)).filter((p) => p.active !== false).map(pubProduct);
  let matched = allActive.filter((p) => {
    if (category && category !== "all" && p.category !== category) return false;
    if (!q) return true;
    const hay = [
      p.name,
      p.category,
      p.description,
      p.tag,
      ...(Array.isArray(p.tags) ? p.tags : []),
      p.materials,
    ].join(" ").toLowerCase();
    return q.split(/\s+/).every((term) => hay.includes(term));
  });

  if (sort === "price-low") matched.sort((a, b) => effectiveBasePrice(a) - effectiveBasePrice(b));
  else if (sort === "price-high") matched.sort((a, b) => effectiveBasePrice(b) - effectiveBasePrice(a));
  else if (sort === "name") matched.sort((a, b) => a.name.localeCompare(b.name));
  else matched.sort((a, b) => (b.createdAt || b.updatedAt || 0) - (a.createdAt || a.updatedAt || 0));

  const suggestions = q
    ? matched.slice(0, 5).map((p) => ({ id: p.id, name: p.name, category: p.category, price: effectiveBasePrice(p), image: p.image, emoji: p.emoji }))
    : [];

  return J({ products: matched.slice(0, limit), count: matched.length, query: q, suggestions });
}

function resolvePaymentMethod(b, settings) {
  const defaultMethod = rzpOn() && settings.paymentMethods.razorpay
    ? "razorpay"
    : settings.paymentMethods.upiScanner !== false
      ? "upi_scanner"
      : "cod";
  const requestedMethod = clean(b.paymentMethod, 32).toLowerCase() || defaultMethod;
  if (!["razorpay", "upi_scanner", "cod", "upi_on_delivery"].includes(requestedMethod)) {
    bad(400, "Invalid payment method selected");
  }
  if (requestedMethod === "razorpay" && (!settings.paymentMethods.razorpay || !rzpOn())) {
    bad(400, "Online payment is currently unavailable. Please choose UPI QR Scanner or another method.");
  }
  if (requestedMethod === "upi_scanner" && settings.paymentMethods.upiScanner === false) {
    bad(400, "UPI QR Scanner is currently unavailable.");
  }
  if (requestedMethod === "cod" && !settings.paymentMethods.cod) {
    bad(400, "Cash on Delivery is currently unavailable.");
  }
  if (requestedMethod === "upi_on_delivery" && !settings.paymentMethods.upiOnDelivery) {
    bad(400, "UPI on Delivery is currently unavailable.");
  }
  return requestedMethod;
}

async function priceCart(s, b, settings) {
  if (!Array.isArray(b.items) || !b.items.length || b.items.length > 30) bad(400, "Your cart is empty");
  const products = await getProducts(s);
  const lines = new Map();
  const perProduct = new Map();
  let discountTotal = 0;

  for (const raw of b.items) {
    const p = products.find((x) => x.id === raw?.id && x.active !== false);
    if (!p) bad(400, "A product in your cart is no longer available");
    const qty = int(raw.qty, 1, 99, 0);
    if (!qty) bad(400, "Invalid quantity");
    const options = {};
    let extraPrice = 0;
    for (const group of productOptions(p)) {
      const requested = raw.options?.[group.name] ?? (group.name.toLowerCase() === "colour" ? raw.color : undefined);
      const selected = group.values.find((value) => value.name === requested) || group.values[0];
      options[group.name] = selected.name;
      extraPrice += selected.extraPrice;
    }
    const color = options.Colour || options.Color || (Array.isArray(p.colors) && p.colors.includes(raw.color) ? raw.color : p.colors?.[0] || "");
    const note = p.allowNote ? clean(raw.note, 80) : "";
    const totalQty = (perProduct.get(p.id) || 0) + qty;
    if (totalQty > p.stock) bad(409, p.stock > 0 ? `Only ${p.stock} left of ${p.name}` : `${p.name} is out of stock`);
    perProduct.set(p.id, totalQty);
    const baseSelling = effectiveBasePrice(p);
    if (baseSelling < p.price) discountTotal += (p.price - baseSelling) * qty;
    const unitPrice = baseSelling + extraPrice;
    const key = `${p.id}|${JSON.stringify(options)}|${note}`;
    const cover = imageEntries(p)[0];
    const line = lines.get(key) || {
      id: p.id, name: p.name, color, options, note, qty: 0,
      price: unitPrice, emoji: p.emoji, image: cover ? imageUrl(p, cover) : "",
    };
    line.qty += qty;
    lines.set(key, line);
  }

  const items = [...lines.values()];
  const subtotal = items.reduce((t, i) => t + i.price * i.qty, 0);
  const giftWrap = !!b.giftWrap;
  const giftWrapCharge = giftWrap ? 49 : 0;
  const giftNote = giftWrap ? clean(b.giftNote, 200) : "";
  const delivery = settings.freeThreshold > 0 && subtotal >= settings.freeThreshold ? 0 : settings.deliveryCharge;
  return {
    items,
    subtotal,
    discountTotal,
    giftWrap,
    giftWrapCharge,
    giftNote,
    delivery,
    total: subtotal + giftWrapCharge + delivery,
  };
}

async function requestOrderOtp(req, s, { sendEmail }) {
  const authUser = await requireCustomerSession(req, s);
  const email = normalizeEmail(authUser.email);
  if (!isValidEmail(email)) bad(401, "Verified customer email is required");
  await rateLimit(s, req, "otp_order", 5, 10 * 60 * 1000, email);

  const b = await readBody(req);
  const settings = await getSettings(s);
  const requestedMethod = resolvePaymentMethod(b, settings);
  const priced = await priceCart(s, b, settings);
  const cartHash = hashCart(b.items, { paymentMethod: requestedMethod, giftWrap: priced.giftWrap });
  const otp = generateOtp();
  const orderChallengeToken = createOtpChallenge({
    email,
    purpose: "order",
    otp,
    ttlSeconds: OTP_TTL_SECONDS,
    cartHash,
  });

  await sendEmail({
    to: email,
    ...renderOtpEmail({
      otp,
      purpose: "order",
      total: priced.total,
      expiresMinutes: Math.round(OTP_TTL_SECONDS / 60),
    }),
  });

  return J({
    ok: true,
    orderChallengeToken,
    expiresIn: OTP_TTL_SECONDS,
    total: priced.total,
  });
}

async function placeOrder(req, s, { sendEmail, emailConfigured }) {
  const authUser = await requireCustomerSession(req, s);
  const verifiedEmail = normalizeEmail(authUser.email);
  if (!isValidEmail(verifiedEmail)) bad(401, "Verified customer email is required");
  const b = await readBody(req);
  const c = b.customer || {};
  let phone = String(c.phone || authUser.phone || "").replace(/\D/g, "");
  if (phone.length === 12 && phone.startsWith("91")) phone = phone.slice(2);
  const customer = {
    name: clean(c.name || authUser.name, 80), phone,
    email: verifiedEmail,
    address: clean(c.address, 300),
    pin: String(c.pin || "").replace(/\D/g, ""),
    locality: clean(c.locality, 100), district: clean(c.district, 100), state: clean(c.state, 100),
    notes: clean(c.notes, 300),
  };
  if (customer.name.length < 2) bad(400, "Please enter your name");
  if (!/^[6-9]\d{9}$/.test(customer.phone)) bad(400, "Enter a valid 10-digit phone number");
  if (!isValidEmail(customer.email)) bad(400, "Enter a valid email address");
  if (customer.address.length < 10) bad(400, "Please enter your full address");
  if (!/^[1-9]\d{5}$/.test(customer.pin)) bad(400, "Enter a valid 6-digit PIN code");

  const idempotencyKey = clean(b.idempotencyKey, 120);
  if (idempotencyKey.length >= 8) {
    const idemRecord = await s.get(`idem:${shaHex(idempotencyKey)}`, { type: "json" });
    if (idemRecord?.orderNo) {
      const existingOrder = await getOrder(s, idemRecord.orderNo);
      if (existingOrder) {
        return J({
          order: pubOrder(existingOrder),
          razorpay: existingOrder.razorpayOrderId && existingOrder.paymentStatus !== "Paid"
            ? { keyId: env("RAZORPAY_KEY_ID"), orderId: existingOrder.razorpayOrderId, amount: existingOrder.total * 100 }
            : null,
          deduplicated: true,
        }, 200);
      }
    }
  }

  const settings = await getSettings(s);
  const requestedMethod = resolvePaymentMethod(b, settings);
  const cartHash = hashCart(b.items, { paymentMethod: requestedMethod, giftWrap: !!b.giftWrap });
  const otpCheck = verifyOtpChallenge({
    token: b.orderChallengeToken,
    email: verifiedEmail,
    purpose: "order",
    otp: b.otp,
    cartHash,
  });
  if (!otpCheck.ok) bad(otpCheck.status, otpCheck.error);

  const priced = await priceCart(s, b, settings);
  const { items, subtotal, discountTotal, giftWrap, giftWrapCharge, giftNote, delivery, total } = priced;
  const d = new Date();
  const orderNo = `YC-${String(d.getFullYear()).slice(2)}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
  const deliveryCode = String(crypto.randomInt(100000, 1000000));
  const isPayOnDelivery = requestedMethod === "cod" || requestedMethod === "upi_on_delivery";
  const order = {
    orderNo,
    createdAt: d.toISOString(),
    updatedAt: d.toISOString(),
    customerPhone: customer.phone,
    customerEmail: verifiedEmail,
    emailVerified: true,
    customer,
    items,
    subtotal,
    discount: discountTotal,
    giftWrap,
    giftWrapCharge,
    giftNote,
    delivery,
    total,
    paymentStatus: "Pending",
    orderStatus: isPayOnDelivery ? "Confirmed" : "Order Placed",
    razorpayOrderId: "",
    razorpayPaymentId: "",
    paymentMethod: requestedMethod,
    deliveryCode,
    trackingId: "",
    shipment: null,
    statusHistory: [{
      status: "Order Placed",
      updatedAt: d.toISOString(),
      note: isPayOnDelivery ? `Order confirmed (${requestedMethod === "cod" ? "Cash on Delivery" : "UPI on Delivery"})` : "Order placed",
    }],
    lastTrackingEmailSentAt: "",
    lastTrackingEmailStatus: "",
    utr: "",
    confirmationEmailSent: false,
    estimatedDelivery: "Made in 3–7 days · Delivery in 4–8 days after dispatch",
    stockReduced: false,
    stockRestored: false,
    needsAttention: false,
    history: [{
      at: d.toISOString(),
      who: "customer",
      what: isPayOnDelivery ? `Order confirmed (${requestedMethod === "cod" ? "Cash on Delivery" : "UPI on Delivery"})` : "Order placed",
    }],
  };

  let razorpay = null;
  if (requestedMethod === "razorpay") {
    order.razorpayOrderId = await createRzpOrder(order);
    razorpay = { keyId: env("RAZORPAY_KEY_ID"), orderId: order.razorpayOrderId, amount: order.total * 100 };
    await trySendOrderTracking(order, sendEmail, emailConfigured);
  } else if (isPayOnDelivery) {
    await reduceStock(s, order, true);
    await trySendOrderTracking(order, sendEmail, emailConfigured);
  } else {
    await trySendOrderTracking(order, sendEmail, emailConfigured);
  }

  await saveOrder(s, order);
  try {
    const savedAddress = {
      name: customer.name,
      phone: customer.phone,
      email: customer.email,
      pin: customer.pin,
      locality: customer.locality,
      district: customer.district,
      state: customer.state,
      address: customer.address,
    };
    if (authUser.phone) {
      const cust = await s.get(`customer:${authUser.phone}`, { type: "json" });
      if (cust) {
        cust.savedAddress = savedAddress;
        await s.setJSON(`customer:${authUser.phone}`, cust);
      }
    } else {
      const emailKey = `customer_email:${shaHex(verifiedEmail)}`;
      const emailRec = (await s.get(emailKey, { type: "json" })) || {};
      emailRec.savedAddress = savedAddress;
      await s.setJSON(emailKey, emailRec);
    }
  } catch { /* non-fatal */ }
  if (idempotencyKey.length >= 8) {
    await s.setJSON(`idem:${shaHex(idempotencyKey)}`, { orderNo, createdAt: d.toISOString() });
  }
  return J({ order: pubOrder(order), razorpay }, 201);
}

async function setOrderPaid(s, orderNo, pid, who, { sendEmail, emailConfigured } = {}) {
  return withLock(`order:${orderNo}`, async () => {
    const order = await getOrder(s, orderNo);
    if (!order) return null;
    if (order.paymentStatus !== "Paid" || !order.stockReduced) {
      order.paymentStatus = "Paid";
      if (order.orderStatus === "Order Placed" || order.orderStatus === "Placed") {
        order.orderStatus = "Confirmed";
      }
      order.razorpayPaymentId = pid.slice(0, 60);
      await reduceStock(s, order, false);
      order.updatedAt = new Date().toISOString();
      order.history = Array.isArray(order.history) ? order.history : [];
      order.history.push({ at: order.updatedAt, who, what: "Payment captured" });
      if (sendEmail && emailConfigured) {
        await trySendOrderConfirmation(order, sendEmail, emailConfigured);
      }
      await saveOrder(s, order);
    }
    return order;
  });
}

async function setOrderFailed(s, orderNo, reason, who) {
  return withLock(`order:${orderNo}`, async () => {
    const order = await getOrder(s, orderNo);
    if (!order || order.paymentStatus === "Paid") return order;
    if (order.paymentStatus !== "Failed") {
      order.paymentStatus = "Failed";
      order.updatedAt = new Date().toISOString();
      order.history = Array.isArray(order.history) ? order.history : [];
      order.history.push({ at: order.updatedAt, who, what: `Payment failed${reason ? `: ${clean(reason, 80)}` : ""}` });
      await saveOrder(s, order);
    }
    return order;
  });
}

async function markPaidFromRazorpay(s, rid, pid = "", emailOpts = {}) {
  const { blobs } = await s.list({ prefix: "order:" });
  for (const x of blobs) {
    const order = await s.get(x.key, { type: "json" });
    if (!order || order.razorpayOrderId !== rid) continue;
    return setOrderPaid(s, order.orderNo, pid, "Razorpay", emailOpts);
  }
  return null;
}

async function markFailedFromRazorpay(s, rid, reason = "") {
  const { blobs } = await s.list({ prefix: "order:" });
  for (const x of blobs) {
    const order = await s.get(x.key, { type: "json" });
    if (!order || order.razorpayOrderId !== rid) continue;
    return setOrderFailed(s, order.orderNo, reason, "Razorpay");
  }
  return null;
}

async function verifyPayment(req, s, emailOpts) {
  if (!rzpOn()) bad(400, "Online payments are not enabled");
  const b = await readBody(req);
  const order = await getOrder(s, clean(b.orderNo, 40));
  const rid = String(b.razorpay_order_id || "");
  const pid = String(b.razorpay_payment_id || "");
  const sig = String(b.razorpay_signature || "");
  if (!order || !order.razorpayOrderId || order.razorpayOrderId !== rid || !pid || !sig) bad(400, "Invalid payment details");
  const expected = crypto.createHmac("sha256", env("RAZORPAY_KEY_SECRET")).update(`${rid}|${pid}`).digest("hex");
  if (!safeEq(expected, sig)) bad(400, "Payment verification failed");
  const updated = await setOrderPaid(s, order.orderNo, pid, "Razorpay", emailOpts);
  return J({ order: pubOrder(updated) });
}

async function track(req, url, s) {
  await rateLimit(s, req, "track", 20, 10 * 60 * 1000);
  const no = clean(url.searchParams.get("orderId") || url.searchParams.get("order"), 40).toUpperCase();
  const token = clean(url.searchParams.get("t"), 200);
  let phone = String(url.searchParams.get("phone") || "").replace(/\D/g, "");
  if (phone.length > 10) phone = phone.slice(-10);
  const email = clean(url.searchParams.get("email"), 120).toLowerCase();
  const order = no ? await getOrder(s, no) : null;
  const orderEmail = normalizeEmail(order?.customerEmail || order?.customer?.email || "");
  const tokenMatches = !!(token && order && orderEmail && verifyOrderTrackToken(token, order.orderNo, orderEmail, env("TOKEN_SECRET")));
  const phoneMatches = !!(phone && order && order.customer?.phone === phone);
  const emailMatches = !!(email && order && orderEmail === email);
  if (!order || (!tokenMatches && !phoneMatches && !emailMatches)) bad(404, "No order found with those details");
  return J({ order: pubTrackedOrder(order) });
}

async function subscribeNewsletter(req, s) {
  await rateLimit(s, req, "newsletter", 15, 15 * 60 * 1000);
  const b = await readBody(req, 2000);
  const email = clean(b.email, 120).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) bad(400, "Enter a valid email address");
  const key = `newsletter:${shaHex(email)}`;
  const existing = await s.get(key, { type: "json" });
  if (existing) return J({ subscribed: true, alreadySubscribed: true });
  await s.setJSON(key, { email, subscribedAt: new Date().toISOString() });
  return J({ subscribed: true, alreadySubscribed: false }, 201);
}

async function submitContact(req, s) {
  await rateLimit(s, req, "contact", 10, 15 * 60 * 1000);
  const b = await readBody(req, 5000);
  const name = clean(b.name, 80);
  const email = clean(b.email, 120).toLowerCase();
  const message = clean(b.message, 600);
  if (name.length < 2) bad(400, "Please enter your name");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) bad(400, "Enter a valid email address");
  if (message.length < 10) bad(400, "Please enter a message (at least 10 characters)");
  const id = `${Date.now()}-${crypto.randomBytes(4).toString("hex")}`;
  await s.setJSON(`contact:${id}`, { id, name, email, message, createdAt: new Date().toISOString() });
  return J({ received: true, id }, 201);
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
  const n = int(url.searchParams.get("n"), 0, 5, 0);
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
  await loginRateLimit(s, req, "check");
  const b = await readBody(req, 2000);
  if (!env("ADMIN_PASSWORD") || !env("TOKEN_SECRET")) bad(500, "Server is not configured: set ADMIN_PASSWORD and TOKEN_SECRET");
  if (!safeEq(String(b.password || ""), env("ADMIN_PASSWORD"))) {
    await sleep(1000);
    await loginRateLimit(s, req, "failure");
    bad(401, "Wrong password");
  }
  await loginRateLimit(s, req, "success");
  return J({ token: makeToken(), expiresInHours: 12 });
}

async function adminStats(s) {
  const { blobs } = await s.list({ prefix: "order:" });
  const orders = (await Promise.all(blobs.map((x) => s.get(x.key, { type: "json" })))).filter(Boolean);
  const today = new Date().toISOString().slice(0, 10);
  const products = await getProducts(s);
  const days = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date(Date.now() - i * 86400000);
    const iso = d.toISOString().slice(0, 10);
    const dayOrders = orders.filter((o) => String(o.createdAt).startsWith(iso) && o.orderStatus !== "Cancelled");
    const revenue = dayOrders.filter((o) => o.paymentStatus === "Paid").reduce((sum, o) => sum + o.total, 0);
    days.push({ date: iso, orders: dayOrders.length, revenue });
  }
  return J({
    stats: {
      totalOrders: orders.length,
      totalProducts: products.length,
      activeProducts: products.filter((p) => p.active !== false).length,
      unpaidCount: orders.filter((o) => (o.paymentStatus === "Pending" || o.paymentStatus === "Failed") && o.orderStatus !== "Cancelled").length,
      paidRevenue: orders.filter((o) => o.paymentStatus === "Paid" && o.orderStatus !== "Cancelled").reduce((n, o) => n + o.total, 0),
      confirmedOrders: orders.filter((o) => o.orderStatus === "Confirmed").length,
      deliveredOrders: orders.filter((o) => o.orderStatus === "Delivered").length,
      cancelledOrders: orders.filter((o) => o.orderStatus === "Cancelled").length,
      ordersToday: orders.filter((o) => String(o.createdAt).startsWith(today)).length,
      lowStockCount: products.filter((p) => p.active !== false && p.stock <= 3).length,
      dailySales: days,
    },
  });
}

async function adminOrders(s) {
  const { blobs } = await s.list({ prefix: "order:" });
  const orders = (await Promise.all(blobs.map((x) => s.get(x.key, { type: "json" })))).filter(Boolean);
  orders.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return J({ orders: orders.map((o) => ({ ...pubOrder(o), razorpayOrderId: o.razorpayOrderId || "", razorpayPaymentId: o.razorpayPaymentId || "" })) });
}

async function adminOrderUpdate(req, s, emailOpts = {}, routeOrderNo = "") {
  const b = await readBody(req);
  const orderNo = clean(routeOrderNo || b.orderNo || b.id, 40).toUpperCase();
  const requestedStatus = b.status !== undefined ? clean(b.status, 32) : (b.orderStatus !== undefined ? clean(b.orderStatus, 32) : undefined);
  const hasShipmentInput = b.courierName !== undefined || b.trackingNumber !== undefined || b.trackingUrl !== undefined || b.trackingId !== undefined;
  const cleanTrackingUrl = b.trackingUrl !== undefined ? sanitizeTrackingUrl(b.trackingUrl) : undefined;
  const cleanNote = clean(b.note, 200);

  const updated = await withLock(`order:${orderNo}`, async () => {
    const order = await getOrder(s, orderNo);
    if (!order) bad(404, "Order not found");
    const prevStatus = order.orderStatus;
    const prevShipmentKey = JSON.stringify(order.shipment || null);
    const now = new Date().toISOString();
    if (b.paymentStatus !== undefined) {
      if (!PAY.includes(b.paymentStatus)) bad(400, "Invalid payment status");
      if (b.paymentStatus === "Paid") await reduceStock(s, order, false);
      if (b.paymentStatus === "Refunded") await restoreStock(s, order);
      order.paymentStatus = b.paymentStatus;
    }
    if (requestedStatus !== undefined) {
      if (!STAT.includes(requestedStatus)) bad(400, "Invalid order status");
      order.orderStatus = requestedStatus;
      if (requestedStatus === "Cancelled") await restoreStock(s, order);
    }
    if (hasShipmentInput || order.orderStatus === "Shipped") {
      const cur = order.shipment || {};
      const courierName = b.courierName !== undefined ? clean(b.courierName, 80) : (cur.courierName || "");
      const trackingNumber = b.trackingNumber !== undefined
        ? clean(b.trackingNumber, 80)
        : (b.trackingId !== undefined ? clean(b.trackingId, 80) : (cur.trackingNumber || order.trackingId || ""));
      const trackingUrl = cleanTrackingUrl !== undefined ? cleanTrackingUrl : (cur.trackingUrl || "");
      if (courierName || trackingNumber || trackingUrl || order.orderStatus === "Shipped") {
        order.shipment = {
          courierName,
          trackingNumber,
          trackingUrl,
          shippedAt: cur.shippedAt || now,
        };
      }
      order.trackingId = trackingNumber;
    }

    order.updatedAt = now;
    order.history = Array.isArray(order.history) ? order.history : [];
    order.statusHistory = Array.isArray(order.statusHistory)
      ? order.statusHistory
      : [{ status: normalizeTrackingStage(prevStatus), updatedAt: order.createdAt || now, note: "Order placed" }];

    const notes = [];
    if (b.paymentStatus) notes.push(`Payment: ${b.paymentStatus}`);
    if (requestedStatus !== undefined) notes.push(`Order: ${requestedStatus}`);
    if (hasShipmentInput) {
      const sh = order.shipment || {};
      const parts = [
        sh.courierName ? `Courier: ${sh.courierName}` : "",
        sh.trackingNumber ? `AWB: ${sh.trackingNumber}` : "",
        sh.trackingUrl ? `URL updated` : "",
      ].filter(Boolean);
      notes.push(parts.length ? parts.join(", ") : "Tracking cleared");
    }
    if (cleanNote) notes.push(cleanNote);
    order.history.push({
      at: now,
      who: "admin",
      what: notes.join("; ") || "Updated",
    });
    const statusChanged = requestedStatus !== undefined && requestedStatus !== prevStatus;
    const shipmentChanged = JSON.stringify(order.shipment || null) !== prevShipmentKey;
    const allowedTrackingStages = ["Order Placed", "Shipped", "Out for Delivery"];
    const isAllowedTrackingStage = allowedTrackingStages.includes(order.orderStatus);
    const shouldNotify = (statusChanged && isAllowedTrackingStage) || (shipmentChanged && order.orderStatus === "Shipped");

    if (shouldNotify) {
      order.statusHistory.push({
        status: order.orderStatus,
        updatedAt: now,
        note: cleanNote || (order.orderStatus === "Shipped" && order.shipment?.courierName
          ? `Shipped via ${order.shipment.courierName}${order.shipment.trackingNumber ? ` (${order.shipment.trackingNumber})` : ""}`
          : `Status updated to ${order.orderStatus}`),
      });
      await trySendOrderTracking(order, emailOpts.sendEmail, emailOpts.emailConfigured, { force: true });
    } else if (statusChanged && order.orderStatus === "Cancelled") {
      await trySendOrderCancelled(order, emailOpts.sendEmail, emailOpts.emailConfigured);
    }
    await saveOrder(s, order);
    return order;
  });
  return J({ order: updated });
}

async function adminOrderDelete(url, s) {
  const orderNo = clean(url.searchParams.get("orderNo"), 40).toUpperCase();
  if (!orderNo) bad(400, "Missing order number");
  await withLock(`order:${orderNo}`, async () => {
    const order = await getOrder(s, orderNo);
    if (!order) bad(404, "Order not found");
    if (order.orderStatus !== "Cancelled" && order.paymentStatus !== "Failed") {
      await restoreStock(s, order);
    }
    await s.delete(`order:${orderNo}`);
  });
  return J({ deleted: true });
}

async function adminProductSave(req, s) {
  const b = await readBody(req, 1400000);
  const categories = (await getSettings(s)).categories;
  const result = await mutateProducts(s, async (products) => {
    const existing = b.id ? products.find((p) => p.id === b.id) : null;
    if (b.id && !existing) bad(404, "Product not found");
    const name = clean(b.name, 80);
    if (name.length < 2) bad(400, "Product name is required");
    const price = int(b.price, 1, 1000000, 0);
    if (!price) bad(400, "Enter a valid price");
    let discountPrice = b.discountPrice === "" || b.discountPrice === null || b.discountPrice === undefined
      ? null
      : int(b.discountPrice, 1, price - 1, -1);
    if (discountPrice === -1) bad(400, "Discount price must be less than the regular price");
    if (!categories.some((category) => category.slug === b.category) && b.category !== existing?.category) {
      bad(400, "Choose a valid category");
    }
    const colorSrc = Array.isArray(b.colors) ? b.colors.join(",") : String(b.colors || "");
    let colors = colorSrc.split(",").map((x) => clean(x, 30)).filter(Boolean).slice(0, 12);
    const optionInput = b.options === undefined ? existing?.options : b.options;
    if (b.options === undefined && !colors.length) colors = existing?.colors?.length ? existing.colors : ["Default"];
    const options = normalizeOptions(optionInput, colors);
    const colourGroup = options.find((group) => ["colour", "color"].includes(group.name.toLowerCase()));
    colors = colourGroup ? colourGroup.values.map((value) => value.name) : [];
    const tagsRaw = Array.isArray(b.tags) ? b.tags : String(b.tags ?? existing?.tags?.join(",") ?? "").split(",");
    const tags = [...new Set(tagsRaw.map((t) => clean(t, 32).toLowerCase()).filter(Boolean))].slice(0, 10);
    const p = existing || { id: `p_${crypto.randomBytes(5).toString("hex")}`, imageVer: 0, createdAt: Date.now() };
    Object.assign(p, {
      name, price, discountPrice, stock: int(b.stock, 0, 9999, 0), category: b.category, colors,
      tag: clean(b.tag, 24), tags, emoji: clean(b.emoji, 8) || "🧶", description: clean(b.description, 600),
      materials: clean(b.materials, 160), dimensions: clean(b.dimensions, 100),
      careInstructions: clean(b.careInstructions ?? existing?.careInstructions, 300),
      estimatedDelivery: clean(b.estimatedDelivery ?? existing?.estimatedDelivery, 120),
      featured: b.featured === true,
      active: b.active === undefined ? (existing ? existing.active !== false : true) : b.active !== false,
      options,
      allowNote: b.allowNote === undefined ? !!existing?.allowNote : b.allowNote === true,
      updatedAt: Date.now(),
    });
    if (Array.isArray(b.images)) {
      if (b.images.every((image) => typeof image === "string")) {
        if (b.images.length > 3) bad(400, "A maximum of 3 photos is allowed");
        const photos = b.images.map(validateImageData);
        const storedImages = await s.list({ prefix: `img:${p.id}` }).then((r) => r.blobs.map((x) => x.key))
          .then((keys) => keys.filter((key) => key === `img:${p.id}` || key.startsWith(`img:${p.id}:`)));
        for (const key of storedImages) await s.delete(key);
        const version = Date.now();
        for (let n = 0; n < photos.length; n++) await s.set(`img:${p.id}:${n}`, photos[n]);
        p.images = photos.map((_, n) => ({ n, v: version + n }));
        p.imageCount = p.images.length;
        p.imageVer = p.images[0]?.v || 0;
      } else {
        if (b.images.length > 6) bad(400, "A maximum of 6 photos is allowed");
        const seen = new Set();
        const images = b.images.map((image) => {
          const n = int(image?.n, 0, 5, -1), v = int(image?.v, 1, Number.MAX_SAFE_INTEGER, 0);
          if (n < 0 || !v || seen.has(n)) bad(400, "Photo order metadata is invalid");
          seen.add(n);
          return { n, v };
        });
        for (const image of images) {
          if (!await s.get(`img:${p.id}:${image.n}`)) bad(400, "A referenced product photo is missing");
        }
        p.images = images;
        p.imageCount = images.length;
        p.imageVer = images[0]?.v || 0;
      }
    } else if (typeof b.image === "string" && b.image) {
      if (b.image.length > 450000 || !/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(b.image)) bad(400, "Image is invalid or too large");
      await s.set(`img:${p.id}:0`, b.image);
      await s.delete(`img:${p.id}`);
      p.imageCount = 1;
      p.imageVer = Date.now();
      p.images = [{ n: 0, v: p.imageVer }];
    } else if (b.removeImage) {
      const storedImages = await s.list({ prefix: `img:${p.id}` }).then((r) => r.blobs.map((x) => x.key))
        .then((keys) => keys.filter((key) => key === `img:${p.id}` || key.startsWith(`img:${p.id}:`)));
      for (const key of storedImages) await s.delete(key);
      p.imageCount = 0;
      p.imageVer = 0;
      p.images = [];
    }
    if (!existing) products.push(p);
    return { product: pubProduct(p), status: existing ? 200 : 201 };
  });
  return J({ product: result.product }, result.status);
}

function validateImageData(value) {
  if (typeof value !== "string" || !/^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/.test(value)) {
    bad(400, "Image must be a JPEG, PNG or WebP data URL");
  }
  const encoded = value.slice(value.indexOf(",") + 1);
  if (Buffer.from(encoded, "base64").length > 450000) bad(413, "Image is too large");
  return value;
}

async function adminProductImageUpload(req, s) {
  const b = await readBody(req, 620000);
  const id = clean(b.id, 80);
  if (!/^[\w-]+$/.test(id)) bad(400, "Invalid product id");
  const image = validateImageData(b.image);
  const uploaded = await mutateProducts(s, async (products) => {
    const product = products.find((entry) => entry.id === id);
    if (!product) bad(404, "Product not found");
    const entries = imageEntries(product);
    if (entries.length >= 6) bad(400, "A maximum of 6 photos is allowed");
    const used = new Set(entries.map((entry) => entry.n));
    const n = Array.from({ length: 6 }, (_, index) => index).find((index) => !used.has(index));
    const v = Date.now() + crypto.randomInt(0, 1000);
    await s.set(`img:${id}:${n}`, image);
    product.images = [...entries, { n, v }];
    product.imageCount = product.images.length;
    product.imageVer = product.images[0].v;
    product.updatedAt = Date.now();
    return { n, v, url: imageUrl(product, { n, v }) };
  });
  return J({ image: uploaded });
}

async function adminProductImageDelete(url, s) {
  const id = clean(url.searchParams.get("id"), 80);
  const n = int(url.searchParams.get("n"), 0, 5, -1);
  if (!/^[\w-]+$/.test(id) || n < 0) bad(400, "Invalid product photo");
  await mutateProducts(s, (products) => {
    const product = products.find((entry) => entry.id === id);
    if (!product) bad(404, "Product not found");
    const entries = imageEntries(product);
    if (!entries.some((entry) => entry.n === n)) bad(404, "Photo not found");
    product.images = entries.filter((entry) => entry.n !== n);
    product.imageCount = product.images.length;
    product.imageVer = product.images[0]?.v || 0;
    product.updatedAt = Date.now();
  });
  await s.delete(`img:${id}:${n}`);
  if (n === 0) await s.delete(`img:${id}`);
  return J({ deleted: true });
}

async function adminProductDelete(url, s) {
  const id = url.searchParams.get("id") || "";
  await mutateProducts(s, (products) => {
    const next = products.filter((p) => p.id !== id);
    if (next.length === products.length) bad(404, "Product not found");
    products.splice(0, products.length, ...next);
  });
  if (/^[\w-]+$/.test(id)) {
    const storedImages = await s.list({ prefix: `img:${id}` }).then((r) => r.blobs.map((x) => x.key))
      .then((keys) => keys.filter((key) => key === `img:${id}` || key.startsWith(`img:${id}:`)));
    for (const key of storedImages) await s.delete(key);
  }
  return J({ deleted: true });
}

async function adminUpiQrUpload(req, s) {
  const b = await readBody(req, 620000);
  const image = validateImageData(b.image);
  await s.set("img:settings_qr:0", image);
  const cur = await getSettings(s);
  const upiQrUrl = `/api/image?id=settings_qr&n=0&v=${Date.now()}`;
  const next = { ...cur, upiQrUrl };
  await s.setJSON("settings", next);
  return J({ upiQrUrl, settings: next });
}

async function adminUpiQrDelete(s) {
  await s.delete("img:settings_qr:0");
  const cur = await getSettings(s);
  const next = { ...cur, upiQrUrl: DEF_SETTINGS.upiQrUrl };
  await s.setJSON("settings", next);
  return J({ upiQrUrl: next.upiQrUrl, settings: next });
}

async function adminSettingsSave(req, s) {
  const b = await readBody(req);
  const cur = await getSettings(s);
  const whatsapp = String(b.whatsapp ?? cur.whatsapp).replace(/\D/g, "");
  if (!/^\d{10,15}$/.test(whatsapp)) bad(400, "WhatsApp number must include country code, e.g. 919035656708");
  const instagram = clean(b.instagram ?? cur.instagram, 200);
  if (instagram && !/^https?:\/\//i.test(instagram)) bad(400, "Instagram link must start with https://");
  const email = clean(b.email ?? cur.email, 120);
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) bad(400, "Enter a valid email");
  const upiId = clean(b.upiId ?? cur.upiId, 80);
  if (upiId && !/^[\w.\-]{2,}@[\w]{2,}$/.test(upiId)) bad(400, "Enter a valid UPI ID, e.g. name@ybl");
  const next = {
    whatsapp, instagram, email, upiId,
    upiQrUrl: cur.upiQrUrl || DEF_SETTINGS.upiQrUrl,
    deliveryCharge: int(b.deliveryCharge, 0, 5000, cur.deliveryCharge),
    freeThreshold: int(b.freeThreshold, 0, 100000, cur.freeThreshold),
    announcement: clean(b.announcement ?? cur.announcement, 160),
    categories: b.categories === undefined ? cur.categories : normalizeCategories(b.categories),
    paymentMethods: b.paymentMethods === undefined ? cur.paymentMethods : normalizePaymentMethods(b.paymentMethods, cur.paymentMethods),
    featuredProductIds: Array.isArray(b.featuredProductIds)
      ? b.featuredProductIds.map((x) => clean(x, 60)).filter(Boolean).slice(0, 24)
      : cur.featuredProductIds,
  };
  await s.setJSON("settings", next);
  return J({ settings: next });
}

async function listReviews(s) {
  const rows = await s.get("reviews", { type: "json" });
  const reviews = Array.isArray(rows) ? rows : [];
  return J({ reviews: reviews.map(({ id, name, productName, rating, comment, createdAt }) => ({ id, name, productName, rating, comment, createdAt })) });
}

async function submitReview(req, s) {
  const user = requireCustomer(req);
  await rateLimit(s, req, "review", 10, 60 * 60 * 1000);
  const b = await readBody(req, 3000);
  const rating = int(b.rating, 1, 5, 0);
  const comment = clean(b.comment, 400);
  const productName = clean(b.productName, 80);
  if (!rating) bad(400, "Select a rating between 1 and 5 stars");
  if (comment.length < 5) bad(400, "Please write at least 5 characters for your review");
  const review = {
    id: `rev_${Date.now().toString(36)}_${crypto.randomBytes(2).toString("hex")}`,
    name: user.name,
    phone: user.phone,
    productName,
    rating,
    comment,
    createdAt: new Date().toISOString(),
  };
  await withLock("reviews", async () => {
    const cur = (await s.get("reviews", { type: "json" })) || [];
    const next = [review, ...(Array.isArray(cur) ? cur : [])].slice(0, 100);
    await s.setJSON("reviews", next);
  });
  const { id, name, productName: pn, rating: r, comment: c, createdAt } = review;
  return J({ review: { id, name, productName: pn, rating: r, comment: c, createdAt } }, 201);
}

async function adminReviewDelete(url, s) {
  const id = clean(url.searchParams.get("id"), 60);
  if (!id) bad(400, "Missing review id");
  await withLock("reviews", async () => {
    const cur = (await s.get("reviews", { type: "json" })) || [];
    const next = (Array.isArray(cur) ? cur : []).filter((r) => r.id !== id);
    await s.setJSON("reviews", next);
  });
  return J({ deleted: true });
}

/* ---------- router ---------- */
export function createApiHandler(storeFactory = store, runtime = {}) {
  const sendEmail = runtime.sendEmail || sendTransactionalEmail;
  const emailConfigured = typeof runtime.sendEmail === "function" || defaultIsEmailConfigured();
  const emailOpts = { sendEmail, emailConfigured };

  return async (req) => {
    try {
      const url = new URL(req.url);
      const routedPath = url.searchParams.get("_route");
      if (routedPath !== null) url.searchParams.delete("_route");
      const path = (routedPath === null ? url.pathname.replace(/^\/api/, "") : `/${routedPath}`)
        .replace(/\/+$/, "") || "/";
      const m = req.method;
      let requestStore;
      const getRequestStore = async () => {
        if (!requestStore) requestStore = await storeFactory();
        return requestStore;
      };

      if (path === "/products" && m === "GET") {
        const s = await getRequestStore();
        const includeInactive = url.searchParams.get("includeInactive") === "1" && hasValidAdminToken(req);
        const products = (await getProducts(s))
          .filter((p) => includeInactive || p.active !== false)
          .map(pubProduct)
          .sort((a, b) => (b.createdAt || b.updatedAt || 0) - (a.createdAt || a.updatedAt || 0));
        return J({ products, categories: (await getSettings(s)).categories });
      }
      if (path === "/search" && m === "GET") return await searchProducts(url, await getRequestStore());
      if (path === "/settings" && m === "GET") {
        const st = await getSettings(await getRequestStore());
        return J({ settings: { ...st, razorpayEnabled: rzpOn() } });
      }
      if (path === "/pincode" && m === "GET") return await lookupPincode(req, url, await getRequestStore());
      if (path === "/image" && m === "GET") return await image(url, await getRequestStore());
      if (path === "/auth/register/request-otp" && m === "POST") return await customerRegisterRequestOtp(req, await getRequestStore(), emailOpts);
      if (path === "/auth/register/verify" && m === "POST") return await customerRegisterVerify(req, await getRequestStore());
      if (path === "/auth/forgot-password/request-otp" && m === "POST") return await customerForgotPasswordRequestOtp(req, await getRequestStore(), emailOpts);
      if (path === "/auth/forgot-password/reset" && m === "POST") return await customerForgotPasswordReset(req, await getRequestStore());
      if (path === "/auth/request-otp" && m === "POST") return await customerRequestOtp(req, await getRequestStore(), emailOpts);
      if (path === "/auth/verify-otp" && m === "POST") return await customerVerifyOtp(req, await getRequestStore());
      if (path === "/auth/register" && m === "POST") return await customerRegister(req, await getRequestStore());
      if (path === "/auth/login" && m === "POST") return await customerLogin(req, await getRequestStore());
      if (path === "/auth/reset-password" && m === "POST") return await customerResetPassword(req, await getRequestStore());
      if (path === "/auth/me" && m === "GET") {
        const s = await getRequestStore();
        const u = await requireCustomerSession(req, s);
        const stored = u.email
          ? await getCustomerByEmail(s, u.email)
          : (u.phone ? await s.get(`customer:${u.phone}`, { type: "json" }) : null);
        return J({ user: { ...u, savedAddress: stored?.savedAddress || null } });
      }
      if (path === "/auth/me" && m === "DELETE") return await customerDeleteAccount(req, await getRequestStore());
      if (path === "/reviews" && m === "GET") return await listReviews(await getRequestStore());
      if (path === "/reviews" && m === "POST") return await submitReview(req, await getRequestStore());
      if (path === "/my-orders" && m === "GET") return await customerOrders(req, await getRequestStore());
      if (path === "/orders/request-otp" && m === "POST") return await requestOrderOtp(req, await getRequestStore(), emailOpts);
      if ((path === "/order" || path === "/orders" || path === "/razorpay/order") && m === "POST") {
        return await placeOrder(req, await getRequestStore(), emailOpts);
      }
      if (path === "/order/utr" && m === "POST") return await submitOrderUtr(req, await getRequestStore());
      if (path === "/verify" && m === "POST") return await verifyPayment(req, await getRequestStore(), emailOpts);
      if ((path === "/track" || path === "/orders/track") && m === "GET") return await track(req, url, await getRequestStore());
      if (path === "/newsletter" && m === "POST") return await subscribeNewsletter(req, await getRequestStore());
      if (path === "/contact" && m === "POST") return await submitContact(req, await getRequestStore());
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
          const payment = payload.payload?.payment?.entity;
          const razorpayOrder = payload.payload?.order?.entity;
          const rid = payment?.order_id || razorpayOrder?.id || "";
          if (rid) await markPaidFromRazorpay(await getRequestStore(), rid, payment?.id || "", emailOpts);
        } else if (payload.event === "payment.failed") {
          const payment = payload.payload?.payment?.entity;
          if (payment?.order_id) await markFailedFromRazorpay(await getRequestStore(), payment.order_id, payment.error_description || "");
        }
        return J({ received: true });
      }
      if (path === "/admin/login" && m === "POST") return await adminLogin(req, await getRequestStore());

      if (path.startsWith("/admin/")) {
        requireAdmin(req);
        const s = await getRequestStore();
        if (path === "/admin/orders" && m === "GET") return await adminOrders(s);
        if (path === "/admin/stats" && m === "GET") return await adminStats(s);
        if (path === "/admin/order" && m === "POST") return await adminOrderUpdate(req, s, emailOpts);
        if (path.startsWith("/admin/orders/") && m === "PATCH") {
          const id = decodeURIComponent(path.slice("/admin/orders/".length));
          return await adminOrderUpdate(req, s, emailOpts, id);
        }
        if (path === "/admin/order" && m === "DELETE") return await adminOrderDelete(url, s);
        if (path === "/admin/product-image" && m === "POST") return await adminProductImageUpload(req, s);
        if (path === "/admin/product-image" && m === "DELETE") return await adminProductImageDelete(url, s);
        if (path === "/admin/product" && m === "POST") return await adminProductSave(req, s);
        if (path === "/admin/product" && m === "DELETE") return await adminProductDelete(url, s);
        if (path === "/admin/settings" && m === "GET") {
          return J({ settings: { ...await getSettings(s), razorpayEnabled: rzpOn() } });
        }
        if (path === "/admin/settings" && m === "POST") return await adminSettingsSave(req, s);
        if (path === "/admin/upi-qr" && m === "POST") return await adminUpiQrUpload(req, s);
        if (path === "/admin/upi-qr" && m === "DELETE") return await adminUpiQrDelete(s);
        if (path === "/admin/review" && m === "DELETE") return await adminReviewDelete(url, s);
      }
      return J({ error: "Not found" }, 404);
    } catch (e) {
      if (e instanceof HttpError) return J({ error: e.message }, e.status);
      if (Number.isInteger(e?.status) && e.status >= 400 && e.status < 600) {
        return J({ error: e.message }, e.status);
      }
      console.error(e);
      return J({ error: "Something went wrong. Please try again." }, 500);
    }
  };
}

export default createApiHandler();
