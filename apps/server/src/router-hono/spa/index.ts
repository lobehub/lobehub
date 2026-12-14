import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';

import { Hono } from 'hono';
import { getMimeType, mimes } from 'hono/utils/mime';

import { auth } from '@/auth';
import { LOBE_LOCALE_COOKIE } from '@/const/locale';
import { appEnv } from '@/envs/app';
import {
  renderAuthShell,
  renderMainShell,
  renderShareShell,
  renderWorkbenchShell,
} from '@/libs/spaHtml/shells';
import { APP_SIGN_IN_PAGE_PATHS } from '@/utils/oidcAppSignIn';

import { type PageRoute, resolvePageRoute } from './resolvePageRoute';

const PUBLIC_PAGE_PATTERNS = [
  '/signin',
  '/signup',
  ...APP_SIGN_IN_PAGE_PATHS,
  '/auth-error',
  '/verify-email',
  '/reset-password',
  '/oauth/consent/(.*)',
  '/market-auth-callback',
  '/share(.*)',
  '/verify/(.*)',
  '/acceptance/(.*)',
  '/verify-im',
].map(
  (pattern) =>
    new RegExp(
      `^${pattern.replaceAll(/[$()*+.?[\\\]^{|}]/g, '\\$&').replaceAll('\\(\\.\\*\\)', '.*')}$`,
    ),
);

export const isPublicPage = (pathname: string) =>
  PUBLIC_PAGE_PATTERNS.some((pattern) => pattern.test(pathname));

const PUBLIC_FILE_MIMES = {
  ...mimes,
  md: 'text/markdown; charset=utf-8',
  webmanifest: 'application/manifest+json',
};

const publicDir = () =>
  path.resolve(process.env.LOBE_PUBLIC_DIR || path.join(process.cwd(), 'public'));

const resolvePublicFile = async (pathname: string) => {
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
  return stats?.isFile() ? { filePath, size: stats.size } : undefined;
};

const renderShell = (route: PageRoute) => {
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
      return renderMainShell({ isMobile: route.isMobile, locale: route.locale });
    }
  }
};

const signInRedirect = (url: URL) => {
  const signInUrl = new URL('/signin', appEnv.APP_URL || url.origin);
  signInUrl.searchParams.set(
    'callbackUrl',
    `${appEnv.APP_URL || url.origin}${url.pathname}${url.search}`,
  );
  const hl = url.searchParams.get('hl');
  if (hl) signInUrl.searchParams.set('hl', hl);

  return new Response(null, { headers: { location: signInUrl.toString() }, status: 302 });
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
];

const isBackendPath = (pathname: string) =>
  BACKEND_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));

const app = new Hono();

app.on(['GET', 'HEAD'], '*', async (c) => {
  const url = new URL(c.req.url);

  // Old clients keep their /app-images URLs after the files moved under /static/app-images.
  const file =
    (await resolvePublicFile(url.pathname)) ??
    (url.pathname.startsWith('/app-images/')
      ? await resolvePublicFile(`/static${url.pathname}`)
      : undefined);
  if (file) {
    const body =
      c.req.method === 'HEAD'
        ? null
        : (Readable.toWeb(createReadStream(file.filePath)) as ReadableStream<Uint8Array>);

    return new Response(body, {
      headers: {
        'content-length': String(file.size),
        'content-type': getMimeType(file.filePath, PUBLIC_FILE_MIMES) || 'application/octet-stream',
      },
    });
  }

  if (isBackendPath(url.pathname)) return c.notFound();

  const route = resolvePageRoute(url, c.req.raw.headers);

  // The gateway already ran its session gate before rewriting to /spa/<variants>.
  if (!route.gatewayResolved && !isPublicPage(route.pathname)) {
    const session = await auth.api.getSession({ headers: c.req.raw.headers });
    if (!session?.user) return signInRedirect(url);
  }

  const response = await renderShell(route);
  if (route.persistLocale) {
    response.headers.append(
      'set-cookie',
      `${LOBE_LOCALE_COOKIE}=${route.persistLocale}; Path=/; Max-Age=${60 * 60 * 24 * 90}; SameSite=Lax${process.env.NODE_ENV === 'production' ? '; Secure' : ''}`,
    );
  }

  return response;
});

export default app;
