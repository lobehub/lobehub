import { BRANDING_NAME } from '@lobechat/business-const';

import { getServerFeatureFlagsValue } from '@/config/featureFlags';
import { buildAnalyticsConfig, fetchViteDevTemplate, renderSpaHtml } from '@/libs/spaHtml';
import { buildSpaClientEnv } from '@/libs/spaHtml/serverConfig';
import { type Locales, normalizeLocale } from '@/locales/resources';
import { getServerGlobalConfig } from '@/server/globalConfig';
import { type SPAServerConfig } from '@/types/spaServerConfig';

export function generateStaticParams() {
  const staticLocales: Locales[] = ['en-US', 'zh-CN'];

  return staticLocales.map((locale) => ({ locale }));
}

const isDev = process.env.NODE_ENV === 'development';

async function getTemplate(): Promise<string> {
  if (isDev) return fetchViteDevTemplate('/index.workbench.html');

  const { workbenchHtmlTemplate } = await import('../../workbenchHtmlTemplate');

  return workbenchHtmlTemplate;
}

const buildSeoMeta = (locale: string) =>
  [
    `<title>${BRANDING_NAME}</title>`,
    '<meta name="robots" content="noindex, nofollow" />',
    `<meta property="og:locale" content="${locale}" />`,
  ].join('\n    ');

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ locale: string; path?: string[] }> },
) {
  const { locale: rawLocale } = await params;
  const locale = normalizeLocale(rawLocale);

  const spaConfig: SPAServerConfig = {
    analyticsConfig: buildAnalyticsConfig(),
    clientEnv: buildSpaClientEnv(),
    config: await getServerGlobalConfig(),
    featureFlags: getServerFeatureFlagsValue(),
    isMobile: true,
  };

  const template = await getTemplate();

  return renderSpaHtml(template, { seoMeta: buildSeoMeta(locale), serverConfig: spaConfig });
}
