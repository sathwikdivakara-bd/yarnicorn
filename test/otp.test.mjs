import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createOtpChallenge, generateOtp, hashCart, verifyOtpChallenge } from "../lib/otp.mjs";
import { createApiHandler } from "../netlify/functions/api.mjs";

class MemoryStore {
  values = new Map();
  async get(key, options = {}) {
    const value = this.values.get(key);
    if (value === undefined) return null;
    return options.type === "json" ? JSON.parse(value) : value;
  }
  async getWithMetadata(key) {
    const value = this.values.get(key);
    return {
      data: value === undefined ? null : JSON.parse(value),
      etag: value === undefined ? null : createHash("sha256").update(value).digest("hex"),
    };
  }
  async set(key, value) { this.values.set(key, String(value)); }
  async setJSON(key, value) { this.values.set(key, JSON.stringify(value)); }
  async delete(key) { this.values.delete(key); }
  async list({ prefix = "" } = {}) {
    return { blobs: [...this.values.keys()].filter((k) => k.startsWith(prefix)).map((key) => ({ key })) };
  }
}

test("generateOtp produces 6-digit numeric strings", () => {
  for (let i = 0; i < 20; i++) {
    const otp = generateOtp();
    assert.match(otp, /^\d{6}$/);
  }
});

test("OTP challenge rejects expired tokens, wrong OTPs, cross-purpose tokens, cart mismatches, and tampered payloads", () => {
  const secret = "test-hmac-secret-123";
  const otp = "482913";
  const now = 1_700_000_000_000;
  const cartHash = hashCart([{ id: "p_sunflower", qty: 1 }], { paymentMethod: "cod", giftWrap: false });

  const loginToken = createOtpChallenge({
    email: "Customer@Example.com",
    purpose: "login",
    otp,
    ttlSeconds: 300,
    now,
    secret,
  });

  // Valid verification (case-insensitive email)
  const ok = verifyOtpChallenge({
    token: loginToken,
    email: "customer@example.com",
    purpose: "login",
    otp,
    now: now + 10_000,
    secret,
  });
  assert.equal(ok.ok, true);

  // Wrong OTP rejected
  const wrongOtp = verifyOtpChallenge({
    token: loginToken,
    email: "customer@example.com",
    purpose: "login",
    otp: "000000",
    now: now + 10_000,
    secret,
  });
  assert.equal(wrongOtp.ok, false);

  // Expired OTP rejected
  const expired = verifyOtpChallenge({
    token: loginToken,
    email: "customer@example.com",
    purpose: "login",
    otp,
    now: now + 301_000,
    secret,
  });
  assert.equal(expired.ok, false);
  assert.match(expired.error, /expired/i);

  // Cross-purpose token rejected (login token used for order)
  const crossPurpose = verifyOtpChallenge({
    token: loginToken,
    email: "customer@example.com",
    purpose: "order",
    otp,
    cartHash,
    now: now + 10_000,
    secret,
  });
  assert.equal(crossPurpose.ok, false);
  assert.match(crossPurpose.error, /cannot be used/i);

  // Tampered payload rejected
  const [encoded, sig] = loginToken.split(".");
  const parsed = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
  parsed.email = "attacker@example.com";
  const tamperedToken = `${Buffer.from(JSON.stringify(parsed)).toString("base64url")}.${sig}`;
  const tampered = verifyOtpChallenge({
    token: tamperedToken,
    email: "attacker@example.com",
    purpose: "login",
    otp,
    now: now + 10_000,
    secret,
  });
  assert.equal(tampered.ok, false);

  // Order OTP cart-hash mismatch rejected
  const orderToken = createOtpChallenge({
    email: "customer@example.com",
    purpose: "order",
    otp,
    cartHash,
    now,
    secret,
  });
  const otherCartHash = hashCart([{ id: "p_sunflower", qty: 2 }], { paymentMethod: "cod", giftWrap: false });
  const cartMismatch = verifyOtpChallenge({
    token: orderToken,
    email: "customer@example.com",
    purpose: "order",
    otp,
    cartHash: otherCartHash,
    now: now + 10_000,
    secret,
  });
  assert.equal(cartMismatch.ok, false);
  assert.match(cartMismatch.error, /cart changed/i);
});

test("Login OTP & Order Confirmation OTP API routes enforce rate limit, Bearer auth, and email verification", async () => {
  const prevSecret = process.env.TOKEN_SECRET;
  process.env.TOKEN_SECRET = "test-otp-api-secret";
  const sentEmails = [];

  try {
    const store = new MemoryStore();
    const handler = createApiHandler(() => store, {
      emailConfigured: () => true,
      sendEmail: async (msg) => {
        sentEmails.push(msg);
        return { id: `mock_${sentEmails.length}` };
      },
    });

    // 1. Request login OTP
    const reqOtp = await handler(new Request("https://shop.test/api/auth/request-otp", {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "10.0.0.1" },
      body: JSON.stringify({ email: "Buyer@Example.com" }),
    }));
    assert.equal(reqOtp.status, 200);
    const reqData = await reqOtp.json();
    assert.equal(reqData.ok, true);
    assert.ok(reqData.challengeToken);
    assert.equal(reqData.otp, undefined);

    const loginOtpMatch = sentEmails.at(-1).text.match(/(\d{6})/);
    assert.ok(loginOtpMatch);
    const loginOtp = loginOtpMatch[1];

    // 2. Verify login OTP -> get customerToken
    const verifyRes = await handler(new Request("https://shop.test/api/auth/verify-otp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "buyer@example.com", otp: loginOtp, challengeToken: reqData.challengeToken }),
    }));
    assert.equal(verifyRes.status, 200);
    const verifyData = await verifyRes.json();
    assert.ok(verifyData.customerToken);
    assert.equal(verifyData.user.email, "buyer@example.com");

    // 3. Rate limit: 4th login OTP request within 10 minutes returns 429
    await handler(new Request("https://shop.test/api/auth/request-otp", {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "10.0.0.1" },
      body: JSON.stringify({ email: "buyer@example.com" }),
    }));
    await handler(new Request("https://shop.test/api/auth/request-otp", {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "10.0.0.1" },
      body: JSON.stringify({ email: "buyer@example.com" }),
    }));
    const rateLimited = await handler(new Request("https://shop.test/api/auth/request-otp", {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "10.0.0.1" },
      body: JSON.stringify({ email: "buyer@example.com" }),
    }));
    assert.equal(rateLimited.status, 429);

    // 4. Request order OTP with Bearer token
    const orderOtpReq = await handler(new Request("https://shop.test/api/orders/request-otp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        Authorization: `Bearer ${verifyData.customerToken}`,
      },
      body: JSON.stringify({
        items: [{ id: "p_sunflower", qty: 1 }],
        paymentMethod: "cod",
        giftWrap: false,
      }),
    }));
    assert.equal(orderOtpReq.status, 200);
    const orderOtpData = await orderOtpReq.json();
    assert.ok(orderOtpData.orderChallengeToken);
    const orderOtpMatch = sentEmails.at(-1).text.match(/(\d{6})/);
    assert.ok(orderOtpMatch);
    const orderOtp = orderOtpMatch[1];

    // 5. Order creation rejects wrong OTP
    const customer = {
      name: "Buyer One",
      phone: "9876543210",
      address: "123 Crochet Lane, Bengaluru",
      pin: "560001",
      locality: "MG Road",
      district: "Bengaluru",
      state: "Karnataka",
    };
    const badOrder = await handler(new Request("https://shop.test/api/order", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        Authorization: `Bearer ${verifyData.customerToken}`,
      },
      body: JSON.stringify({
        otp: "999999",
        orderChallengeToken: orderOtpData.orderChallengeToken,
        customer,
        items: [{ id: "p_sunflower", qty: 1 }],
        paymentMethod: "cod",
      }),
    }));
    assert.equal(badOrder.status, 400);

    // 6. Order creation succeeds with valid order OTP and saves customerEmail + emailVerified
    const goodOrder = await handler(new Request("https://shop.test/api/order", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        Authorization: `Bearer ${verifyData.customerToken}`,
      },
      body: JSON.stringify({
        otp: orderOtp,
        orderChallengeToken: orderOtpData.orderChallengeToken,
        customer,
        items: [{ id: "p_sunflower", qty: 1 }],
        paymentMethod: "cod",
      }),
    }));
    assert.equal(goodOrder.status, 201);
    const savedOrder = (await goodOrder.json()).order;
    const rawSaved = await store.get(`order:${savedOrder.orderNo}`, { type: "json" });
    assert.equal(rawSaved.customerEmail, "buyer@example.com");
    assert.equal(rawSaved.emailVerified, true);
  } finally {
    if (prevSecret === undefined) delete process.env.TOKEN_SECRET;
    else process.env.TOKEN_SECRET = prevSecret;
  }
});
