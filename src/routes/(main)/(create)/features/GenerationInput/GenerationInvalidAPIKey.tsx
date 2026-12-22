'use client';

import { Button, Flexbox } from '@lobehub/ui';
import { ModelProvider } from 'model-bank/modelProvider';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';
import urlJoin from 'url-join';

import { ProviderIcon } from '@/components/LobeIcons';
import { ICON_DISPLAY_SIZE } from '@/const/iconSize';
import { LobeBaseConnectButton } from '@/features/Auth/LobeBaseOAuth';
import BaseErrorForm from '@/features/Conversation/Error/BaseErrorForm';
import ProviderWebsiteButton from '@/features/Conversation/Error/ProviderWebsiteButton';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { useProviderName } from '@/hooks/useProviderName';
import { type GlobalLLMProviderKey } from '@/types/user/settings/modelProvider';

interface GenerationInvalidAPIKeyProps {
  onNavigate?: () => void;
  provider?: string;
}

const GenerationInvalidAPIKey = memo<GenerationInvalidAPIKeyProps>(({ provider, onNavigate }) => {
  const { t } = useTranslation(['modelProvider', 'error']);
  const navigate = useWorkspaceAwareNavigate();
  const providerName = useProviderName(provider as GlobalLLMProviderKey);
  const isLobeBase = provider === ModelProvider.LobeBase;

  const goToSettingsButton = (
    <Button
      variant={isLobeBase ? 'outline' : 'primary'}
      onClick={() => {
        navigate(urlJoin('/settings/provider', provider || 'all'));
        onNavigate?.();
      }}
    >
      {t('unlock.goToSettings', { ns: 'error' })}
    </Button>
  );

  return (
    <BaseErrorForm
      avatar={<ProviderIcon provider={provider} shape={'square'} size={ICON_DISPLAY_SIZE.md} />}
      title={t(`unlock.apiKey.title`, { name: providerName, ns: 'error' })}
      action={
        <Flexbox horizontal gap={8}>
          {isLobeBase ? (
            <>
              {goToSettingsButton}
              <LobeBaseConnectButton
                label={t('unlock.signInWithLobeBase', { ns: 'error' })}
                variant={'primary'}
                onSuccess={() => {
                  onNavigate?.();
                }}
              />
            </>
          ) : (
            <>
              <ProviderWebsiteButton provider={provider} />
              {goToSettingsButton}
            </>
          )}
        </Flexbox>
      }
      desc={
        provider === ModelProvider.Bedrock
          ? t('bedrock.unlock.description')
          : isLobeBase
            ? t('unlock.apiKey.lobebaseDescription', { ns: 'error' })
            : t(`unlock.apiKey.description`, {
                name: providerName,
                ns: 'error',
              })
      }
    />
  );
});

GenerationInvalidAPIKey.displayName = 'GenerationInvalidAPIKey';

export default GenerationInvalidAPIKey;
