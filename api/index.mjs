// Vercel Function entry: serves every request that is not a static file in `public/`.
// Preview deployments have no fixed domain, so APP_URL falls back to the branch / deployment URL.
// It must be set before the app bundle loads, because packages/env reads it at import time.
if (!process.env.APP_URL) {
  const host =
    process.env.VERCEL_ENV === 'production'
      ? process.env.VERCEL_PROJECT_PRODUCTION_URL
      : process.env.VERCEL_BRANCH_URL || process.env.VERCEL_URL;
  if (host) process.env.APP_URL = `https://${host}`;
}

const { default: app } = await import('../apps/server/dist/vercel.js');

export default app;
