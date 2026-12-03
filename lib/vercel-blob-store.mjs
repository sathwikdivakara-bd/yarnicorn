import { BlobPreconditionFailedError, del, get, list, put } from "@vercel/blob";

const ROOT = "yarnicorn/";
// Vercel allows a custom environment-variable prefix per Blob store. The
// existing production store uses the "ADMIN_" prefix.
const READ_WRITE_TOKEN = process.env.ADMIN_READ_WRITE_TOKEN || process.env.BLOB_READ_WRITE_TOKEN;

function blobOptions(options) {
  return READ_WRITE_TOKEN ? { ...options, token: READ_WRITE_TOKEN } : options;
}

function blobPath(key) {
  return `${ROOT}${String(key).replace(/:/g, "/")}`;
}

function keyFromPath(pathname) {
  if (!pathname.startsWith(ROOT)) return null;
  return pathname.slice(ROOT.length).replace(/\//g, ":");
}

async function readBlob(key) {
  const result = await get(blobPath(key), blobOptions({ access: "private", useCache: false }));
  if (!result || result.statusCode !== 200 || !result.stream) return null;
  const etag = result.blob?.etag ? result.blob.etag.replace(/^W\//i, "") : null;
  return {
    text: await new Response(result.stream).text(),
    etag,
  };
}

function decodeValue(text, type) {
  return type === "json" ? JSON.parse(text) : text;
}

export class VercelBlobStore {
  async get(key, options = {}) {
    const result = await readBlob(key);
    return result ? decodeValue(result.text, options.type) : null;
  }

  async getWithMetadata(key) {
    const result = await readBlob(key);
    return result ? { data: JSON.parse(result.text), etag: result.etag } : { data: null, etag: null };
  }

  async set(key, value) {
    await put(blobPath(key), String(value), blobOptions({
      access: "private",
      addRandomSuffix: false,
      allowOverwrite: true,
      cacheControlMaxAge: 60,
      contentType: "text/plain; charset=utf-8",
    }));
  }

  async setJSON(key, value) {
    await put(blobPath(key), JSON.stringify(value), blobOptions({
      access: "private",
      addRandomSuffix: false,
      allowOverwrite: true,
      cacheControlMaxAge: 60,
      contentType: "application/json",
    }));
  }

  async compareAndSetJSON(key, etag, value) {
    const strongEtag = etag ? String(etag).replace(/^W\//i, "") : "";
    try {
      await put(blobPath(key), JSON.stringify(value), blobOptions({
        access: "private",
        addRandomSuffix: false,
        allowOverwrite: !!strongEtag,
        cacheControlMaxAge: 60,
        contentType: "application/json",
        ...(strongEtag ? { ifMatch: strongEtag } : {}),
      }));
      return true;
    } catch (error) {
      if (error instanceof BlobPreconditionFailedError) return false;
      throw error;
    }
  }

  async delete(key) {
    await del(blobPath(key), blobOptions({}));
  }

  async list({ prefix = "" } = {}) {
    const blobs = [];
    let cursor;
    let hasMore = true;
    while (hasMore) {
      const page = await list(blobOptions({
        prefix: blobPath(prefix),
        ...(cursor ? { cursor } : {}),
        limit: 1000,
        mode: "expanded",
      }));
      for (const blob of page.blobs) {
        const key = keyFromPath(blob.pathname);
        if (key !== null) blobs.push({ key });
      }
      cursor = page.cursor;
      hasMore = page.hasMore;
    }
    return { blobs };
  }
}
