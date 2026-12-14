import { UAParser } from 'ua-parser-js';

import { LOBE_LOCALE_COOKIE } from '@/const/locale';
import { authSpaRoutes } from '@/libs/next/nextjsOnlyRoutes';
import { isShareSpaRoute } from '@/libs/next/shareRoutes';
import { isAlwaysWorkbenchSpaRoute, isWorkbenchSpaRoute } from '@/libs/next/workbenchRoutes';
import { parseBrowserLanguage } from '@/utils/locale';
import { DEFAULT_LANG, type Locales, locales, RouteVariants } from '@/utils/server/routeVariants';

export type SpaApp = 'auth' | 'main' | 'share' | 'workbench';

export interface PageRoute {
  app: SpaApp;
  gatewayResolved: boolean;
  isMobile: boolean;
  locale: Locales;
  pathname: string;
  persistLocale?: Locales;
}

const GATEWAY_PREFIX = /^\/spa\/([^/]+)(\/.*)?$/;

// The locale is embedded into template lookups and cookies; an arbitrary `hl` must never pass through.
export const toSafeLocale = (locale: string | undefined): Locales =>
  locale && (locales as readonly string[]).includes(locale) ? (locale as Locales) : DEFAULT_LANG;

const isUnder = (pathname: string, route: string) =>
  pathname === route || pathname.startsWith(`${route}/`);

const DESKTOP_ONLY_ROUTES = ['/share', '/acceptance', '/u'];

const isAuthSpaRoute = (pathname: string) =>
  authSpaRoutes.some((route) => isUnder(pathname, route));

const readCookie = (header: string | null, name: string) => {
  if (!header) return;
  for (const part of header.split(';')) {
    const separator = part.indexOf('=');
    if (separator !== -1 && part.slice(0, separator).trim() === name) {
      try {
        return decodeURIComponent(part.slice(separator + 1).trim());
      } catch {
        return;
      }
    }
  }
};

const resolveApp = (pathname: string, isMobile: boolean): SpaApp => {
  if (isAuthSpaRoute(pathname)) return 'auth';
  if (isShareSpaRoute(pathname)) return 'share';
  if (isAlwaysWorkbenchSpaRoute(pathname) || (isMobile && isWorkbenchSpaRoute(pathname))) {
    return 'workbench';
  }
  return 'main';
};

export const resolvePageRoute = (url: URL, headers: Headers): PageRoute => {
  const prefixed = GATEWAY_PREFIX.exec(url.pathname);
  if (prefixed) {
    const { isMobile, locale } = RouteVariants.deserializeVariants(prefixed[1]!);
    const pathname = prefixed[2] || '/';

    return {
      app: resolveApp(pathname, isMobile),
      gatewayResolved: true,
      isMobile,
      locale,
      pathname,
    };
  }

  const explicit = url.searchParams.get('hl') || undefined;
  const cookieLocale = readCookie(headers.get('cookie'), LOBE_LOCALE_COOKIE);
  const locale = toSafeLocale(explicit || cookieLocale || parseBrowserLanguage(headers));
  const isMobile =
    !DESKTOP_ONLY_ROUTES.some((route) => isUnder(url.pathname, route)) &&
    new UAParser(headers.get('user-agent') || '').getDevice().type === 'mobile';
  const persistLocale = explicit && !cookieLocale ? toSafeLocale(explicit) : undefined;

  return {
    app: resolveApp(url.pathname, isMobile),
    gatewayResolved: false,
    isMobile,
    locale,
    pathname: url.pathname,
    ...(persistLocale ? { persistLocale } : {}),
  };
};
