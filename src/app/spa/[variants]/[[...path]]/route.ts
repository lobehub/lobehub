import { isDesktop } from '@/const/version';
import { renderMainShell } from '@/libs/spaHtml/shells';
import { type Locales } from '@/locales/resources';
import { RouteVariants } from '@/utils/server/routeVariants';

export function generateStaticParams() {
  const mobileOptions = isDesktop ? [false] : [true, false];
  const staticLocales: Locales[] = ['en-US', 'zh-CN'];

  return staticLocales.flatMap((locale) =>
    mobileOptions.map((isMobile) => ({
      variants: RouteVariants.serializeVariants({ isMobile, locale }),
    })),
  );
}

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ path?: string[]; variants: string }> },
) {
  const { variants } = await params;

  return renderMainShell(RouteVariants.deserializeVariants(variants));
}
