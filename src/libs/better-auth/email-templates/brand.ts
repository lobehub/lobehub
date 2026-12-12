import { BRANDING_LOGO_URL } from '@lobechat/business-const';

import { isCustomBranding } from '@/const/version';

/**
 * LobeHub's square app icon, also the `logo_uri` of its first-party OIDC clients. Emails need a
 * hosted raster image: mail clients render neither inline SVG nor the product's React logo.
 */
const LOBEHUB_ICON_URL = 'https://hub-apac-1.lobeobjects.space/lobehub-desktop-icon.png';

/**
 * The icon before the brand name at the top of every email. `logoUrl` wins when an app brands
 * the email; otherwise it follows `ProductLogo`: a custom brand shows its own logo, or only its
 * name when it has none, and LobeHub shows its icon.
 */
export const getEmailBrandMarkHtml = (logoUrl?: string) => {
  const src = logoUrl || (isCustomBranding ? BRANDING_LOGO_URL : LOBEHUB_ICON_URL);
  if (!src) return '';

  return `<img src="${src}" width="24" height="24" alt="" style="display: block; width: 24px; height: 24px; margin-right: 10px; border: 0; border-radius: 6px;">`;
};
