import assert from "node:assert/strict";
import { createHash } from "node:crypto";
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

class StaleProductsReadStore extends MemoryStore {
  constructor() {
    super();
    this.staleProducts = JSON.stringify({
      revision: "initial",
      products: [{
        id: "p_existing", name: "Existing", price: 100, stock: 5, category: "bags",
        colors: ["Cream"], images: [], imageVer: 0,
      }],
    });
    this.values.set("products", this.staleProducts);
  }

  async getWithMetadata(key) {
    if (key === "products") {
      return {
        data: JSON.parse(this.staleProducts),
        etag: createHash("sha256").update(this.staleProducts).digest("hex"),
      };
    }
    return super.getWithMetadata(key);
  }

  async compareAndSetJSON(key, etag, value) {
    const current = this.values.get(key);
    if (key !== "products" || !current || etag !== createHash("sha256").update(current).digest("hex")) return false;
    this.values.set(key, JSON.stringify(value));
    return true;
  }
}

test("shared API dispatches Vercel rewrite routes to login and products", async () => {
  const previousPassword = process.env.ADMIN_PASSWORD;
  const previousSecret = process.env.TOKEN_SECRET;
  process.env.ADMIN_PASSWORD = "temporary-test-password";
  process.env.TOKEN_SECRET = "temporary-test-token-secret";

  try {
    const handler = createApiHandler(() => new MemoryStore());
    const login = await handler(new Request("https://shop.test/api/index?_route=admin/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ password: process.env.ADMIN_PASSWORD }),
    }));
    assert.equal(login.status, 200);
    assert.ok((await login.json()).token);

    const products = await handler(new Request("https://shop.test/api/index?_route=products"));
    const data = await products.json();
    assert.equal(products.status, 200);
    assert.equal(data.products.length, 3);
    assert.ok(data.categories.length > 0);
  } finally {
    if (previousPassword === undefined) delete process.env.ADMIN_PASSWORD;
    else process.env.ADMIN_PASSWORD = previousPassword;
    if (previousSecret === undefined) delete process.env.TOKEN_SECRET;
    else process.env.TOKEN_SECRET = previousSecret;
  }
});

test("product save trusts a successful conditional write when reads lag", async () => {
  const previousPassword = process.env.ADMIN_PASSWORD;
  const previousSecret = process.env.TOKEN_SECRET;
  process.env.ADMIN_PASSWORD = "temporary-test-password";
  process.env.TOKEN_SECRET = "temporary-test-token-secret";

  try {
    const store = new StaleProductsReadStore();
    const handler = createApiHandler(() => store);
    const login = await handler(new Request("https://shop.test/api/index?_route=admin/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ password: process.env.ADMIN_PASSWORD }),
    }));
    const { token } = await login.json();
    const save = await handler(new Request("https://shop.test/api/index?_route=admin/product", {
      method: "POST",
      headers: { "content-type": "application/json", "x-token": token },
      body: JSON.stringify({ name: "New pouch", price: 250, stock: 2, category: "bags", images: [] }),
    }));
    assert.equal(save.status, 201);
    assert.equal(JSON.parse(store.values.get("products")).products.length, 2);
  } finally {
    if (previousPassword === undefined) delete process.env.ADMIN_PASSWORD;
    else process.env.ADMIN_PASSWORD = previousPassword;
    if (previousSecret === undefined) delete process.env.TOKEN_SECRET;
    else process.env.TOKEN_SECRET = previousSecret;
  }
});

test("Vercel entrypoint explains when Blob storage is not connected", async () => {
  const previousToken = process.env.BLOB_READ_WRITE_TOKEN;
  const previousAdminToken = process.env.ADMIN_READ_WRITE_TOKEN;
  const previousStoreId = process.env.BLOB_STORE_ID;
  const previousOidcToken = process.env.VERCEL_OIDC_TOKEN;
  delete process.env.BLOB_READ_WRITE_TOKEN;
  delete process.env.ADMIN_READ_WRITE_TOKEN;
  delete process.env.BLOB_STORE_ID;
  delete process.env.VERCEL_OIDC_TOKEN;

  try {
    const { default: api } = await import("../api/index.js");
    const response = await api.fetch(new Request("https://shop.test/api/index?_route=admin/login"));
    const data = await response.json();
    assert.equal(response.status, 500);
    assert.match(data.error, /Vercel Blob is not configured/);
  } finally {
    if (previousToken === undefined) delete process.env.BLOB_READ_WRITE_TOKEN;
    else process.env.BLOB_READ_WRITE_TOKEN = previousToken;
    if (previousAdminToken === undefined) delete process.env.ADMIN_READ_WRITE_TOKEN;
    else process.env.ADMIN_READ_WRITE_TOKEN = previousAdminToken;
    if (previousStoreId === undefined) delete process.env.BLOB_STORE_ID;
    else process.env.BLOB_STORE_ID = previousStoreId;
    if (previousOidcToken === undefined) delete process.env.VERCEL_OIDC_TOKEN;
    else process.env.VERCEL_OIDC_TOKEN = previousOidcToken;
  }
});
