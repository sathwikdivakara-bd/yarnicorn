import crypto from "node:crypto";

const TABLE = "yarnicorn_kv";
const PAGE_SIZE = 1000;

function escapeLike(value) {
  return String(value).replace(/[\\%_]/g, "\\$&");
}

function newEtag() {
  return crypto.randomBytes(12).toString("hex");
}

/**
 * Key-value store adapter backed by Supabase Postgres (`yarnicorn_kv` table)
 * over the PostgREST API using native `fetch` and zero external dependencies.
 */
export class SupabaseStore {
  constructor({
    url = process.env.SUPABASE_URL || "",
    serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY || "",
  } = {}) {
    const rawUrl = String(url).trim();
    try {
      this.baseUrl = rawUrl ? new URL(rawUrl).origin : "";
    } catch {
      this.baseUrl = rawUrl.replace(/\/+$/, "").replace(/\/rest\/v1.*$/i, "");
    }
    this.key = String(serviceRoleKey).trim();
    if (!this.baseUrl || !this.key) {
      throw new Error("Supabase is not configured. Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.");
    }
  }

  async request(path, { method = "GET", headers = {}, body } = {}) {
    const authHeaders = this.key.startsWith("eyJ")
      ? { apikey: this.key, Authorization: `Bearer ${this.key}` }
      : { apikey: this.key };
    const response = await fetch(`${this.baseUrl}/rest/v1/${path}`, {
      method,
      headers: {
        ...authHeaders,
        ...headers,
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    return response;
  }

  async readRow(key, select = "value") {
    const res = await this.request(
      `${TABLE}?key=eq.${encodeURIComponent(key)}&select=${select}`,
    );
    if (!res.ok) {
      throw new Error(`Supabase read failed (${res.status}) at ${this.baseUrl}/rest/v1/${TABLE}: ${await res.text()}`);
    }
    const rows = await res.json();
    return Array.isArray(rows) && rows.length ? rows[0] : null;
  }

  async get(key, options = {}) {
    const row = await this.readRow(key, "value");
    if (!row) return null;
    return options.type === "json" ? JSON.parse(row.value) : row.value;
  }

  async getWithMetadata(key) {
    const row = await this.readRow(key, "value,etag");
    if (!row) return { data: null, etag: null };
    return { data: JSON.parse(row.value), etag: row.etag };
  }

  async set(key, value) {
    const res = await this.request(`${TABLE}?on_conflict=key`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        Prefer: "resolution=merge-duplicates,return=minimal",
      },
      body: {
        key: String(key),
        value: String(value),
        etag: newEtag(),
        updated_at: new Date().toISOString(),
      },
    });
    if (!res.ok) {
      throw new Error(`Supabase write failed (${res.status}): ${await res.text()}`);
    }
  }

  async setJSON(key, value) {
    await this.set(key, JSON.stringify(value));
  }

  async compareAndSetJSON(key, etag, value) {
    const serialized = JSON.stringify(value);
    const nextEtag = newEtag();
    const now = new Date().toISOString();

    if (!etag) {
      const res = await this.request(TABLE, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          Prefer: "return=minimal",
        },
        body: {
          key: String(key),
          value: serialized,
          etag: nextEtag,
          updated_at: now,
        },
      });
      if (res.status === 409) return false;
      if (!res.ok) {
        throw new Error(`Supabase insert failed (${res.status}): ${await res.text()}`);
      }
      return true;
    }

    const res = await this.request(
      `${TABLE}?key=eq.${encodeURIComponent(key)}&etag=eq.${encodeURIComponent(String(etag))}`,
      {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          Prefer: "return=representation",
        },
        body: {
          value: serialized,
          etag: nextEtag,
          updated_at: now,
        },
      },
    );
    if (!res.ok) {
      throw new Error(`Supabase compareAndSet failed (${res.status}): ${await res.text()}`);
    }
    const rows = await res.json();
    return Array.isArray(rows) && rows.length > 0;
  }

  async delete(key) {
    const res = await this.request(`${TABLE}?key=eq.${encodeURIComponent(key)}`, {
      method: "DELETE",
    });
    if (!res.ok) {
      throw new Error(`Supabase delete failed (${res.status}): ${await res.text()}`);
    }
  }

  async list({ prefix = "" } = {}) {
    const blobs = [];
    const filter = prefix
      ? `&key=like.${encodeURIComponent(`${escapeLike(prefix)}*`)}`
      : "";
    let offset = 0;
    while (true) {
      const res = await this.request(
        `${TABLE}?select=key${filter}&order=key.asc&limit=${PAGE_SIZE}&offset=${offset}`,
      );
      if (!res.ok) {
        throw new Error(`Supabase list failed (${res.status}): ${await res.text()}`);
      }
      const rows = await res.json();
      if (!Array.isArray(rows) || !rows.length) break;
      for (const row of rows) blobs.push({ key: row.key });
      if (rows.length < PAGE_SIZE) break;
      offset += PAGE_SIZE;
    }
    return { blobs };
  }
}
