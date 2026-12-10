import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createOtpChallenge, verifyOtpChallenge } from "../lib/otp.mjs";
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

test("Strict OTP purpose isolation across register, reset_password, and order", () => {
  const secret = "purpose-isolation-secret";
  const now = 1_700_000_000_000;
  const otp = "246810";

  const regToken = createOtpChallenge({ email: "u@example.com", purpose: "register", otp, now, secret });
  const resetToken = createOtpChallenge({ email: "u@example.com", purpose: "reset_password", otp, now, secret });
  const orderToken = createOtpChallenge({ email: "u@example.com", purpose: "order", otp, cartHash: "abc", now, secret });

  assert.equal(verifyOtpChallenge({ challengeToken: regToken, email: "u@example.com", purpose: "register", otp, now: now + 1000, secret }).ok, true);
  assert.equal(verifyOtpChallenge({ challengeToken: regToken, email: "u@example.com", purpose: "reset_password", otp, now: now + 1000, secret }).ok, false);
  assert.equal(verifyOtpChallenge({ challengeToken: regToken, email: "u@example.com", purpose: "order", otp, cartHash: "abc", now: now + 1000, secret }).ok, false);

  assert.equal(verifyOtpChallenge({ challengeToken: resetToken, email: "u@example.com", purpose: "register", otp, now: now + 1000, secret }).ok, false);
  assert.equal(verifyOtpChallenge({ challengeToken: resetToken, email: "u@example.com", purpose: "order", otp, cartHash: "abc", now: now + 1000, secret }).ok, false);

  assert.equal(verifyOtpChallenge({ challengeToken: orderToken, email: "u@example.com", purpose: "register", otp, now: now + 1000, secret }).ok, false);
  assert.equal(verifyOtpChallenge({ challengeToken: orderToken, email: "u@example.com", purpose: "reset_password", otp, now: now + 1000, secret }).ok, false);
});

test("Register (OTP verified), Login (Email + Password), Forgot Password (OTP verified), and old token invalidation", async () => {
  const prevSecret = process.env.TOKEN_SECRET;
  process.env.TOKEN_SECRET = "auth-e2e-test-secret";
  const sentEmails = [];

  try {
    const store = new MemoryStore();
    const handler = createApiHandler(() => store, {
      emailConfigured: () => true,
      sendEmail: async (msg) => {
        sentEmails.push(msg);
        return { id: `mail_${sentEmails.length}` };
      },
    });

    // 1. Login rejected for unregistered email (404 USER_NOT_REGISTERED)
    const unregLogin = await handler(new Request("https://shop.test/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "newuser@example.com", password: "Password123" }),
    }));
    assert.equal(unregLogin.status, 404);
    assert.equal((await unregLogin.json()).code, "USER_NOT_REGISTERED");

    // 2. Forgot password rejected for unregistered email (404 USER_NOT_REGISTERED)
    const unregForgot = await handler(new Request("https://shop.test/api/auth/forgot-password/request-otp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "newuser@example.com" }),
    }));
    assert.equal(unregForgot.status, 404);
    assert.equal((await unregForgot.json()).code, "USER_NOT_REGISTERED");

    // 3. Register step 1: request OTP
    const regReq = await handler(new Request("https://shop.test/api/auth/register/request-otp", {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "10.0.1.1" },
      body: JSON.stringify({
        name: "Priya Rao",
        email: "Priya@Example.com",
        phone: "9876543210",
        password: "Password123",
      }),
    }));
    assert.equal(regReq.status, 200);
    const { challengeToken: regChallenge } = await regReq.json();
    const regOtp = sentEmails.at(-1).text.match(/(\d{6})/)[1];

    // 4. Register step 2: wrong OTP rejected
    const badRegVerify = await handler(new Request("https://shop.test/api/auth/register/verify", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "Priya Rao",
        email: "priya@example.com",
        phone: "9876543210",
        password: "Password123",
        otp: "000000",
        challengeToken: regChallenge,
      }),
    }));
    assert.equal(badRegVerify.status, 400);

    // 5. Register step 2: valid OTP creates salted scrypt account
    const okRegVerify = await handler(new Request("https://shop.test/api/auth/register/verify", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "Priya Rao",
        email: "priya@example.com",
        phone: "9876543210",
        password: "Password123",
        otp: regOtp,
        challengeToken: regChallenge,
      }),
    }));
    assert.equal(okRegVerify.status, 201);
    const regData = await okRegVerify.json();
    assert.ok(regData.customerToken);
    const oldToken = regData.customerToken;

    const savedKey = `customer_account:${createHash("sha256").update("priya@example.com").digest("hex")}`;
    const storedBefore = await store.get(savedKey, { type: "json" });
    assert.equal(storedBefore.emailVerified, true);
    assert.ok(storedBefore.salt && storedBefore.salt.length === 32);
    assert.ok(storedBefore.passwordHash.startsWith(`${storedBefore.salt}:`));

    // 6. Duplicate registration returns 409 Conflict
    const dupReg = await handler(new Request("https://shop.test/api/auth/register/request-otp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "Priya Rao",
        email: "priya@example.com",
        phone: "9876543219",
        password: "Password123",
      }),
    }));
    assert.equal(dupReg.status, 409);

    // 7. Wrong password rejected with 401; correct password succeeds
    const badLogin = await handler(new Request("https://shop.test/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "priya@example.com", password: "WrongPassword1" }),
    }));
    assert.equal(badLogin.status, 401);

    const goodLogin = await handler(new Request("https://shop.test/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "priya@example.com", password: "Password123" }),
    }));
    assert.equal(goodLogin.status, 200);

    // 8. Forgot password step 1: request reset OTP
    const forgotReq = await handler(new Request("https://shop.test/api/auth/forgot-password/request-otp", {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "10.0.1.2" },
      body: JSON.stringify({ email: "priya@example.com" }),
    }));
    assert.equal(forgotReq.status, 200);
    const { challengeToken: resetChallenge } = await forgotReq.json();
    const resetOtp = sentEmails.at(-1).text.match(/(\d{6})/)[1];

    // Cross-purpose rejection: cannot use regChallenge for forgot-password reset
    const crossUse = await handler(new Request("https://shop.test/api/auth/forgot-password/reset", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: "priya@example.com",
        otp: regOtp,
        challengeToken: regChallenge,
        newPassword: "NewPassword99",
      }),
    }));
    assert.equal(crossUse.status, 400);

    // Wrong reset OTP rejected
    const badReset = await handler(new Request("https://shop.test/api/auth/forgot-password/reset", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: "priya@example.com",
        otp: "111111",
        challengeToken: resetChallenge,
        newPassword: "NewPassword99",
      }),
    }));
    assert.equal(badReset.status, 400);

    // 9. Valid reset updates salt + passwordHash + passwordUpdatedAt and returns fresh token
    const okReset = await handler(new Request("https://shop.test/api/auth/forgot-password/reset", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: "priya@example.com",
        otp: resetOtp,
        challengeToken: resetChallenge,
        newPassword: "NewPassword99",
      }),
    }));
    assert.equal(okReset.status, 200);
    const { customerToken: newToken } = await okReset.json();
    assert.ok(newToken);

    const storedAfter = await store.get(savedKey, { type: "json" });
    assert.notEqual(storedAfter.salt, storedBefore.salt);
    assert.notEqual(storedAfter.passwordHash, storedBefore.passwordHash);
    assert.ok(storedAfter.passwordUpdatedAt > storedBefore.passwordUpdatedAt);

    // 10. Old password fails, new password succeeds
    const oldPwLogin = await handler(new Request("https://shop.test/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "priya@example.com", password: "Password123" }),
    }));
    assert.equal(oldPwLogin.status, 401);

    const newPwLogin = await handler(new Request("https://shop.test/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "priya@example.com", password: "NewPassword99" }),
    }));
    assert.equal(newPwLogin.status, 200);

    // 11. Old customerToken issued before passwordUpdatedAt is rejected (401); new token succeeds
    const staleOrderOtp = await handler(new Request("https://shop.test/api/orders/request-otp", {
      method: "POST",
      headers: { "content-type": "application/json", Authorization: `Bearer ${oldToken}` },
      body: JSON.stringify({ items: [{ id: "p_sunflower", qty: 1 }], paymentMethod: "cod" }),
    }));
    assert.equal(staleOrderOtp.status, 401);

    const freshOrderOtp = await handler(new Request("https://shop.test/api/orders/request-otp", {
      method: "POST",
      headers: { "content-type": "application/json", Authorization: `Bearer ${newToken}` },
      body: JSON.stringify({ items: [{ id: "p_sunflower", qty: 1 }], paymentMethod: "cod" }),
    }));
    assert.equal(freshOrderOtp.status, 200);
  } finally {
    if (prevSecret === undefined) delete process.env.TOKEN_SECRET;
    else process.env.TOKEN_SECRET = prevSecret;
  }
});
