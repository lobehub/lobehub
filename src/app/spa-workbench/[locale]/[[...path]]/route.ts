import { renderWorkbenchShell } from '@/libs/spaHtml/shells';
import { type Locales, normalizeLocale } from '@/locales/resources';

export function generateStaticParams() {
  const staticLocales: Locales[] = ['en-US', 'zh-CN'];

  return staticLocales.map((locale) => ({ locale }));
}

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ locale: string; path?: string[] }> },
) {
  const { locale } = await params;

  return renderWorkbenchShell({ locale: normalizeLocale(locale) });
}
