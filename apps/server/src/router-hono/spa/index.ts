import { stat } from 'node:fs/promises';
import path from 'node:path';

import { Hono } from 'hono';

import { auth } from '@/auth';
import { LOBE_LOCALE_COOKIE } from '@/const/locale';
import {
  hasMicroAppShell,
  renderAuthShell,
  renderMainShell,
  renderShareShell,
  renderWorkbenchShell,
} from '@/libs/spaHtml/shells';
import { honoExtensions } from '@/server/router-hono/extensions';
import { buildSignInRedirect } from '@/server/router-hono/signInRedirect';
import { APP_SIGN_IN_PAGE_PATHS } from '@/utils/oidcAppSignIn';

import { loadSpaBootstrap } from './bootstrap';
import { compressResponse, type PublicFile, servePublicFile } from './publicFile';
import { type PageRoute, resolvePageRoute } from './resolvePageRoute';

const PUBLIC_PAGE_PATTERNS = [
  '/signin',
  '/signup',
  ...APP_SIGN_IN_PAGE_PATHS,
  '/auth-error',
  '/verify-email',
  '/reset-password',
  '/oauth/callback/lobebase',
  '/oauth/consent/(.*)',
  '/market-auth-callback',
  '/share(.*)',
  '/acceptance/(.*)',
  '/verify-im',
].map(
  (pattern) =>
    new RegExp(
      `^${pattern.replaceAll(/[$()*+.?[\\\]^{|}]/g, '\\$&').replaceAll('\\(\\.\\*\\)', '.*')}$`,
    ),
);

export const isPublicPage = (pathname: string) =>
  [...PUBLIC_PAGE_PATTERNS, ...(honoExtensions.publicPaths ?? [])].some((pattern) =>
    pattern.test(pathname),
  );

const publicDir = () =>
  path.resolve(process.env.LOBE_PUBLIC_DIR || path.join(process.cwd(), 'public'));

const resolvePublicFile = async (pathname: string): Promise<PublicFile | undefined> => {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return;
  }
  const root = publicDir();
  const filePath = path.resolve(root, `.${decoded}`);
  if (!filePath.startsWith(`${root}${path.sep}`)) return;
  const stats = await stat(filePath).catch(() => undefined);
  return stats?.isFile() ? { filePath, mtimeMs: stats.mtimeMs, size: stats.size } : undefined;
};

// The Workbench shell handles a signed-out verify run itself; the main app has no such page.
const VERIFY_RUN_PAGE = /^\/verify\/.*$/;

const renderShell = (route: PageRoute, request: Request, isPublic: boolean) => {
  switch (route.app) {
    case 'auth': {
      return renderAuthShell({ locale: route.locale, pathname: route.pathname });
    }
    case 'share': {
      return renderShareShell({ locale: route.locale });
    }
    case 'workbench': {
      return renderWorkbenchShell({ locale: route.locale });
    }
    default: {
      return renderMainShell({
        bootstrap: isPublic || request.method !== 'GET' ? undefined : loadSpaBootstrap(request),
        isMobile: route.isMobile,
        locale: route.locale,
      });
    }
  }
};

// An unknown backend path is a 404, never the SPA shell or a sign-in redirect.
const BACKEND_PREFIXES = [
  '/api',
  '/trpc',
  '/webapi',
  '/oidc',
  '/oauth/connector',
  '/f',
  '/market',
  '/artboard-files',
  '/cron',
  '/mcp',
  '/.well-known',
];

const isBackendPath = (pathname: string) =>
  BACKEND_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));

const STATIC_FILE_EXTENSION =
  /\.(?:avif|css|gif|ico|jpe?g|js|json|map|md|mjs|mp4|otf|png|svg|ttf|txt|wasm|webm|webmanifest|webp|woff2?|xml)$/i;

const isMissingAsset = (pathname: string) =>
  /^\/_spa[^/]*\//.test(pathname) || STATIC_FILE_EXTENSION.test(pathname);

const acceptsHtml = (accept: string | undefined) =>
  !accept || accept.includes('text/html') || accept.includes('*/*');

const app = new Hono();

app.on(['GET', 'HEAD'], '*', async (c) => {
  const url = new URL(c.req.url);

  // Old clients keep their /app-images URLs after the files moved under /static/app-images.
  const file =
    (await resolvePublicFile(url.pathname)) ??
    (url.pathname.startsWith('/app-images/')
      ? await resolvePublicFile(`/static${url.pathname}`)
      : undefined);
  if (file) return servePublicFile(c.req.raw, file, url.pathname);

  if (
    isBackendPath(url.pathname) ||
    isMissingAsset(url.pathname) ||
    !acceptsHtml(c.req.header('accept'))
  ) {
    return c.notFound();
  }

  const resolved = resolvePageRoute(url, c.req.raw.headers);
  // Cloud serves Share and Workbench from their own Workers behind the gateway and builds neither
  // shell into its image. A path of theirs that still reaches this server is a main app page
  // there, as it was under Next.
  const route: PageRoute =
    (resolved.app === 'share' || resolved.app === 'workbench') &&
    !(await hasMicroAppShell(resolved.app))
      ? { ...resolved, app: 'main' }
      : resolved;
  const isPublic =
    isPublicPage(route.pathname) ||
    (route.app === 'workbench' && VERIFY_RUN_PAGE.test(route.pathname));

  // The gateway already ran its session gate before rewriting to /spa/<variants>.
  if (!route.gatewayResolved && !isPublic) {
    const session = await auth.api.getSession({ headers: c.req.raw.headers });
    if (!session?.user) return buildSignInRedirect(url);
  }

  const response = await renderShell(route, c.req.raw, isPublic);
  if (route.persistLocale) {
    response.headers.append(
      'set-cookie',
      `${LOBE_LOCALE_COOKIE}=${route.persistLocale}; Path=/; Max-Age=${60 * 60 * 24 * 90}; SameSite=Lax${process.env.NODE_ENV === 'production' ? '; Secure' : ''}`,
    );
  }

  return compressResponse(c.req.raw, response);
});

export default app;
