'use client';

import { Button, Flexbox, Tag, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { DownloadIcon, SparklesIcon } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { useHasActiveWorkspace } from '@/business/client/hooks/useHasActiveWorkspace';
import CopyableLabel from '@/components/CopyableLabel';
import { serverConfigSelectors, useServerConfigStore } from '@/store/serverConfig';

import {
  LOBE_PET_BANNER_MASCOT_URL,
  LOBE_PET_DOWNLOAD_URL,
  shouldShowLobePetCard,
} from './helpers';

const COMPACT = '@container (max-width: 560px)';

const styles = stylex.create({
  actions: {
    paddingBlockStart: '4px',
  },
  banner: {
    position: 'relative',
    overflow: 'hidden',
    containerType: 'inline-size',
    width: '100%',
    borderColor: `color-mix(in srgb, ${cssVar.colorInfo} 20%, ${cssVar.colorBorderSecondary})`,
    borderRadius: cssVar.borderRadiusLG,
    borderStyle: 'solid',
    borderWidth: '1px',
    backgroundImage: `linear-gradient(122deg, color-mix(in srgb, ${cssVar.colorInfo} 8%, ${cssVar.colorBgContainer}) 0%, color-mix(in srgb, ${cssVar.colorBgLayout} 55%, ${cssVar.colorBgContainer}) 52%, color-mix(in srgb, ${cssVar.colorInfo} 16%, ${cssVar.colorBgContainer}) 100%)`,
  },
  bubble: {
    position: 'absolute',
    insetBlockStart: '24px',
    insetInlineStart: '0',
    paddingBlock: '4px',
    paddingInline: '12px',
    borderColor: `color-mix(in srgb, ${cssVar.colorInfo} 22%, ${cssVar.colorBorderSecondary})`,
    borderTopLeftRadius: '12px',
    borderTopRightRadius: '12px',
    borderBottomRightRadius: '4px',
    borderBottomLeftRadius: '12px',
    borderStyle: 'solid',
    borderWidth: '1px',
    backgroundColor: `color-mix(in srgb, ${cssVar.colorBgElevated} 92%, transparent)`,
    boxShadow: cssVar.boxShadowTertiary,
    fontSize: '12px',
    fontWeight: 500,
    lineHeight: '20px',
    color: cssVar.colorText,
    whiteSpace: 'nowrap',
    pointerEvents: 'none',
  },
  content: {
    position: 'relative',
    zIndex: 1,
    flexGrow: 1,
    minWidth: 0,
    paddingBlock: '24px',
    paddingInline: '24px',
  },
  desc: {
    maxWidth: '460px',
    fontSize: '13px',
    lineHeight: '20px',
    color: cssVar.colorTextSecondary,
  },
  glow: {
    position: 'absolute',
    insetBlockEnd: '-36px',
    insetInlineEnd: '-16px',
    width: '220px',
    height: '220px',
    borderRadius: '999px',
    backgroundImage: `radial-gradient(circle, color-mix(in srgb, ${cssVar.colorInfo} 28%, transparent) 0%, transparent 70%)`,
    pointerEvents: 'none',
  },
  idCode: {
    fontFamily: cssVar.fontFamilyCode,
    fontSize: '12px',
    color: cssVar.colorTextSecondary,
  },
  idLabel: {
    fontSize: '12px',
    fontWeight: 500,
    color: cssVar.colorTextTertiary,
  },
  idPill: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '6px',
    height: '36px',
    paddingInline: '12px',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: cssVar.borderRadius,
    borderStyle: 'solid',
    borderWidth: '1px',
    backgroundColor: `color-mix(in srgb, ${cssVar.colorBgContainer} 84%, transparent)`,
  },
  inner: {
    display: 'flex',
    alignItems: 'stretch',
    justifyContent: 'space-between',
    gap: '16px',
  },
  link: {
    flexShrink: 0,
    textDecoration: 'none',
  },
  mascot: {
    position: 'relative',
    zIndex: 1,
    display: 'block',
    width: '154px',
    height: 'auto',
    objectFit: 'contain',
    userSelect: 'none',
    pointerEvents: 'none',
  },
  platform: {
    fontSize: '12px',
    color: cssVar.colorTextTertiary,
  },
  stage: {
    position: 'relative',
    display: { default: 'flex', [COMPACT]: 'none' },
    flexShrink: 0,
    alignItems: 'flex-end',
    justifyContent: 'flex-end',
    width: '264px',
    paddingBlockStart: '12px',
    paddingInlineEnd: '20px',
  },
  title: {
    margin: 0,
    fontSize: '18px',
    fontWeight: 600,
    lineHeight: '26px',
    letterSpacing: '-0.01em',
    color: cssVar.colorText,
  },
});

export interface AgentLobePetProps {
  agentId?: string;
}

/**
 * Compact, mascot-led LobePet companion banner rendered at the bottom of a personal
 * Agent's Character Card. Gated behind `lobe_pet` (`enableLobePet`) and hidden in team workspaces.
 */
const AgentLobePet = memo<AgentLobePetProps>(({ agentId }) => {
  const enableLobePet = useServerConfigStore(serverConfigSelectors.enableLobePet);
  const hasActiveWorkspace = useHasActiveWorkspace();
  const { t } = useTranslation('setting');

  if (!shouldShowLobePetCard(enableLobePet, hasActiveWorkspace, agentId) || !agentId) return null;

  return (
    <section
      {...stylex.props(styles.banner)}
      aria-label={t('settingAgent.lobePet.download.title')}
      data-testid={'agent-lobepet-card'}
    >
      <div {...stylex.props(styles.inner)}>
        <Flexbox className={stylex.props(styles.content).className} gap={12}>
          <Flexbox horizontal align={'center'} gap={8} wrap={'wrap'}>
            <Tag color={'info'} icon={<SparklesIcon size={'1em'} />} size={'small'}>
              {t('settingAgent.lobePet.badge')}
            </Tag>
            <span {...stylex.props(styles.platform)}>
              {t('settingAgent.lobePet.download.platforms')}
            </span>
          </Flexbox>

          <Flexbox gap={4}>
            <h3 {...stylex.props(styles.title)}>{t('settingAgent.lobePet.download.title')}</h3>
            <Text className={stylex.props(styles.desc).className}>
              {t('settingAgent.lobePet.download.desc')}
            </Text>
          </Flexbox>

          <Flexbox
            horizontal
            align={'center'}
            className={stylex.props(styles.actions).className}
            data-testid={'agent-lobepet-guide'}
            gap={12}
            wrap={'wrap'}
          >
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

            <div {...stylex.props(styles.idPill)}>
              <span {...stylex.props(styles.idLabel)}>{t('settingAgent.lobePet.agentId')}</span>
              <span {...stylex.props(styles.idCode)}>
                <CopyableLabel value={agentId} />
              </span>
            </div>
          </Flexbox>
        </Flexbox>

        <div {...stylex.props(styles.stage)} aria-hidden={'true'}>
          <div {...stylex.props(styles.glow)} />
          <span {...stylex.props(styles.bubble)}>{t('settingAgent.lobePet.bubble')}</span>
          <img
            {...stylex.props(styles.mascot)}
            alt={''}
            draggable={false}
            src={LOBE_PET_BANNER_MASCOT_URL}
          />
        </div>
      </div>
    </section>
  );
});

AgentLobePet.displayName = 'AgentLobePet';

export default AgentLobePet;
