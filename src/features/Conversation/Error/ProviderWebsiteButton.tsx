import { Button } from '@lobehub/ui';
import { ExternalLinkIcon } from 'lucide-react';
import { getProviderKeyPage } from 'model-bank/modelProviders';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

/**
 * Opens the provider's API key page (or its website) from a missing-key error, so the user can get
 * a key without first going through settings. Renders nothing for custom providers.
 */
const ProviderKeyPageButton = memo<{ provider?: string }>(({ provider }) => {
  const { t } = useTranslation('error');
  const page = getProviderKeyPage(provider);

  if (!page) return null;

  return (
    <Button href={page.url} icon={ExternalLinkIcon} rel={'noopener noreferrer'} target={'_blank'}>
      {page.type === 'apiKey' ? t('unlock.getApiKey') : t('unlock.visitWebsite')}
    </Button>
  );
});

ProviderKeyPageButton.displayName = 'ProviderKeyPageButton';

export default ProviderKeyPageButton;
