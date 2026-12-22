import { BRANDING_LOGO_URL, BRANDING_NAME } from '@lobechat/business-const';
import { kebabCase } from 'es-toolkit/compat';
import { Hono } from 'hono';

import { manifestModule } from '@/libs/metadata/manifest';
import { getCanonicalUrl } from '@/server/utils/url';

interface RobotsRule {
  allow?: string[];
  disallow?: string[];
  userAgent: string | string[];
}

const ROBOTS_RULES: RobotsRule[] = [
  { allow: ['/marketplace/*'], userAgent: ['Facebot', 'facebookexternalhit'] },
  { allow: ['/marketplace/*'], userAgent: 'LinkedInBot' },
  { allow: ['/marketplace/*'], userAgent: 'Twitterbot' },
  {
    // Shared links stay out of search results through the `noindex` directive the share
    // document and response header carry. A crawler can only read that directive while it may
    // fetch the URL, so the real share routes are allowed on top of the `/share/*` block; the
    // SPA fallback answers every other path under `/share/` with the indexable app shell.
    // `/a/*` is the Agent Share visitor page and `/agent/*` the creator's own agent pages.
    allow: ['/', '/share/t/', '/share/page/', '/share/artifact/', '/share/file/'],
    disallow: ['/api/*', '/signin', '/signup', '/knowledge/*', '/share/*', '/agent/*', '/a/*'],
    userAgent: '*',
  },
];

export const renderRobotsTxt = (host: string) =>
  [
    ...ROBOTS_RULES.map((rule) =>
      [
        ...[rule.userAgent].flat().map((agent) => `User-Agent: ${agent}`),
        ...(rule.allow ?? []).map((path) => `Allow: ${path}`),
        ...(rule.disallow ?? []).map((path) => `Disallow: ${path}`),
      ].join('\n'),
    ),
    `Host: ${host}`,
  ].join('\n\n') + '\n';

const ICON_SIZES = ['192x192', '512x512'] as const;

const SCREENSHOTS = (['narrow', 'wide'] as const).flatMap((formFactor) =>
  [1, 2, 3, 4, 5].map((index) => ({
    form_factor: formFactor,
    url: `/screenshots/shot-${index}.${formFactor === 'narrow' ? 'mobile' : 'desktop'}.png`,
  })),
);

export const buildWebManifest = () =>
  manifestModule.generate({
    description: `${BRANDING_NAME} is a work-and-lifestyle space to find, build, and collaborate with agent teams that grow with you.`,
    icons: ICON_SIZES.flatMap((sizes) => [
      { purpose: 'any' as const, sizes, url: `/app-icons/icon-${sizes}.png` },
      { purpose: 'maskable' as const, sizes, url: `/app-icons/icon-${sizes}.maskable.png` },
    ]),
    id: kebabCase(BRANDING_NAME),
    name: BRANDING_NAME,
    screenshots: BRANDING_LOGO_URL ? [] : SCREENSHOTS,
  });

const DAY_CACHE = 'public, max-age=86400';

const seoRoutes = new Hono()
  .get('/robots.txt', (c) => {
    c.header('Cache-Control', DAY_CACHE);
    return c.text(renderRobotsTxt(getCanonicalUrl()));
  })
  .get('/manifest.webmanifest', (c) => {
    c.header('Cache-Control', DAY_CACHE);
    c.header('Content-Type', 'application/manifest+json');
    return c.body(JSON.stringify(buildWebManifest()));
  });

export default seoRoutes;
