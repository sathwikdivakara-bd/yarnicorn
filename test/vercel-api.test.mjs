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
    const store = new MemoryStore();
    const handler = createApiHandler(() => store);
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

test("admin product CRUD (create, read, update, delete) and settings work end-to-end", async () => {
  const previousPassword = process.env.ADMIN_PASSWORD;
  const previousSecret = process.env.TOKEN_SECRET;
  process.env.ADMIN_PASSWORD = "temporary-test-password";
  process.env.TOKEN_SECRET = "temporary-test-token-secret";

  try {
    const store = new MemoryStore();
    const handler = createApiHandler(() => store);
    const login = await handler(new Request("https://shop.test/api/index?_route=admin/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ password: process.env.ADMIN_PASSWORD }),
    }));
    assert.equal(login.status, 200);
    const { token } = await login.json();
    const authHeaders = { "content-type": "application/json", "x-token": token };

    // Create
    const createRes = await handler(new Request("https://shop.test/api/index?_route=admin/product", {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        name: "Crochet Bunny",
        price: "349",
        stock: "6",
        category: "keychains",
        colors: ["Cream"],
        options: [{ name: "Colour", values: [{ name: "Cream", extraPrice: 0 }] }],
        featured: true,
        images: [],
      }),
    }));
    assert.equal(createRes.status, 201);
    const { product: created } = await createRes.json();
    assert.equal(created.name, "Crochet Bunny");
    assert.equal(created.price, 349);

    // Read
    const listRes = await handler(new Request("https://shop.test/api/index?_route=products"));
    assert.equal(listRes.status, 200);
    const { products: listed } = await listRes.json();
    assert.ok(listed.some((p) => p.id === created.id && p.name === "Crochet Bunny"));

    // Update
    const updateRes = await handler(new Request("https://shop.test/api/index?_route=admin/product", {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        id: created.id,
        name: "Crochet Bunny Deluxe",
        price: "399",
        stock: "4",
        category: "keychains",
        colors: ["Cream"],
        options: [{ name: "Colour", values: [{ name: "Cream", extraPrice: 0 }] }],
        images: [],
      }),
    }));
    assert.equal(updateRes.status, 200);
    const { product: updated } = await updateRes.json();
    assert.equal(updated.name, "Crochet Bunny Deluxe");
    assert.equal(updated.price, 399);

    // Delete
    const delRes = await handler(new Request(`https://shop.test/api/index?_route=admin/product&id=${encodeURIComponent(created.id)}`, {
      method: "DELETE",
      headers: authHeaders,
    }));
    assert.equal(delRes.status, 200);
    const afterDel = await (await handler(new Request("https://shop.test/api/index?_route=products"))).json();
    assert.ok(!afterDel.products.some((p) => p.id === created.id));

    // Stats & Orders & Settings
    const statsRes = await handler(new Request("https://shop.test/api/index?_route=admin/stats", { headers: authHeaders }));
    assert.equal(statsRes.status, 200);
    const ordersRes = await handler(new Request("https://shop.test/api/index?_route=admin/orders", { headers: authHeaders }));
    assert.equal(ordersRes.status, 200);
    const settingsRes = await handler(new Request("https://shop.test/api/index?_route=admin/settings", { headers: authHeaders }));
    assert.equal(settingsRes.status, 200);
  } finally {
    if (previousPassword === undefined) delete process.env.ADMIN_PASSWORD;
    else process.env.ADMIN_PASSWORD = previousPassword;
    if (previousSecret === undefined) delete process.env.TOKEN_SECRET;
    else process.env.TOKEN_SECRET = previousSecret;
  }
});

test("SupabaseStore implements get, setJSON, compareAndSetJSON, list, and delete over PostgREST", async () => {
  const { SupabaseStore } = await import("../lib/supabase-store.mjs");
  const rows = new Map();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    const method = (init.method || "GET").toUpperCase();
    const keyEq = url.searchParams.get("key")?.replace(/^eq\./, "");
    const etagEq = url.searchParams.get("etag")?.replace(/^eq\./, "");
    const likeParam = url.searchParams.get("key")?.replace(/^like\./, "");

    if (method === "GET" && keyEq !== undefined && !url.searchParams.get("key")?.startsWith("like.")) {
      const row = rows.get(keyEq);
      return Response.json(row ? [{ key: keyEq, value: row.value, etag: row.etag }] : []);
    }
    if (method === "GET") {
      const prefix = likeParam ? likeParam.replace(/\*$/, "").replace(/\\([%_\\])/g, "$1") : "";
      const matched = [...rows.keys()].filter((k) => k.startsWith(prefix)).sort().map((key) => ({ key }));
      return Response.json(matched);
    }
    if (method === "POST") {
      const body = JSON.parse(init.body);
      const isUpsert = url.searchParams.get("on_conflict") === "key";
      if (!isUpsert && rows.has(body.key)) {
        return new Response("Conflict", { status: 409 });
      }
      rows.set(body.key, { value: body.value, etag: body.etag });
      return new Response("", { status: 201 });
    }
    if (method === "PATCH") {
      const body = JSON.parse(init.body);
      const existing = rows.get(keyEq);
      if (!existing || existing.etag !== etagEq) return Response.json([]);
      rows.set(keyEq, { value: body.value, etag: body.etag });
      return Response.json([{ key: keyEq }]);
    }
    if (method === "DELETE") {
      rows.delete(keyEq);
      return new Response(null, { status: 204 });
    }
    return new Response("Unexpected", { status: 500 });
  };

  try {
    const store = new SupabaseStore({ url: " https://example.supabase.co/rest/v1/ ", serviceRoleKey: " test-key " });
    assert.equal(store.baseUrl, "https://example.supabase.co");
    assert.equal(store.key, "test-key");
    assert.equal(await store.get("missing", { type: "json" }), null);
    assert.deepEqual(await store.getWithMetadata("products"), { data: null, etag: null });

    assert.equal(await store.compareAndSetJSON("products", null, { products: [1] }), true);
    assert.equal(await store.compareAndSetJSON("products", null, { products: [2] }), false);

    const meta = await store.getWithMetadata("products");
    assert.deepEqual(meta.data, { products: [1] });
    assert.ok(meta.etag);

    assert.equal(await store.compareAndSetJSON("products", "wrong-etag", { products: [3] }), false);
    assert.equal(await store.compareAndSetJSON("products", meta.etag, { products: [3] }), true);
    assert.deepEqual(await store.get("products", { type: "json" }), { products: [3] });

    await store.setJSON("order:YC-1", { orderNo: "YC-1" });
    await store.setJSON("order:YC-2", { orderNo: "YC-2" });
    const listed = await store.list({ prefix: "order:" });
    assert.deepEqual(listed.blobs, [{ key: "order:YC-1" }, { key: "order:YC-2" }]);

    await store.delete("order:YC-1");
    assert.equal(await store.get("order:YC-1", { type: "json" }), null);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
