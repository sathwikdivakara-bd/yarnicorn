import { createApiHandler } from "../netlify/functions/api.mjs";

const handleApi = createApiHandler(async () => {
  const { VercelBlobStore } = await import("../lib/vercel-blob-store.mjs");
  return new VercelBlobStore();
});
const hasBlobCredentials = () => !!process.env.BLOB_READ_WRITE_TOKEN
  || !!process.env.ADMIN_READ_WRITE_TOKEN
  || !!(process.env.BLOB_STORE_ID && process.env.VERCEL_OIDC_TOKEN);

export default {
  fetch(request) {
    if (!hasBlobCredentials()) {
      return Response.json(
        { error: "Vercel Blob is not configured. Connect a private Blob store to this project." },
        { status: 500, headers: { "cache-control": "no-store" } },
      );
    }
    return handleApi(request);
  },
};
