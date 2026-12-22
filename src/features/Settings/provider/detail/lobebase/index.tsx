'use client';

import { ModelProvider } from 'model-bank/modelProvider';
import { LobeBaseProviderCard } from 'model-bank/modelProviders';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { LobeBaseConnectButton } from '@/features/Auth/LobeBaseOAuth';
import { aiProviderSelectors, useAiInfraStore } from '@/store/aiInfra';

import ProviderDetail from '../default';

const LobeBaseProviderDetailPage = () => {
  const { t } = useTranslation('modelProvider');
  const [configVersion, setConfigVersion] = useState(0);
  const providerConfig = useAiInfraStore(
    aiProviderSelectors.providerConfigById(ModelProvider.LobeBase),
  );
  const providerDetail = useAiInfraStore(
    aiProviderSelectors.providerDetailById(ModelProvider.LobeBase),
  );
  const hasApiKey = Boolean(providerConfig?.keyVaults?.apiKey || providerDetail?.keyVaults?.apiKey);

  return (
    <ProviderDetail
      key={configVersion}
      source={'builtin'}
      {...LobeBaseProviderCard}
      extra={
        <LobeBaseConnectButton
          label={hasApiKey ? t('lobebase.oauth.reconnect') : t('lobebase.oauth.connect')}
          size={'small'}
          variant={hasApiKey ? 'outline' : 'primary'}
          onSuccess={() => setConfigVersion((version) => version + 1)}
        />
      }
    />
  );
};

export default LobeBaseProviderDetailPage;
