import crypto from "node:crypto";

export const OTP_TTL_SECONDS = 300;
export const OTP_PURPOSES = ["login", "register", "reset_password", "order"];

export function normalizeEmail(email) {
  return String(email || "").trim().toLowerCase();
}

export function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(normalizeEmail(email));
}

export function generateOtp() {
  return String(crypto.randomInt(100000, 1000000));
}

export function timingSafeEqualStr(a, b) {
  const x = Buffer.from(String(a ?? ""), "utf8");
  const y = Buffer.from(String(b ?? ""), "utf8");
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

function sha256Hex(value) {
  return crypto.createHash("sha256").update(String(value)).digest("hex");
}

function signEncoded(encoded, secret) {
  return crypto.createHmac("sha256", secret).update(encoded).digest("base64url");
}

function resolveSecret(secret) {
  const s = secret ?? process.env.TOKEN_SECRET ?? "";
  if (!s) {
    const err = new Error("Server is not configured: set TOKEN_SECRET");
    err.status = 500;
    throw err;
  }
  return s;
}

export function hashCart(items, { paymentMethod = "", giftWrap = false } = {}) {
  const canonical = (Array.isArray(items) ? items : []).map((item) => ({
    id: String(item?.id || ""),
    qty: Number(item?.qty) || 0,
    color: String(item?.color || ""),
    note: String(item?.note || ""),
    options: item?.options && typeof item.options === "object"
      ? Object.keys(item.options).sort().reduce((acc, k) => {
          acc[k] = String(item.options[k] ?? "");
          return acc;
        }, {})
      : {},
  }));
  canonical.sort((a, b) => `${a.id}:${JSON.stringify(a.options)}`.localeCompare(`${b.id}:${JSON.stringify(b.options)}`));
  return sha256Hex(JSON.stringify({
    items: canonical,
    paymentMethod: String(paymentMethod || "").toLowerCase(),
    giftWrap: !!giftWrap,
  }));
}

export function createOtpChallenge({
  email,
  purpose,
  otp,
  ttlSeconds = OTP_TTL_SECONDS,
  cartHash = "",
  now = Date.now(),
  secret,
}) {
  const normalized = normalizeEmail(email);
  if (!isValidEmail(normalized)) {
    const err = new Error("Enter a valid email address");
    err.status = 400;
    throw err;
  }
  if (!OTP_PURPOSES.includes(purpose)) {
    const err = new Error("Invalid OTP purpose");
    err.status = 400;
    throw err;
  }
  const cleanOtp = String(otp || "").trim();
  if (!/^\d{6}$/.test(cleanOtp)) {
    const err = new Error("OTP must be a 6-digit code");
    err.status = 400;
    throw err;
  }
  const resolvedSecret = resolveSecret(secret);
  const nonce = crypto.randomBytes(12).toString("hex");
  const expiresAt = now + ttlSeconds * 1000;
  const payload = {
    email: normalized,
    purpose,
    otpHash: sha256Hex(`${cleanOtp}:${nonce}`),
    expiresAt,
    nonce,
    ...(purpose === "order" ? { cartHash: String(cartHash || "") } : {}),
  };
  const encoded = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${encoded}.${signEncoded(encoded, resolvedSecret)}`;
}

export function verifyOtpChallenge({
  token,
  challengeToken,
  email,
  purpose,
  otp,
  cartHash = "",
  now = Date.now(),
  secret,
}) {
  const resolvedSecret = resolveSecret(secret);
  const rawToken = token ?? challengeToken ?? "";
  const parts = String(rawToken).split(".");
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return { ok: false, status: 400, error: "Invalid or missing OTP challenge token" };
  }
  const [encoded, sig] = parts;
  const expectedSig = signEncoded(encoded, resolvedSecret);
  if (!timingSafeEqualStr(sig, expectedSig)) {
    return { ok: false, status: 400, error: "Invalid OTP challenge token" };
  }
  let payload;
  try {
    payload = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
  } catch {
    return { ok: false, status: 400, error: "Invalid OTP challenge token" };
  }
  if (!payload || typeof payload !== "object") {
    return { ok: false, status: 400, error: "Invalid OTP challenge token" };
  }
  if (!payload.expiresAt || Number(payload.expiresAt) < now) {
    return { ok: false, status: 400, error: "OTP has expired. Please request a new code." };
  }
  if (payload.purpose !== purpose) {
    return { ok: false, status: 400, error: "OTP token cannot be used for this action" };
  }
  if (normalizeEmail(payload.email) !== normalizeEmail(email)) {
    return { ok: false, status: 400, error: "OTP does not match this email address" };
  }
  if (purpose === "order" && String(payload.cartHash || "") !== String(cartHash || "")) {
    return { ok: false, status: 400, error: "Your cart changed after requesting the OTP. Please request a new code." };
  }
  const cleanOtp = String(otp || "").trim();
  if (!/^\d{6}$/.test(cleanOtp)) {
    return { ok: false, status: 400, error: "Enter the 6-digit OTP sent to your email" };
  }
  const candidateHash = sha256Hex(`${cleanOtp}:${String(payload.nonce || "")}`);
  if (!timingSafeEqualStr(candidateHash, String(payload.otpHash || ""))) {
    return { ok: false, status: 400, error: "Incorrect OTP. Please check your email and try again." };
  }
  return { ok: true, payload };
}
