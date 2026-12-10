import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import {
  createOrderTrackToken,
  renderOrderTrackingEmail,
  sanitizeTrackingUrl,
  verifyOrderTrackToken,
} from "../lib/email.mjs";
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

test("sanitizeTrackingUrl allows http/https and rejects javascript:, data:, and malformed URLs", () => {
  assert.equal(sanitizeTrackingUrl(""), "");
  assert.equal(sanitizeTrackingUrl("  https://www.dtdc.in/tracking.asp?id=123  "), "https://www.dtdc.in/tracking.asp?id=123");
  assert.equal(sanitizeTrackingUrl("http://example.com/track"), "http://example.com/track");

  for (const badUrl of ["javascript:alert(1)", "JAVASCRIPT:void(0)", "data:text/html,hi", "ftp://example.com/file", "not-a-url"]) {
    assert.throws(() => sanitizeTrackingUrl(badUrl), (err) => err.status === 400);
  }
});

test("createOrderTrackToken and verifyOrderTrackToken validate orderId, email, and signature", () => {
  const secret = "tracking-secret-test";
  const token = createOrderTrackToken("YC-261210-ABC123", "Buyer@Example.com", secret);

  assert.equal(verifyOrderTrackToken(token, "YC-261210-ABC123", "buyer@example.com", secret), true);
  assert.equal(verifyOrderTrackToken(token, "YC-261210-OTHER", "buyer@example.com", secret), false);
  assert.equal(verifyOrderTrackToken(token, "YC-261210-ABC123", "other@example.com", secret), false);
  assert.equal(verifyOrderTrackToken(token + "x", "YC-261210-ABC123", "buyer@example.com", secret), false);
});

test("renderOrderTrackingEmail generates branded HTML for all 4 stages including courier details and delivery code", () => {
  const baseOrder = {
    orderNo: "YC-261210-TEST01",
    createdAt: "2026-12-10T08:00:00.000Z",
    customer: {
      name: "Ananya",
      phone: "9876543210",
      email: "ananya@example.com",
      address: "12 MG Road",
      locality: "Indiranagar",
      district: "Bengaluru",
      state: "Karnataka",
      pin: "560038",
    },
    items: [{ name: "Sunflower Bloom", qty: 2, price: 199, options: { Colour: "Yellow" } }],
    subtotal: 398,
    delivery: 60,
    total: 458,
    deliveryCode: "654321",
    statusHistory: [{ status: "Order Placed", updatedAt: "2026-12-10T08:00:00.000Z", note: "Order placed" }],
  };

  // 1. Order Placed
  const placed = renderOrderTrackingEmail({
    order: { ...baseOrder, orderStatus: "Order Placed" },
    siteUrl: "https://yarnicorn.vercel.app",
    trackToken: "tok123",
  });
  assert.match(placed.subject, /Order Confirmed: #YC-261210-TEST01/);
  assert.match(placed.html, /Order Placed/);
  assert.match(placed.html, /Track Order Live/);
  assert.match(placed.html, /\?track=YC-261210-TEST01&amp;t=tok123/);

  // 2. Shipped with courier details
  const shipped = renderOrderTrackingEmail({
    order: {
      ...baseOrder,
      orderStatus: "Shipped",
      shipment: {
        courierName: "DTDC",
        trackingNumber: "D12345678",
        trackingUrl: "https://www.dtdc.in/track/D12345678",
        shippedAt: "2026-12-11T10:00:00.000Z",
      },
      statusHistory: [
        ...baseOrder.statusHistory,
        { status: "Shipped", updatedAt: "2026-12-11T10:00:00.000Z", note: "Shipped via DTDC" },
      ],
    },
    siteUrl: "https://yarnicorn.vercel.app",
    trackToken: "tok123",
  });
  assert.match(shipped.subject, /Shipped via DTDC: Order #YC-261210-TEST01/);
  assert.match(shipped.html, /DTDC/);
  assert.match(shipped.html, /D12345678/);
  assert.match(shipped.html, /https:\/\/www\.dtdc\.in\/track\/D12345678/);
  assert.match(shipped.html, /Track Package on Courier Site/);

  // 3. Out for Delivery highlights 6-digit delivery code
  const ofd = renderOrderTrackingEmail({
    order: { ...baseOrder, orderStatus: "Out for Delivery" },
    siteUrl: "https://yarnicorn.vercel.app",
    trackToken: "tok123",
  });
  assert.match(ofd.subject, /Out for Delivery: Order #YC-261210-TEST01/);
  assert.match(ofd.html, /654321/);
  assert.match(ofd.html, /Share this code with the delivery partner/);

  // 4. Delivered
  const delivered = renderOrderTrackingEmail({
    order: { ...baseOrder, orderStatus: "Delivered" },
    siteUrl: "https://yarnicorn.vercel.app",
    trackToken: "tok123",
  });
  assert.match(delivered.subject, /Delivered: Order #YC-261210-TEST01/);
  assert.match(delivered.html, /has been delivered/);
});

test("PATCH /api/admin/orders/:id updates shipment, statusHistory, sends tracking emails, rejects bad URL, and GET /api/orders/track verifies token", async () => {
  const prevSecret = process.env.TOKEN_SECRET;
  const prevPw = process.env.ADMIN_PASSWORD;
  process.env.TOKEN_SECRET = "tracking-e2e-secret";
  process.env.ADMIN_PASSWORD = "admin-pass-123";
  const sentEmails = [];

  try {
    const store = new MemoryStore();
    const handler = createApiHandler(() => store, {
      emailConfigured: () => true,
      sendEmail: async (msg) => {
        sentEmails.push(msg);
        return { id: `m_${sentEmails.length}` };
      },
    });

    // Login customer via OTP
    const reqOtp = await handler(new Request("https://shop.test/api/auth/request-otp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "tracker@example.com" }),
    }));
    const { challengeToken } = await reqOtp.json();
    const loginOtp = sentEmails.at(-1).text.match(/(\d{6})/)[1];
    const verifyRes = await handler(new Request("https://shop.test/api/auth/verify-otp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "tracker@example.com", otp: loginOtp, challengeToken }),
    }));
    const { customerToken } = await verifyRes.json();

    // Request order OTP & place order
    const orderOtpReq = await handler(new Request("https://shop.test/api/orders/request-otp", {
      method: "POST",
      headers: { "content-type": "application/json", Authorization: `Bearer ${customerToken}` },
      body: JSON.stringify({ items: [{ id: "p_sunflower", qty: 1 }], paymentMethod: "cod" }),
    }));
    const { orderChallengeToken } = await orderOtpReq.json();
    const orderOtp = sentEmails.at(-1).text.match(/(\d{6})/)[1];

    const placeRes = await handler(new Request("https://shop.test/api/orders", {
      method: "POST",
      headers: { "content-type": "application/json", Authorization: `Bearer ${customerToken}` },
      body: JSON.stringify({
        otp: orderOtp,
        orderChallengeToken,
        customer: {
          name: "Tracker Buyer",
          phone: "9876543210",
          address: "12 MG Road, Bengaluru",
          pin: "560001",
          district: "Bengaluru",
          state: "Karnataka",
        },
        items: [{ id: "p_sunflower", qty: 1 }],
        paymentMethod: "cod",
      }),
    }));
    assert.equal(placeRes.status, 201);
    const { order } = await placeRes.json();
    assert.match(sentEmails.at(-1).subject, /Order Confirmed/);

    // Admin login
    const adminLogin = await handler(new Request("https://shop.test/api/admin/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ password: process.env.ADMIN_PASSWORD }),
    }));
    const { token: adminToken } = await adminLogin.json();

    // Reject javascript: trackingUrl with 400
    const badShip = await handler(new Request(`https://shop.test/api/admin/orders/${encodeURIComponent(order.orderNo)}`, {
      method: "PATCH",
      headers: { "content-type": "application/json", "x-token": adminToken },
      body: JSON.stringify({
        status: "Shipped",
        courierName: "DTDC",
        trackingNumber: "AWB999",
        trackingUrl: "javascript:alert(1)",
      }),
    }));
    assert.equal(badShip.status, 400);

    // Valid Shipped update sends email and updates statusHistory + shipment
    const shipRes = await handler(new Request(`https://shop.test/api/admin/orders/${encodeURIComponent(order.orderNo)}`, {
      method: "PATCH",
      headers: { "content-type": "application/json", "x-token": adminToken },
      body: JSON.stringify({
        status: "Shipped",
        courierName: "Delhivery",
        trackingNumber: "DLV778899",
        trackingUrl: "https://www.delhivery.com/track/package/DLV778899",
      }),
    }));
    assert.equal(shipRes.status, 200);
    const { order: shippedOrder } = await shipRes.json();
    assert.equal(shippedOrder.shipment.courierName, "Delhivery");
    assert.equal(shippedOrder.shipment.trackingNumber, "DLV778899");
    assert.equal(shippedOrder.lastTrackingEmailStatus, "Shipped");
    assert.ok(shippedOrder.lastTrackingEmailSentAt);
    assert.equal(shippedOrder.statusHistory.length, 2);
    assert.match(sentEmails.at(-1).subject, /Shipped via Delhivery/);

    // Signed deep-link tracking endpoint GET /api/orders/track
    const trackToken = createOrderTrackToken(order.orderNo, "tracker@example.com", process.env.TOKEN_SECRET);
    const trackRes = await handler(new Request(`https://shop.test/api/orders/track?orderId=${encodeURIComponent(order.orderNo)}&t=${encodeURIComponent(trackToken)}`));
    assert.equal(trackRes.status, 200);
    const tracked = (await trackRes.json()).order;
    assert.equal(tracked.status, "Shipped");
    assert.equal(tracked.shipment.courierName, "Delhivery");
    assert.equal(tracked.statusHistory.length, 2);

    // Tampered token rejected with 404
    const badTrack = await handler(new Request(`https://shop.test/api/orders/track?orderId=${encodeURIComponent(order.orderNo)}&t=badtoken`));
    assert.equal(badTrack.status, 404);
  } finally {
    if (prevSecret === undefined) delete process.env.TOKEN_SECRET;
    else process.env.TOKEN_SECRET = prevSecret;
    if (prevPw === undefined) delete process.env.ADMIN_PASSWORD;
    else process.env.ADMIN_PASSWORD = prevPw;
  }
});
