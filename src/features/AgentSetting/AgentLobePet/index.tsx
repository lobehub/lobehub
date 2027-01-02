'use client';

import {
  LOBE_PET_DISPLAY_NAME_MAX_LENGTH,
  LOBE_PET_GREETING_MAX_LENGTH,
  type LobePetLookKind,
} from '@lobechat/types';
import {
  Block,
  Button,
  CopyButton,
  Flexbox,
  Icon,
  Input,
  Segmented,
  Switch,
  Tag,
  Text,
} from '@lobehub/ui';
import isEqual from 'fast-deep-equal';
import { DownloadIcon, SparklesIcon } from 'lucide-react';
import { memo, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useAgentStore } from '@/store/agent';
import { agentSelectors } from '@/store/agent/selectors';
import { serverConfigSelectors, useServerConfigStore } from '@/store/serverConfig';

import {
  LOBE_PET_DOWNLOAD_URL,
  type LobePetConfig,
  mergeLobePetConfig,
  normalizeLobePetText,
  resolvePreferredLookKind,
  shouldShowLobePetCard,
} from './helpers';

interface AgentLobePetProps {
  agentId: string;
  canEdit: boolean;
}

/**
 * LobePet desktop companion display settings on the Agent Profile page.
 * Gated behind the `lobe_pet` runtime feature flag (`enableLobePet`):
 * returns null when the flag is off.
 */
const AgentLobePet = memo<AgentLobePetProps>(({ agentId, canEdit }) => {
  const enableLobePet = useServerConfigStore(serverConfigSelectors.enableLobePet);
  const { t } = useTranslation('setting');
  const config = useAgentStore(agentSelectors.getAgentConfigById(agentId), isEqual);
  const updateAgentChatConfigById = useAgentStore((s) => s.updateAgentChatConfigById);

  const petConfig = config?.chatConfig?.lobePet;
  const enabled = petConfig?.enabled === true;
  const preferredLookKind = resolvePreferredLookKind(petConfig);

  const [displayName, setDisplayName] = useState(petConfig?.displayName ?? '');
  const [greeting, setGreeting] = useState(petConfig?.greeting ?? '');

  useEffect(() => {
    setDisplayName(petConfig?.displayName ?? '');
  }, [agentId, petConfig?.displayName]);

  useEffect(() => {
    setGreeting(petConfig?.greeting ?? '');
  }, [agentId, petConfig?.greeting]);

  if (!shouldShowLobePetCard(enableLobePet, agentId)) return null;

  const patchLobePet = (patch: Partial<LobePetConfig>) => {
    if (!canEdit) return;
    void updateAgentChatConfigById(agentId, {
      lobePet: mergeLobePetConfig(petConfig, patch),
    });
  };

  const commitDisplayName = () => {
    const next = normalizeLobePetText(displayName);
    if ((next ?? '') === (petConfig?.displayName ?? '')) return;
    patchLobePet({ displayName: next });
  };

  const commitGreeting = () => {
    const next = normalizeLobePetText(greeting);
    if ((next ?? '') === (petConfig?.greeting ?? '')) return;
    patchLobePet({ greeting: next });
  };

  return (
    <Block data-testid={'agent-lobepet-card'} gap={16} padding={16} variant={'outlined'}>
      <Flexbox horizontal align={'center'} gap={12} justify={'space-between'}>
        <Flexbox gap={4} style={{ minWidth: 0 }}>
          <Flexbox horizontal align={'center'} gap={8} wrap={'wrap'}>
            <Icon icon={SparklesIcon} />
            <Text fontSize={15} weight={600}>
              {t('settingAgent.lobePet.title')}
            </Text>
            <Tag color={enabled ? 'success' : undefined} size={'small'}>
              {enabled
                ? t('settingAgent.lobePet.status.enabled')
                : t('settingAgent.lobePet.status.disabled')}
            </Tag>
          </Flexbox>
          <Text fontSize={13} type={'secondary'}>
            {t('settingAgent.lobePet.desc')}
          </Text>
        </Flexbox>
        <Switch
          aria-label={t('settingAgent.lobePet.title')}
          checked={enabled}
          disabled={!canEdit}
          onChange={(checked) => {
            patchLobePet({ enabled: checked });
          }}
        />
      </Flexbox>

      {enabled && (
        <Flexbox data-testid={'agent-lobepet-options'} gap={12}>
          <Flexbox gap={6}>
            <Text fontSize={13} weight={500}>
              {t('settingAgent.lobePet.displayName.label')}
            </Text>
            <Input
              allowClear
              disabled={!canEdit}
              maxLength={LOBE_PET_DISPLAY_NAME_MAX_LENGTH}
              placeholder={t('settingAgent.lobePet.displayName.placeholder')}
              value={displayName}
              onBlur={commitDisplayName}
              onChange={(e) => setDisplayName(e.target.value)}
              onPressEnter={commitDisplayName}
            />
          </Flexbox>

          <Flexbox gap={6}>
            <Text fontSize={13} weight={500}>
              {t('settingAgent.lobePet.lookKind.label')}
            </Text>
            <Segmented
              disabled={!canEdit}
              value={preferredLookKind}
              options={[
                { label: t('settingAgent.lobePet.lookKind.auto'), value: 'auto' },
                { label: t('settingAgent.lobePet.lookKind.studio'), value: 'studio' },
                { label: t('settingAgent.lobePet.lookKind.live2d'), value: 'live2d' },
                { label: t('settingAgent.lobePet.lookKind.vrm'), value: 'vrm' },
              ]}
              onChange={(value) => {
                patchLobePet({ preferredLookKind: value as LobePetLookKind });
              }}
            />
          </Flexbox>

          <Flexbox gap={6}>
            <Text fontSize={13} weight={500}>
              {t('settingAgent.lobePet.greeting.label')}
            </Text>
            <Input
              allowClear
              disabled={!canEdit}
              maxLength={LOBE_PET_GREETING_MAX_LENGTH}
              placeholder={t('settingAgent.lobePet.greeting.placeholder')}
              value={greeting}
              onBlur={commitGreeting}
              onChange={(e) => setGreeting(e.target.value)}
              onPressEnter={commitGreeting}
            />
          </Flexbox>

          <Flexbox horizontal align={'center'} gap={8} justify={'space-between'}>
            <Text fontSize={12} type={'secondary'}>
              {t('settingAgent.lobePet.agentId')}
            </Text>
            <Flexbox horizontal align={'center'} gap={4}>
              <Text code fontSize={12} type={'secondary'}>
                {agentId}
              </Text>
              <CopyButton content={agentId} size={'small'} />
            </Flexbox>
          </Flexbox>
        </Flexbox>
      )}

      <Block gap={12} padding={12} variant={'filled'}>
        <Flexbox horizontal align={'center'} gap={12} justify={'space-between'} wrap={'wrap'}>
          <Flexbox gap={2} style={{ flex: 1, minWidth: 200 }}>
            <Text fontSize={13} weight={500}>
              {t('settingAgent.lobePet.download.title')}
            </Text>
            <Text fontSize={12} type={'secondary'}>
              {t('settingAgent.lobePet.download.desc')}
            </Text>
          </Flexbox>
          <a
            href={LOBE_PET_DOWNLOAD_URL}
            rel={'noopener noreferrer'}
            style={{ textDecoration: 'none' }}
            target={'_blank'}
          >
            <Button icon={DownloadIcon} size={'small'} type={'primary'}>
              {t('settingAgent.lobePet.download.action')}
            </Button>
          </a>
        </Flexbox>
      </Block>
    </Block>
  );
});

AgentLobePet.displayName = 'AgentLobePet';

export default AgentLobePet;
