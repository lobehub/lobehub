import type { MiddlewareHandler } from 'hono';

const LANDING_SITEMAP_URL = 'https://lobehub.com/sitemap.xml';

interface RedirectRule {
  destination: string;
  permanent: boolean;
  source: string;
}

interface HeaderRule {
  headers: Record<string, string>;
  source: RegExp;
}

const IMMUTABLE = 'public, max-age=31536000, immutable';
const IMMUTABLE_EVERYWHERE = {
  'Cache-Control': IMMUTABLE,
  'CDN-Cache-Control': IMMUTABLE,
  'Vercel-CDN-Cache-Control': IMMUTABLE,
};
const IMMUTABLE_BROWSER_AND_CDN = { 'Cache-Control': IMMUTABLE, 'CDN-Cache-Control': IMMUTABLE };
const IMAGE = '(png|jpe?g|gif|svg|ico|webp)';

export const REDIRECTS: RedirectRule[] = [
  { destination: LANDING_SITEMAP_URL, permanent: true, source: '/sitemap.xml' },
  { destination: LANDING_SITEMAP_URL, permanent: true, source: '/sitemap-0.xml' },
  { destination: LANDING_SITEMAP_URL, permanent: true, source: '/sitemap-index.xml' },
  { destination: LANDING_SITEMAP_URL, permanent: true, source: '/sitemap/:path*' },
  { destination: '/manifest.webmanifest', permanent: true, source: '/manifest.json' },
  { destination: '/marketplace/agent', permanent: true, source: '/community/assistants' },
  { destination: '/marketplace/mcp', permanent: true, source: '/community/plugins' },
  { destination: '/marketplace/model', permanent: true, source: '/community/models' },
  { destination: '/marketplace/provider', permanent: true, source: '/community/providers' },
  { destination: '/marketplace', permanent: true, source: '/community' },
  { destination: '/marketplace/:path*', permanent: true, source: '/community/:path*' },
  { destination: '/marketplace', permanent: true, source: '/discover' },
  { destination: '/marketplace/:path*', permanent: true, source: '/discover/:path*' },
  { destination: '/files', permanent: false, source: '/repos' },
  { destination: '/', permanent: true, source: '/chat' },
  { destination: '/signin', permanent: true, source: '/login' },
];

const headerRules = (env: Record<string, string | undefined>): HeaderRule[] => [
  { headers: { 'x-robots-tag': 'all' }, source: /^\/.*$/ },
  ...(env.ENABLED_CSP === '1'
    ? [
        {
          headers: {
            'Content-Security-Policy': "frame-ancestors 'none';",
            'X-Frame-Options': 'DENY',
          },
          source: /^\/(?!artboard-files\/).*$/,
        },
      ]
    : []),
  { headers: { 'x-robots-tag': 'noindex, nofollow' }, source: /^\/agent(\/.*)?$/ },
  { headers: { 'Cache-Control': IMMUTABLE }, source: new RegExp(`^/app-icons/.*\\.${IMAGE}$`) },
  { headers: IMMUTABLE_EVERYWHERE, source: new RegExp(`^/static/app-images/.*\\.${IMAGE}$`) },
  {
    headers: IMMUTABLE_EVERYWHERE,
    source: /^\/videos\/.*\.(mp4|webm|ogg|avi|mov|wmv|flv|mkv)$/,
  },
  { headers: IMMUTABLE_EVERYWHERE, source: new RegExp(`^/screenshots/.*\\.${IMAGE}$`) },
  { headers: IMMUTABLE_EVERYWHERE, source: new RegExp(`^/og/.*\\.${IMAGE}$`) },
  { headers: IMMUTABLE_BROWSER_AND_CDN, source: /^\/favicon\.ico$/ },
  { headers: IMMUTABLE_BROWSER_AND_CDN, source: /^\/favicon-32x32\.ico$/ },
  { headers: IMMUTABLE_BROWSER_AND_CDN, source: /^\/apple-touch-icon\.png$/ },
  {
    headers: { 'Cache-Control': 'public, max-age=3600', 'Content-Type': 'application/json' },
    source: /^\/\.well-known\/(apple-app-site-association|assetlinks\.json)$/,
  },
  {
    headers: { 'Content-Type': 'application/json' },
    source: /^\/\.well-known\/mcp-webhook-receiver\.json$/,
  },
];

const CSP = 'Content-Security-Policy';

const withFrameAncestors = (policy: string, framing: string) =>
  /(^|;)\s*frame-ancestors\b/i.test(policy)
    ? policy
    : `${policy.trim().replace(/;$/, '')}; ${framing}`;

const matchRedirect = (pathname: string) => {
  for (const rule of REDIRECTS) {
    if (rule.source.endsWith('/:path*')) {
      const base = rule.source.slice(0, -'/:path*'.length);
      if (pathname === base || pathname.startsWith(`${base}/`)) {
        const rest = pathname.slice(base.length).replace(/^\//, '');
        return {
          destination: rule.destination.replace('/:path*', rest ? `/${rest}` : ''),
          permanent: rule.permanent,
        };
      }
    } else if (pathname === rule.source) {
      return { destination: rule.destination, permanent: rule.permanent };
    }
  }
};

export const siteRules =
  (env: Record<string, string | undefined> = process.env): MiddlewareHandler =>
  async (c, next) => {
    const url = new URL(c.req.url);
    const redirect = matchRedirect(url.pathname);
    if (redirect) {
      const location = /^https?:\/\//.test(redirect.destination)
        ? redirect.destination
        : `${redirect.destination}${url.search}`;
      return c.redirect(location, redirect.permanent ? 308 : 307);
    }

    await next();

    const matched = headerRules(env).filter((rule) => rule.source.test(url.pathname));
    if (matched.length === 0) return;

    const headers = new Headers(c.res.headers);
    for (const rule of matched) {
      for (const [key, value] of Object.entries(rule.headers)) {
        const handlerPolicy = key === CSP ? headers.get(CSP) : null;
        headers.set(key, handlerPolicy ? withFrameAncestors(handlerPolicy, value) : value);
      }
    }
    const policy = headers.get(CSP);
    c.res = new Response(c.res.body, {
      headers,
      status: c.res.status,
      statusText: c.res.statusText,
    });
    // Hono's `c.res` setter copies the handler's own headers back over these, so the merged
    // policy has to be written after the assignment.
    if (policy) c.res.headers.set(CSP, policy);
  };
