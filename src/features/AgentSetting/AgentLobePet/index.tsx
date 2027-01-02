'use client';

import {
  LOBE_PET_DISPLAY_NAME_MAX_LENGTH,
  LOBE_PET_GREETING_MAX_LENGTH,
  type LobePetLookKind,
} from '@lobechat/types';
import { Button, Flexbox, Input, Segmented, Tag, Text } from '@lobehub/ui';
import { Form, type FormGroupItem, useForm } from '@lobehub/ui/form';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import isEqual from 'fast-deep-equal';
import { DownloadIcon, MonitorSmartphoneIcon, SparklesIcon } from 'lucide-react';
import { memo, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import CopyableLabel from '@/components/CopyableLabel';
import InstantSwitch from '@/components/InstantSwitch';
import { FORM_STYLE } from '@/const/layoutTokens';
import { useAgentStore } from '@/store/agent';
import { serverConfigSelectors, useServerConfigStore } from '@/store/serverConfig';

import { useStore } from '../store';
import { selectors } from '../store/selectors';
import {
  LOBE_PET_DOWNLOAD_URL,
  type LobePetConfig,
  mergeLobePetConfig,
  normalizeLobePetText,
  resolvePreferredLookKind,
  shouldShowLobePetCard,
} from './helpers';

const styles = stylex.create({
  code: {
    fontFamily: cssVar.fontFamilyCode,
    fontSize: '13px',
    color: cssVar.colorTextSecondary,
  },
  guideBody: {
    paddingBlock: '16px',
  },
  guideIntro: {
    paddingBlockEnd: '16px',
    borderBlockEndColor: cssVar.colorBorderSecondary,
    borderBlockEndStyle: 'solid',
    borderBlockEndWidth: '1px',
  },
  inputControl: {
    width: '100%',
    maxWidth: '360px',
  },
  link: {
    flexShrink: 0,
    textDecoration: 'none',
  },
  stepBadge: {
    display: 'inline-flex',
    flexShrink: 0,
    alignItems: 'center',
    justifyContent: 'center',
    width: '20px',
    height: '20px',
    borderRadius: '999px',
    backgroundColor: cssVar.colorFillSecondary,
    fontSize: '12px',
    fontWeight: 600,
    color: cssVar.colorTextSecondary,
  },
  stepText: {
    fontSize: '13px',
    lineHeight: '20px',
    color: cssVar.colorTextSecondary,
  },
});

/**
 * Standalone LobePet desktop companion settings page (Agent Profile sidebar → LobePet).
 * Gated behind the `lobe_pet` runtime feature flag (`enableLobePet`).
 */
const AgentLobePet = memo(() => {
  const enableLobePet = useServerConfigStore(serverConfigSelectors.enableLobePet);
  const { t } = useTranslation('setting');
  const form = useForm();

  const agentId = useStore((s) => s.id ?? '');
  const disabled = useStore((s) => Boolean(s.disabled));
  const config = useStore(selectors.currentAgentConfig, isEqual);
  const meta = useStore(selectors.currentMetaConfig, isEqual);
  const updateAgentChatConfigById = useAgentStore((s) => s.updateAgentChatConfigById);

  const petConfig = config?.chatConfig?.lobePet;
  const enabled = petConfig?.enabled === true;
  const preferredLookKind = resolvePreferredLookKind(petConfig);
  const fallbackName = meta?.name?.trim() || meta?.title?.trim() || '';

  const [displayName, setDisplayName] = useState(petConfig?.displayName ?? '');
  const [greeting, setGreeting] = useState(petConfig?.greeting ?? '');

  useEffect(() => {
    setDisplayName(petConfig?.displayName ?? '');
  }, [agentId, petConfig?.displayName]);

  useEffect(() => {
    setGreeting(petConfig?.greeting ?? '');
  }, [agentId, petConfig?.greeting]);

  if (!shouldShowLobePetCard(enableLobePet, agentId)) return null;

  const saveLobePet = async (patch: Partial<LobePetConfig>) => {
    if (disabled) return;
    await updateAgentChatConfigById(agentId, {
      lobePet: mergeLobePetConfig(petConfig, patch),
    });
  };

  const commitDisplayName = () => {
    const next = normalizeLobePetText(displayName);
    if ((next ?? '') === (petConfig?.displayName ?? '')) return;
    void saveLobePet({ displayName: next });
  };

  const commitGreeting = () => {
    const next = normalizeLobePetText(greeting);
    if ((next ?? '') === (petConfig?.greeting ?? '')) return;
    void saveLobePet({ greeting: next });
  };

  const settingsGroup: FormGroupItem = {
    children: [
      {
        children: (
          <InstantSwitch
            disabled={disabled}
            enabled={enabled}
            key={`${agentId}:${enabled}`}
            onChange={(checked) => saveLobePet({ enabled: checked })}
          />
        ),
        desc: t('settingAgent.lobePet.enable.desc'),
        label: t('settingAgent.lobePet.enable.label'),
        minWidth: undefined,
      },
      ...(enabled
        ? [
            {
              children: (
                <div {...stylex.props(styles.inputControl)}>
                  <Input
                    allowClear
                    disabled={disabled}
                    maxLength={LOBE_PET_DISPLAY_NAME_MAX_LENGTH}
                    placeholder={fallbackName || t('settingAgent.lobePet.displayName.placeholder')}
                    value={displayName}
                    onBlur={commitDisplayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    onPressEnter={commitDisplayName}
                  />
                </div>
              ),
              desc: t('settingAgent.lobePet.displayName.desc'),
              label: t('settingAgent.lobePet.displayName.label'),
              minWidth: undefined,
            },
            {
              children: (
                <Segmented
                  disabled={disabled}
                  value={preferredLookKind}
                  options={[
                    { label: t('settingAgent.lobePet.lookKind.auto'), value: 'auto' },
                    { label: t('settingAgent.lobePet.lookKind.studio'), value: 'studio' },
                    { label: t('settingAgent.lobePet.lookKind.live2d'), value: 'live2d' },
                    { label: t('settingAgent.lobePet.lookKind.vrm'), value: 'vrm' },
                  ]}
                  onChange={(value) => {
                    void saveLobePet({ preferredLookKind: value as LobePetLookKind });
                  }}
                />
              ),
              desc: t('settingAgent.lobePet.lookKind.desc'),
              label: t('settingAgent.lobePet.lookKind.label'),
              minWidth: undefined,
            },
            {
              children: (
                <div {...stylex.props(styles.inputControl)}>
                  <Input
                    allowClear
                    disabled={disabled}
                    maxLength={LOBE_PET_GREETING_MAX_LENGTH}
                    placeholder={t('settingAgent.lobePet.greeting.placeholder')}
                    value={greeting}
                    onBlur={commitGreeting}
                    onChange={(e) => setGreeting(e.target.value)}
                    onPressEnter={commitGreeting}
                  />
                </div>
              ),
              desc: t('settingAgent.lobePet.greeting.desc'),
              label: t('settingAgent.lobePet.greeting.label'),
              minWidth: undefined,
            },
            {
              children: (
                <div {...stylex.props(styles.code)}>
                  <CopyableLabel value={agentId} />
                </div>
              ),
              desc: t('settingAgent.lobePet.agentIdDesc'),
              label: t('settingAgent.lobePet.agentId'),
              minWidth: undefined,
            },
          ]
        : []),
    ],
    collapsible: false,
    extra: (
      <Tag color={enabled ? 'success' : undefined} size={'small'}>
        {enabled
          ? t('settingAgent.lobePet.status.enabled')
          : t('settingAgent.lobePet.status.disabled')}
      </Tag>
    ),
    icon: SparklesIcon,
    key: 'settings',
    title: t('settingAgent.lobePet.title'),
  };

  const steps = [
    t('settingAgent.lobePet.download.step1'),
    t('settingAgent.lobePet.download.step2'),
    t('settingAgent.lobePet.download.step3'),
  ];

  const guideGroup: FormGroupItem = {
    children: (
      <Flexbox
        className={stylex.props(styles.guideBody).className}
        data-testid={'agent-lobepet-guide'}
        gap={16}
      >
        <Flexbox
          horizontal
          align={'center'}
          className={stylex.props(styles.guideIntro).className}
          gap={16}
          justify={'space-between'}
          wrap={'wrap'}
        >
          <Text fontSize={13} style={{ flex: 1, minWidth: 240 }} type={'secondary'}>
            {t('settingAgent.lobePet.download.desc')}
          </Text>
          <a
            {...stylex.props(styles.link)}
            href={LOBE_PET_DOWNLOAD_URL}
            rel={'noopener noreferrer'}
            target={'_blank'}
          >
            <Button icon={DownloadIcon} type={'primary'}>
              {t('settingAgent.lobePet.download.action')}
            </Button>
          </a>
        </Flexbox>

        <Flexbox gap={10}>
          {steps.map((step, index) => (
            <Flexbox horizontal align={'flex-start'} gap={10} key={index}>
              <span {...stylex.props(styles.stepBadge)}>{index + 1}</span>
              <span {...stylex.props(styles.stepText)}>{step}</span>
            </Flexbox>
          ))}
        </Flexbox>
      </Flexbox>
    ),
    collapsible: false,
    extra: <Tag size={'small'}>{t('settingAgent.lobePet.download.platforms')}</Tag>,
    icon: MonitorSmartphoneIcon,
    key: 'guide',
    title: t('settingAgent.lobePet.download.title'),
  };

  return (
    <Flexbox data-testid={'agent-lobepet-page'} width={'100%'}>
      <Form
        collapsible={false}
        form={form}
        items={[settingsGroup, guideGroup]}
        itemsType={'group'}
        variant={'filled'}
        {...FORM_STYLE}
      />
    </Flexbox>
  );
});

AgentLobePet.displayName = 'AgentLobePet';

export default AgentLobePet;
