'use client';

import { Button, Flexbox, Tag, Text } from '@lobehub/ui';
import { Form, type FormGroupItem, useForm } from '@lobehub/ui/form';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { DownloadIcon, MonitorSmartphoneIcon } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { useHasActiveWorkspace } from '@/business/client/hooks/useHasActiveWorkspace';
import CopyableLabel from '@/components/CopyableLabel';
import { FORM_STYLE } from '@/const/layoutTokens';
import { serverConfigSelectors, useServerConfigStore } from '@/store/serverConfig';

import { LOBE_PET_DOWNLOAD_URL, shouldShowLobePetCard } from './helpers';

const styles = stylex.create({
  agentIdRow: {
    paddingBlockStart: '16px',
    borderBlockStartColor: cssVar.colorBorderSecondary,
    borderBlockStartStyle: 'solid',
    borderBlockStartWidth: '1px',
  },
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

export interface AgentLobePetProps {
  agentId?: string;
}

/**
 * LobePet desktop companion download & binding guide rendered at the bottom of a personal
 * Agent's Character Card. Gated behind the `lobe_pet` runtime feature flag (`enableLobePet`)
 * and hidden inside team workspaces.
 */
const AgentLobePet = memo<AgentLobePetProps>(({ agentId }) => {
  const enableLobePet = useServerConfigStore(serverConfigSelectors.enableLobePet);
  const hasActiveWorkspace = useHasActiveWorkspace();
  const { t } = useTranslation('setting');
  const form = useForm();

  if (!shouldShowLobePetCard(enableLobePet, hasActiveWorkspace, agentId) || !agentId) return null;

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

        <Flexbox
          horizontal
          align={'center'}
          className={stylex.props(styles.agentIdRow).className}
          gap={16}
          justify={'space-between'}
          wrap={'wrap'}
        >
          <Flexbox gap={2}>
            <Text fontSize={13} weight={500}>
              {t('settingAgent.lobePet.agentId')}
            </Text>
            <Text fontSize={12} type={'secondary'}>
              {t('settingAgent.lobePet.agentIdDesc')}
            </Text>
          </Flexbox>
          <div {...stylex.props(styles.code)}>
            <CopyableLabel value={agentId} />
          </div>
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
    <Flexbox data-testid={'agent-lobepet-card'} width={'100%'}>
      <Form
        collapsible={false}
        form={form}
        items={[guideGroup]}
        itemsType={'group'}
        variant={'filled'}
        {...FORM_STYLE}
      />
    </Flexbox>
  );
});

AgentLobePet.displayName = 'AgentLobePet';

export default AgentLobePet;
