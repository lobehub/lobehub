import { APPLE_APP_STORE_ID, BRANDING_NAME, ORG_NAME } from '@lobechat/business-const';
import { OG_URL } from '@lobechat/const';

import { getServerFeatureFlagsValue } from '@/config/featureFlags';
import { OFFICIAL_URL } from '@/const/url';
import { isCustomORG } from '@/const/version';
import { appEnv } from '@/envs/app';
import { authEnv } from '@/envs/auth';
import { translation } from '@/libs/i18n/serverTranslation';
import { withShareNoIndexHeader } from '@/libs/next/shareRoutes';
import { getServerAuthConfig } from '@/server/globalConfig/getServerAuthConfig';
import { type AuthSPAServerConfig, type SPAServerConfig } from '@/types/spaServerConfig';

import { buildAnalyticsConfig } from './analytics';
import { buildSeoMeta as buildAuthSeoMeta } from './authSeoMeta';
import { fetchViteDevTemplate, renderSpaHtml } from './index';
import { buildMainSpaConfig } from './serverConfig';

const isDev = () => process.env.NODE_ENV === 'development';

const requireTemplate = (template: string | undefined, name: string) => {
  if (!template) throw new Error(`SPA template ${name} is missing: run build:spa:copy first`);
  return template;
};

const twitterSite = () => (isCustomORG ? `@${ORG_NAME}` : '@lobehub');

const brandCardMeta = async (locale: string, ogType: 'article' | 'website') => {
  const { t } = await translation('metadata', locale);
  const title = t('chat.title', { appName: BRANDING_NAME });
  const description = t('chat.description', { appName: BRANDING_NAME });

  return {
    description,
    metas: [
      `<meta property="og:title" content="${title}" />`,
      `<meta property="og:description" content="${description}" />`,
      `<meta property="og:type" content="${ogType}" />`,
      `<meta property="og:url" content="${OFFICIAL_URL}" />`,
      `<meta property="og:image" content="${OG_URL}" />`,
      `<meta property="og:site_name" content="${BRANDING_NAME}" />`,
      `<meta property="og:locale" content="${locale}" />`,
      `<meta name="twitter:card" content="summary_large_image" />`,
      `<meta name="twitter:title" content="${title}" />`,
      `<meta name="twitter:description" content="${description}" />`,
      `<meta name="twitter:image" content="${OG_URL}" />`,
      `<meta name="twitter:site" content="${twitterSite()}" />`,
    ],
    t,
    title,
  };
};

export const renderMainShell = async ({
  isMobile,
  locale,
}: {
  isMobile: boolean;
  locale: string;
}): Promise<Response> => {
  const template = isDev()
    ? await fetchViteDevTemplate()
    : await import('./templates/mainHtmlTemplates').then((templates) =>
        isMobile
          ? requireTemplate(templates.mobileHtmlTemplate, 'mobileHtmlTemplate')
          : requireTemplate(templates.desktopHtmlTemplate, 'desktopHtmlTemplate'),
      );

  const { description, metas, t, title } = await brandCardMeta(locale, 'website');
  const seoMeta = [
    `<title>${title}</title>`,
    `<meta name="description" content="${description}" />`,
    ...metas,
    ...(isMobile && APPLE_APP_STORE_ID
      ? [`<meta name="apple-itunes-app" content="app-id=${APPLE_APP_STORE_ID}" />`]
      : []),
  ].join('\n    ');

  const serverConfig: SPAServerConfig = { ...(await buildMainSpaConfig()), isMobile };

  // Resolve public copy with the shell's locale before scripts or styles load.
  const homeDraft = isMobile
    ? undefined
    : {
        connecting: t('homeDraft.connecting'),
        discard: t('homeDraft.discard'),
        failed: t('homeDraft.failed'),
        placeholder: t('homeDraft.placeholder'),
        retry: t('homeDraft.retry'),
        slow: t('homeDraft.slow'),
      };
  const response = renderSpaHtml(template, {
    seoMeta,
    serverConfig: { ...serverConfig, homeDraft },
  });
  response.headers.set('Cache-Control', 'private, no-store');
  return response;
};

export const renderAuthShell = async ({
  locale,
  pathname,
}: {
  locale: string;
  pathname: string;
}): Promise<Response> => {
  const template = isDev()
    ? await fetchViteDevTemplate('/index.auth.html')
    : requireTemplate(
        (await import('./templates/authHtmlTemplate')).authHtmlTemplate,
        'authHtmlTemplate',
      );

  const serverConfig: AuthSPAServerConfig = {
    analyticsConfig: buildAnalyticsConfig(),
    config: getServerAuthConfig(),
    enableOIDC: authEnv.ENABLE_OIDC,
    featureFlags: getServerFeatureFlagsValue(),
    globalCDN: appEnv.CDN_USE_GLOBAL,
  };

  return renderSpaHtml(template, {
    seoMeta: await buildAuthSeoMeta(locale, pathname),
    serverConfig,
  });
};

/**
 * Whether this build ships the shell of a micro app. The OSS image requires both; Cloud serves
 * them from their own Workers and builds neither, so their templates resolve to `undefined`.
 * The templates are generated files that may be absent, hence the dynamic imports.
 */
export const hasMicroAppShell = async (app: 'share' | 'workbench'): Promise<boolean> => {
  if (app === 'share') return !!(await import('./templates/shareHtmlTemplate')).shareHtmlTemplate;

  return isDev() || !!(await import('./templates/workbenchHtmlTemplate')).workbenchHtmlTemplate;
};

// Share is developed against its own Vite server (`dev:spa:share`); asking the main one for a
// shell it does not own returns the main SPA through its HTML fallback, with a 200.
export const renderShareShell = async ({ locale }: { locale: string }): Promise<Response> => {
  const shareHtmlTemplate = requireTemplate(
    (await import('./templates/shareHtmlTemplate')).shareHtmlTemplate,
    'shareHtmlTemplate',
  );

  const { description, metas, title } = await brandCardMeta(locale, 'article');
  const seoMeta = [
    `<title>${title}</title>`,
    `<meta name="description" content="${description}" />`,
    '<meta name="robots" content="noindex, nofollow" />',
    ...metas,
  ].join('\n    ');

  const serverConfig: SPAServerConfig = {
    ...(await buildMainSpaConfig()),
    analyticsConfig: buildAnalyticsConfig(),
    isMobile: false,
  };

  return withShareNoIndexHeader(renderSpaHtml(shareHtmlTemplate, { seoMeta, serverConfig }));
};

export const renderWorkbenchShell = async ({ locale }: { locale: string }): Promise<Response> => {
  const template = isDev()
    ? await fetchViteDevTemplate('/index.workbench.html')
    : requireTemplate(
        (await import('./templates/workbenchHtmlTemplate')).workbenchHtmlTemplate,
        'workbenchHtmlTemplate',
      );

  const seoMeta = [
    `<title>${BRANDING_NAME}</title>`,
    '<meta name="robots" content="noindex, nofollow" />',
    `<meta property="og:locale" content="${locale}" />`,
  ].join('\n    ');

  const serverConfig: SPAServerConfig = {
    ...(await buildMainSpaConfig()),
    analyticsConfig: buildAnalyticsConfig(),
    isMobile: true,
  };

  return renderSpaHtml(template, { seoMeta, serverConfig });
};
