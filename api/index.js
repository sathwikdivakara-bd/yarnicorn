import { createApiHandler } from "../netlify/functions/api.mjs";
import { SupabaseStore } from "../lib/supabase-store.mjs";

const hasSupabaseCredentials = () => !!(process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY);
const hasBlobCredentials = () => !!process.env.BLOB_READ_WRITE_TOKEN
  || !!process.env.ADMIN_READ_WRITE_TOKEN
  || !!(process.env.BLOB_STORE_ID && process.env.VERCEL_OIDC_TOKEN);

const handleApi = createApiHandler(async () => {
  if (hasSupabaseCredentials()) return new SupabaseStore();
  const { VercelBlobStore } = await import("../lib/vercel-blob-store.mjs");
  return new VercelBlobStore();
});

export default {
  fetch(request) {
    if (!hasSupabaseCredentials() && !hasBlobCredentials()) {
      return Response.json(
        { error: "Storage is not configured. Connect Supabase or Vercel Blob (Vercel Blob is not configured)." },
        { status: 500, headers: { "cache-control": "no-store" } },
      );
    }
    return handleApi(request);
  },
};
