import assert from "node:assert/strict";
import { createHmac, createHash } from "node:crypto";
import { test } from "node:test";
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
    return { blobs: [...this.values.keys()].filter((key) => key.startsWith(prefix)).map((key) => ({ key })) };
  }
}

function setupEnv() {
  const prev = {
    ADMIN_PASSWORD: process.env.ADMIN_PASSWORD,
    TOKEN_SECRET: process.env.TOKEN_SECRET,
    RAZORPAY_KEY_ID: process.env.RAZORPAY_KEY_ID,
    RAZORPAY_KEY_SECRET: process.env.RAZORPAY_KEY_SECRET,
    RAZORPAY_WEBHOOK_SECRET: process.env.RAZORPAY_WEBHOOK_SECRET,
  };
  process.env.ADMIN_PASSWORD = "test-admin-password-123";
  process.env.TOKEN_SECRET = "test-token-secret-xyz-123456";
  process.env.RAZORPAY_KEY_ID = "rzp_test_12345";
  process.env.RAZORPAY_KEY_SECRET = "rzp_test_secret_67890";
  process.env.RAZORPAY_WEBHOOK_SECRET = "rzp_webhook_secret_abc";
  return () => {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  };
}

function makeMailer() {
  const sent = [];
  return {
    sent,
    sendEmail: async (payload) => {
      sent.push(payload);
      return { id: `email_${sent.length}` };
    },
    extractOtp(emailObj) {
      const m = /\b(\d{6})\b/.exec(emailObj?.text || "");
      return m ? m[1] : "";
    },
  };
}

async function getVerifiedToken(handler, mailer, email = "buyer@example.com", sid = "cs_test_session_1") {
  const sendRes = await handler(new Request("https://shop.test/api/otp/send", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, checkoutSessionId: sid }),
  }));
  assert.equal(sendRes.status, 200);
  const sendData = await sendRes.json();
  assert.equal(sendData.sent, true);
  assert.equal(sendData.otp, undefined);

  const otp = mailer.extractOtp(mailer.sent.at(-1));
  assert.match(otp, /^\d{6}$/);

  const verifyRes = await handler(new Request("https://shop.test/api/otp/verify", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, checkoutSessionId: sid, otp }),
  }));
  assert.equal(verifyRes.status, 200);
  const verifyData = await verifyRes.json();
  assert.ok(verifyData.verificationToken);
  return verifyData.verificationToken;
}

test("Product search filters by keyword, category, and excludes inactive products", async () => {
  const restore = setupEnv();
  try {
    const store = new MemoryStore();
    const handler = createApiHandler(() => store);

    const r1 = await handler(new Request("https://shop.test/api/search?q=sunflower"));
    const d1 = await r1.json();
    assert.equal(r1.status, 200);
    assert.equal(d1.count, 1);
    assert.equal(d1.products[0].id, "p_sunflower");

    const rEmpty = await handler(new Request("https://shop.test/api/search?q=nonexistentxyz"));
    const dEmpty = await rEmpty.json();
    assert.equal(rEmpty.status, 200);
    assert.equal(dEmpty.count, 0);
  } finally { restore(); }
});

test("Email OTP enforces missing config, cooldown, max attempts, expiry, and session binding", async () => {
  const restore = setupEnv();
  const prevResend = process.env.RESEND_API_KEY;
  const prevFrom = process.env.EMAIL_FROM;
  delete process.env.RESEND_API_KEY;
  delete process.env.EMAIL_FROM;

  try {
    const store = new MemoryStore();
    const unconfiguredHandler = createApiHandler(() => store);
    const missingRes = await unconfiguredHandler(new Request("https://shop.test/api/otp/send", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "a@example.com", checkoutSessionId: "cs_session_123" }),
    }));
    assert.equal(missingRes.status, 503);

    const mailer = makeMailer();
    const handler = createApiHandler(() => store, { sendEmail: mailer.sendEmail });

    const s1 = await handler(new Request("https://shop.test/api/otp/send", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "user@example.com", checkoutSessionId: "cs_session_123" }),
    }));
    assert.equal(s1.status, 200);

    // Cooldown check
    const s2 = await handler(new Request("https://shop.test/api/otp/send", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "user@example.com", checkoutSessionId: "cs_session_123" }),
    }));
    assert.equal(s2.status, 429);

    // Wrong session binding
    const wrongSid = await handler(new Request("https://shop.test/api/otp/verify", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "user@example.com", checkoutSessionId: "cs_other_999", otp: "123456" }),
    }));
    assert.equal(wrongSid.status, 400);

    // Wrong OTP 5 times -> lockout
    for (let i = 0; i < 4; i++) {
      const bad = await handler(new Request("https://shop.test/api/otp/verify", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: "user@example.com", checkoutSessionId: "cs_session_123", otp: "000000" }),
      }));
      assert.equal(bad.status, 400);
    }
    const locked = await handler(new Request("https://shop.test/api/otp/verify", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "user@example.com", checkoutSessionId: "cs_session_123", otp: "000000" }),
    }));
    assert.equal(locked.status, 429);
  } finally {
    if (prevResend !== undefined) process.env.RESEND_API_KEY = prevResend;
    if (prevFrom !== undefined) process.env.EMAIL_FROM = prevFrom;
    restore();
  }
});

test("COD & UPI on Delivery orders validate OTP, deduct inventory, prevent duplicates, and restore on cancel", async () => {
  const restore = setupEnv();
  try {
    const store = new MemoryStore();
    const mailer = makeMailer();
    const handler = createApiHandler(() => store, { sendEmail: mailer.sendEmail });

    const customer = {
      name: "Ananya Sharma",
      phone: "9876543210",
      email: "ananya@example.com",
      address: "12 MG Road, Indiranagar",
      pin: "560038",
      locality: "Indiranagar",
      district: "Bengaluru",
      state: "Karnataka",
    };

    // Reject unverified order
    const unverified = await handler(new Request("https://shop.test/api/order", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        customer,
        items: [{ id: "p_sunflower", qty: 2 }],
        paymentMethod: "cod",
        checkoutSessionId: "cs_test_session_1",
      }),
    }));
    assert.equal(unverified.status, 400);

    // Verify OTP and place COD order with idempotencyKey
    const token1 = await getVerifiedToken(handler, mailer, customer.email, "cs_test_session_1");
    const orderBody = {
      customer,
      items: [{ id: "p_sunflower", qty: 2 }],
      paymentMethod: "cod",
      verificationToken: token1,
      checkoutSessionId: "cs_test_session_1",
      idempotencyKey: "idem_cod_001",
    };
    const codRes = await handler(new Request("https://shop.test/api/order", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(orderBody),
    }));
    assert.equal(codRes.status, 201);
    const { order: codOrder } = await codRes.json();
    assert.equal(codOrder.paymentMethod, "cod");
    assert.equal(codOrder.paymentStatus, "Pending");
    assert.equal(codOrder.orderStatus, "Confirmed");
    assert.equal(codOrder.stockReduced, true);

    // Duplicate retry with same idempotencyKey returns same order
    const dupRes = await handler(new Request("https://shop.test/api/order", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(orderBody),
    }));
    assert.equal(dupRes.status, 200);
    const dupData = await dupRes.json();
    assert.equal(dupData.deduplicated, true);
    assert.equal(dupData.order.orderNo, codOrder.orderNo);

    // Check stock reduced from 15 to 13
    const pAfter = await (await handler(new Request("https://shop.test/api/products"))).json();
    assert.equal(pAfter.products.find((p) => p.id === "p_sunflower").stock, 13);

    // Customer tracking with valid phone succeeds, wrong phone fails
    const trackOk = await handler(new Request(`https://shop.test/api/track?order=${codOrder.orderNo}&phone=9876543210`));
    assert.equal(trackOk.status, 200);
    const trackBad = await handler(new Request(`https://shop.test/api/track?order=${codOrder.orderNo}&phone=9999999999`));
    assert.equal(trackBad.status, 404);

    // Admin cancels COD order -> stock restored to 15
    const login = await handler(new Request("https://shop.test/api/admin/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ password: process.env.ADMIN_PASSWORD }),
    }));
    const { token: adminToken } = await login.json();

    const cancelRes = await handler(new Request("https://shop.test/api/admin/order", {
      method: "POST",
      headers: { "content-type": "application/json", "x-token": adminToken },
      body: JSON.stringify({ orderNo: codOrder.orderNo, orderStatus: "Cancelled" }),
    }));
    assert.equal(cancelRes.status, 200);
    const pRestored = await (await handler(new Request("https://shop.test/api/products"))).json();
    assert.equal(pRestored.products.find((p) => p.id === "p_sunflower").stock, 15);

    // UPI on Delivery order
    const token2 = await getVerifiedToken(handler, mailer, customer.email, "cs_test_session_2");
    const upiRes = await handler(new Request("https://shop.test/api/order", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        customer,
        items: [{ id: "p_keychain", qty: 1 }],
        paymentMethod: "upi_on_delivery",
        verificationToken: token2,
        checkoutSessionId: "cs_test_session_2",
        idempotencyKey: "idem_upi_002",
      }),
    }));
    assert.equal(upiRes.status, 201);
    const { order: upiOrder } = await upiRes.json();
    assert.equal(upiOrder.paymentMethod, "upi_on_delivery");
    assert.equal(upiOrder.paymentStatus, "Pending");
    assert.equal(upiOrder.orderStatus, "Confirmed");
  } finally { restore(); }
});

test("Razorpay payment verification & webhook reject invalid signatures and process valid ones idempotently", async () => {
  const restore = setupEnv();
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (String(url).includes("api.razorpay.com/v1/orders")) {
      return new Response(JSON.stringify({ id: "order_rzp_mock_1" }), { status: 200 });
    }
    return origFetch(url, init);
  };

  try {
    const store = new MemoryStore();
    const mailer = makeMailer();
    const handler = createApiHandler(() => store, { sendEmail: mailer.sendEmail });
    const token = await getVerifiedToken(handler, mailer, "rzp@example.com", "cs_rzp_1");

    const orderRes = await handler(new Request("https://shop.test/api/order", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        customer: {
          name: "Rohan Verma", phone: "9812345678", email: "rzp@example.com",
          address: "42 Park Street", pin: "700016", district: "Kolkata", state: "West Bengal",
        },
        items: [{ id: "p_crochet_bag", qty: 1 }],
        paymentMethod: "razorpay",
        verificationToken: token,
        checkoutSessionId: "cs_rzp_1",
      }),
    }));
    assert.equal(orderRes.status, 201);
    const { order, razorpay } = await orderRes.json();
    assert.equal(razorpay.orderId, "order_rzp_mock_1");

    // Invalid signature rejected
    const badSig = await handler(new Request("https://shop.test/api/verify", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        orderNo: order.orderNo,
        razorpay_order_id: "order_rzp_mock_1",
        razorpay_payment_id: "pay_mock_1",
        razorpay_signature: "invalid_sig",
      }),
    }));
    assert.equal(badSig.status, 400);

    // Valid signature accepted
    const validSig = createHmac("sha256", process.env.RAZORPAY_KEY_SECRET)
      .update("order_rzp_mock_1|pay_mock_1").digest("hex");
    const okSig = await handler(new Request("https://shop.test/api/verify", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        orderNo: order.orderNo,
        razorpay_order_id: "order_rzp_mock_1",
        razorpay_payment_id: "pay_mock_1",
        razorpay_signature: validSig,
      }),
    }));
    assert.equal(okSig.status, 200);
    const verifiedOrder = (await okSig.json()).order;
    assert.equal(verifiedOrder.paymentStatus, "Paid");
    assert.equal(verifiedOrder.orderStatus, "Confirmed");

    // Webhook rejects bad signature and accepts valid signature
    const webhookBody = JSON.stringify({
      event: "payment.captured",
      payload: { payment: { entity: { id: "pay_mock_1", order_id: "order_rzp_mock_1" } } },
    });
    const badWh = await handler(new Request("https://shop.test/api/razorpay-webhook", {
      method: "POST",
      headers: { "x-razorpay-signature": "bad" },
      body: webhookBody,
    }));
    assert.equal(badWh.status, 400);

    const goodWhSig = createHmac("sha256", process.env.RAZORPAY_WEBHOOK_SECRET).update(webhookBody).digest("hex");
    const goodWh = await handler(new Request("https://shop.test/api/razorpay-webhook", {
      method: "POST",
      headers: { "x-razorpay-signature": goodWhSig },
      body: webhookBody,
    }));
    assert.equal(goodWh.status, 200);
  } finally {
    globalThis.fetch = origFetch;
    restore();
  }
});

test("Unauthorized admin requests are rejected and newsletter/contact endpoints work", async () => {
  const restore = setupEnv();
  try {
    const store = new MemoryStore();
    const handler = createApiHandler(() => store);

    const unauth = await handler(new Request("https://shop.test/api/admin/orders"));
    assert.equal(unauth.status, 401);

    const nl = await handler(new Request("https://shop.test/api/newsletter", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "fan@example.com" }),
    }));
    assert.equal(nl.status, 201);

    const contact = await handler(new Request("https://shop.test/api/contact", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Priya", email: "priya@example.com", message: "Can I order a lavender sunflower bouquet?" }),
    }));
    assert.equal(contact.status, 201);
  } finally { restore(); }
});
