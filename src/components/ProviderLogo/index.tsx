import { BRANDING_PROVIDER } from '@lobechat/business-const';
import { Avatar } from '@lobehub/ui';

import { ProductLogo } from '@/components/Branding';
import { ProviderIcon } from '@/components/LobeIcons';
import { isCustomBranding } from '@/const/version';
import { type AiProviderSourceType } from '@/types/aiProvider';

const AVATAR_SIZE = 22;
/** The flat product logo has no tile around it, so it is drawn slightly larger to match the avatars. */
const PRODUCT_LOGO_SIZE = 24;
const AVATAR_STYLE = { borderRadius: 4 };

interface ProviderLogoProps {
  id: string;
  /** Logo a user uploaded for a custom provider. */
  logo?: string;
  name?: string;
  source?: AiProviderSourceType;
}

/**
 * A provider's square logo, shared by the provider settings sidebar and the model switch panel's
 * rail: a custom provider's uploaded logo, the product logo for the branding provider, otherwise
 * the provider's icon.
 */
export const ProviderLogo = ({ id, logo, name }: ProviderLogoProps) => {
  // `logo` wins over the vendor mark: a provider may ship its own brand icon
  // (custom providers always do, builtin ones when the vendor has no mark in
  // `@lobehub/icons`).
  if (logo)
    return (
      <Avatar
        alt={name || id}
        avatar={logo}
        shape={'square'}
        size={AVATAR_SIZE}
        style={AVATAR_STYLE}
      />
    );
  if (isCustomBranding && id === BRANDING_PROVIDER)
    return <ProductLogo size={PRODUCT_LOGO_SIZE} type={'flat'} />;

  return (
    <ProviderIcon
      provider={id}
      shape={'square'}
      size={AVATAR_SIZE}
      style={AVATAR_STYLE}
      type={'avatar'}
    />
  );
};
