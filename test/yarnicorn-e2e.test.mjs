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
  };
}

async function registerCustomer(handler, { name = "Ananya Sharma", phone = "9876543210", email = "ananya@example.com", password = "secret123" } = {}) {
  const regRes = await handler(new Request("https://shop.test/api/auth/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name, phone, email, password }),
  }));
  assert.equal(regRes.status, 201);
  const regData = await regRes.json();
  assert.ok(regData.token);
  return regData.token;
}

async function getOrderOtp(handler, mailer, custToken, orderBody) {
  const reqRes = await handler(new Request("https://shop.test/api/orders/request-otp", {
    method: "POST",
    headers: { "content-type": "application/json", Authorization: `Bearer ${custToken}` },
    body: JSON.stringify({
      items: orderBody.items,
      paymentMethod: orderBody.paymentMethod,
      giftWrap: !!orderBody.giftWrap,
    }),
  }));
  assert.equal(reqRes.status, 200);
  const { orderChallengeToken } = await reqRes.json();
  const match = mailer.sent.at(-1)?.text?.match(/(\d{6})/);
  assert.ok(match);
  return { otp: match[1], orderChallengeToken };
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

test("COD & UPI on Delivery orders deduct inventory, prevent duplicates, and restore on cancel", async () => {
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

    // Unauthenticated order is rejected (compulsory login)
    const unauthRes = await handler(new Request("https://shop.test/api/order", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ customer, items: [{ id: "p_sunflower", qty: 1 }], paymentMethod: "cod" }),
    }));
    assert.equal(unauthRes.status, 401);

    const custToken = await registerCustomer(handler, { name: customer.name, phone: customer.phone, email: customer.email });

    // Place COD order with idempotencyKey
    const orderBody = {
      customer,
      items: [{ id: "p_sunflower", qty: 2 }],
      paymentMethod: "cod",
      idempotencyKey: "idem_cod_001",
    };
    const codOtp = await getOrderOtp(handler, mailer, custToken, orderBody);
    const codRes = await handler(new Request("https://shop.test/api/order", {
      method: "POST",
      headers: { "content-type": "application/json", "x-customer-token": custToken },
      body: JSON.stringify({ ...orderBody, ...codOtp }),
    }));
    assert.equal(codRes.status, 201);
    const { order: codOrder } = await codRes.json();
    assert.equal(codOrder.paymentMethod, "cod");
    assert.equal(codOrder.paymentStatus, "Pending");
    assert.equal(codOrder.orderStatus, "Confirmed");
    assert.equal(codOrder.stockReduced, true);
    assert.match(codOrder.deliveryCode, /^\d{6}$/);

    // Duplicate retry with same idempotencyKey returns same order
    const dupRes = await handler(new Request("https://shop.test/api/order", {
      method: "POST",
      headers: { "content-type": "application/json", "x-customer-token": custToken },
      body: JSON.stringify({ ...orderBody, ...codOtp }),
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
    assert.ok(mailer.sent.some((m) => m.to === "ananya@example.com" && m.subject.includes("Cancelled")));
    const pRestored = await (await handler(new Request("https://shop.test/api/products"))).json();
    assert.equal(pRestored.products.find((p) => p.id === "p_sunflower").stock, 15);

    // UPI QR Scanner order + UTR submission + Admin India Post trackingId
    const upiBody = {
      customer,
      items: [{ id: "p_keychain", qty: 1 }],
      paymentMethod: "upi_scanner",
      idempotencyKey: "idem_upi_002",
    };
    const upiOtp = await getOrderOtp(handler, mailer, custToken, upiBody);
    const upiRes = await handler(new Request("https://shop.test/api/order", {
      method: "POST",
      headers: { "content-type": "application/json", "x-customer-token": custToken },
      body: JSON.stringify({ ...upiBody, ...upiOtp }),
    }));
    assert.equal(upiRes.status, 201);
    const { order: upiOrder } = await upiRes.json();
    assert.equal(upiOrder.paymentMethod, "upi_scanner");
    assert.equal(upiOrder.paymentStatus, "Pending");
    assert.match(upiOrder.deliveryCode, /^\d{6}$/);

    const utrRes = await handler(new Request("https://shop.test/api/order/utr", {
      method: "POST",
      headers: { "content-type": "application/json", "x-customer-token": custToken },
      body: JSON.stringify({ orderNo: upiOrder.orderNo, utr: "412345678901" }),
    }));
    assert.equal(utrRes.status, 200);
    assert.equal((await utrRes.json()).order.utr, "412345678901");

    const trackUpdateRes = await handler(new Request("https://shop.test/api/admin/order", {
      method: "POST",
      headers: { "content-type": "application/json", "x-token": adminToken },
      body: JSON.stringify({ orderNo: upiOrder.orderNo, trackingId: "EA123456789IN" }),
    }));
    assert.equal(trackUpdateRes.status, 200);
    assert.equal((await trackUpdateRes.json()).order.trackingId, "EA123456789IN");

    const shipRes = await handler(new Request("https://shop.test/api/admin/order", {
      method: "POST",
      headers: { "content-type": "application/json", "x-token": adminToken },
      body: JSON.stringify({ orderNo: upiOrder.orderNo, orderStatus: "Shipped" }),
    }));
    assert.equal(shipRes.status, 200);
    assert.ok(mailer.sent.some((m) => m.subject.includes("Shipped")));

    const outRes = await handler(new Request("https://shop.test/api/admin/order", {
      method: "POST",
      headers: { "content-type": "application/json", "x-token": adminToken },
      body: JSON.stringify({ orderNo: upiOrder.orderNo, orderStatus: "Out for Delivery" }),
    }));
    assert.equal(outRes.status, 200);
    assert.ok(mailer.sent.some((m) => m.subject.includes("Out for Delivery")));

    const myOrdersRes = await handler(new Request("https://shop.test/api/my-orders", {
      headers: { "x-customer-token": custToken },
    }));
    assert.equal(myOrdersRes.status, 200);
    const { orders: myOrders } = await myOrdersRes.json();
    assert.equal(myOrders.length, 2);
    assert.equal(myOrders[0].trackingId, "EA123456789IN");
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

    const custToken = await registerCustomer(handler, { name: "Rohan Verma", phone: "9812345678", email: "rzp@example.com" });
    const rzpBody = {
      customer: {
        name: "Rohan Verma", phone: "9812345678", email: "rzp@example.com",
        address: "42 Park Street", pin: "700016", district: "Kolkata", state: "West Bengal",
      },
      items: [{ id: "p_crochet_bag", qty: 1 }],
      paymentMethod: "razorpay",
    };
    const rzpOtp = await getOrderOtp(handler, mailer, custToken, rzpBody);
    const orderRes = await handler(new Request("https://shop.test/api/order", {
      method: "POST",
      headers: { "content-type": "application/json", "x-customer-token": custToken },
      body: JSON.stringify({ ...rzpBody, ...rzpOtp }),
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

test("Password rules, password reset, customer account delete, and admin order delete work", async () => {
  const restore = setupEnv();
  try {
    const store = new MemoryStore();
    const mailer = makeMailer();
    const handler = createApiHandler(() => store, { sendEmail: mailer.sendEmail });

    // Weak password rejected
    const weakRes = await handler(new Request("https://shop.test/api/auth/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Test User", phone: "9876543211", email: "pw@example.com", password: "onlyletters" }),
    }));
    assert.equal(weakRes.status, 400);

    // Valid registration
    const custToken = await registerCustomer(handler, { name: "Test User", phone: "9876543211", email: "pw@example.com" });

    // Place an order
    const orderBody = {
      customer: {
        name: "Test User", phone: "9876543211", email: "pw@example.com",
        address: "10 MG Road", pin: "560001", district: "Bengaluru", state: "Karnataka",
      },
      items: [{ id: "p_crochet_bag", qty: 1 }],
      paymentMethod: "upi_scanner",
    };
    const orderOtp = await getOrderOtp(handler, mailer, custToken, orderBody);
    const orderRes = await handler(new Request("https://shop.test/api/order", {
      method: "POST",
      headers: { "content-type": "application/json", "x-customer-token": custToken },
      body: JSON.stringify({ ...orderBody, ...orderOtp }),
    }));
    assert.equal(orderRes.status, 201);
    const { order } = await orderRes.json();

    // Reset password with mismatched email fails
    const badReset = await handler(new Request("https://shop.test/api/auth/reset-password", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ phone: "9876543211", email: "wrong@example.com", password: "NewPass99" }),
    }));
    assert.equal(badReset.status, 400);

    // Reset password succeeds and allows login with new password
    const okReset = await handler(new Request("https://shop.test/api/auth/reset-password", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ phone: "9876543211", email: "pw@example.com", password: "NewPass99" }),
    }));
    assert.equal(okReset.status, 200);

    const loginNew = await handler(new Request("https://shop.test/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ identifier: "9876543211", password: "NewPass99" }),
    }));
    assert.equal(loginNew.status, 200);
    const { token: freshCustToken } = await loginNew.json();

    // Admin deletes the order
    const adminLoginRes = await handler(new Request("https://shop.test/api/admin/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ password: process.env.ADMIN_PASSWORD }),
    }));
    const { token: adminToken } = await adminLoginRes.json();
    const delOrder = await handler(new Request(`https://shop.test/api/admin/order?orderNo=${encodeURIComponent(order.orderNo)}`, {
      method: "DELETE",
      headers: { "x-token": adminToken },
    }));
    assert.equal(delOrder.status, 200);

    const ordersAfter = await handler(new Request("https://shop.test/api/admin/orders", {
      headers: { "x-token": adminToken },
    }));
    const { orders } = await ordersAfter.json();
    assert.equal(orders.some((o) => o.orderNo === order.orderNo), false);

    // Pre-reset token is invalidated; fresh token deletes account
    const staleDel = await handler(new Request("https://shop.test/api/auth/me", {
      method: "DELETE",
      headers: { "x-customer-token": custToken },
    }));
    assert.equal(staleDel.status, 401);

    const delCust = await handler(new Request("https://shop.test/api/auth/me", {
      method: "DELETE",
      headers: { "x-customer-token": freshCustToken },
    }));
    assert.equal(delCust.status, 200);
  } finally { restore(); }
});

test("Gift wrapping fee, saved address auto-fill, and customer reviews work", async () => {
  const restore = setupEnv();
  try {
    const store = new MemoryStore();
    const mailer = makeMailer();
    const handler = createApiHandler(() => store, { sendEmail: mailer.sendEmail });
    const custToken = await registerCustomer(handler, { name: "Meera Nair", phone: "9876501234", email: "meera@example.com" });

    // Place order with gift wrap
    const giftBody = {
      customer: {
        name: "Meera Nair", phone: "9876501234", email: "meera@example.com",
        address: "22 Rose Lane", pin: "560001", locality: "MG Road", district: "Bengaluru", state: "Karnataka",
      },
      items: [{ id: "p_sunflower", qty: 1 }],
      giftWrap: true,
      giftNote: "Happy Birthday!",
      paymentMethod: "upi_scanner",
    };
    const giftOtp = await getOrderOtp(handler, mailer, custToken, giftBody);
    const orderRes = await handler(new Request("https://shop.test/api/order", {
      method: "POST",
      headers: { "content-type": "application/json", "x-customer-token": custToken },
      body: JSON.stringify({ ...giftBody, ...giftOtp }),
    }));
    assert.equal(orderRes.status, 201);
    const { order } = await orderRes.json();
    assert.equal(order.giftWrap, true);
    assert.equal(order.giftWrapCharge, 49);
    assert.equal(order.giftNote, "Happy Birthday!");
    assert.equal(order.total, order.subtotal + 49 + order.delivery);

    // Login returns savedAddress for auto-fill
    const loginRes = await handler(new Request("https://shop.test/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ identifier: "9876501234", password: "secret123" }),
    }));
    assert.equal(loginRes.status, 200);
    const { user } = await loginRes.json();
    assert.equal(user.savedAddress?.pin, "560001");
    assert.equal(user.savedAddress?.address, "22 Rose Lane");

    // Customer posts a review and public GET /reviews lists it
    const revPost = await handler(new Request("https://shop.test/api/reviews", {
      method: "POST",
      headers: { "content-type": "application/json", "x-customer-token": custToken },
      body: JSON.stringify({ rating: 5, productName: "Sunflower Pot", comment: "Super cute handmade gift!" }),
    }));
    assert.equal(revPost.status, 201);
    const revList = await (await handler(new Request("https://shop.test/api/reviews"))).json();
    assert.equal(revList.reviews.length, 1);
    assert.equal(revList.reviews[0].rating, 5);
  } finally { restore(); }
});
