import { Button } from '@lobehub/ui';
import { ExternalLinkIcon } from 'lucide-react';
import { getDefaultModelProviderList } from 'model-bank/modelProviders';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

/**
 * Opens a built-in provider's website from a missing-key error, so the user can sign up there
 * without first going through settings. Renders nothing for custom providers.
 */
const ProviderWebsiteButton = memo<{ provider?: string }>(({ provider }) => {
  const { t } = useTranslation('error');
  const url = getDefaultModelProviderList().find((card) => card.id === provider)?.url;

  if (!url) return null;

  return (
    <Button href={url} icon={ExternalLinkIcon} rel={'noopener noreferrer'} target={'_blank'}>
      {t('unlock.visitWebsite')}
    </Button>
  );
});

ProviderWebsiteButton.displayName = 'ProviderWebsiteButton';

export default ProviderWebsiteButton;
