'use client';

import { DOWNLOAD_URL, isDesktop } from '@lobechat/const';
import { ICON_SIZE } from '@lobechat/const/iconSize';
import { HETEROGENEOUS_TYPE_LABELS } from '@lobechat/heterogeneous-agents';
import { ActionIcon, Button, Flexbox, Icon, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { ExternalLinkIcon, LaptopIcon, XIcon } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { devicePoolForAgent } from '@/features/ExecutionTargetPicker';
import { useAgentStore } from '@/store/agent';
import { useDeviceList } from '@/store/device';
import { useGlobalStore } from '@/store/global';
import { systemStatusSelectors } from '@/store/global/selectors';
import { densityTokens } from '@/styles/density.stylex';

import { shouldShowConnectLocalHint } from './shouldShow';

const DISMISS_ID = 'agent-home:connect-local-computer';

const styles = stylex.create({
  card: {
    backgroundColor: cssVar.colorFillQuaternary,
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: cssVar.borderRadiusLG,
    borderStyle: 'solid',
    borderWidth: 1,
    padding: densityTokens['--lobe-density-content-gap'],
    width: '100%',
  },
  icon: {
    color: cssVar.colorTextSecondary,
    flex: 'none',
    marginBlockStart: 2,
  },
});

/**
 * Points a web user of an external coding agent (Codex, Claude Code) at the
 * desktop app: once it is installed and signed in, their own computer shows up
 * in the composer's device picker next to the cloud machine.
 */
const ConnectLocalComputerHint = memo(() => {
  const { t } = useTranslation('chat');
  const agent = useAgentStore((s) => (s.activeAgentId ? s.agentMap[s.activeAgentId] : undefined));
  const heteroType = agent?.agencyConfig?.heterogeneousProvider?.type;
  const isWorkspaceAgent = !!agent?.workspaceId;
  const { data: devices, isConfirmed } = useDeviceList();
  const dismissed = useGlobalStore(systemStatusSelectors.isBannerDismissed(DISMISS_ID));
  const updateSystemStatus = useGlobalStore((s) => s.updateSystemStatus);

  const visible = shouldShowConnectLocalHint({
    devices: devicePoolForAgent(devices, isWorkspaceAgent),
    dismissed,
    isConfirmed,
    isDesktop,
    isHetero: !!heteroType,
    isWorkspaceAgent,
  });
  if (!visible || !heteroType) return null;

  const agentLabel =
    HETEROGENEOUS_TYPE_LABELS[heteroType as keyof typeof HETEROGENEOUS_TYPE_LABELS] ?? heteroType;

  const dismiss = () => {
    const current = useGlobalStore.getState().status.dismissedBannerIds || [];
    if (!current.includes(DISMISS_ID)) {
      updateSystemStatus({ dismissedBannerIds: [...current, DISMISS_ID] });
    }
  };

  return (
    <Flexbox horizontal align={'flex-start'} gap={12} {...stylex.props(styles.card)}>
      <Icon icon={LaptopIcon} size={ICON_SIZE.lg} {...stylex.props(styles.icon)} />
      <Flexbox flex={1} gap={4} style={{ minWidth: 0 }}>
        <Text weight={500}>{t('agentHome.connectLocal.title', { agent: agentLabel })}</Text>
        <Text fontSize={13} type={'secondary'}>
          {t('agentHome.connectLocal.desc', { agent: agentLabel })}
        </Text>
        <Flexbox horizontal style={{ marginBlockStart: 8 }}>
          <Button
            href={DOWNLOAD_URL.default}
            icon={<Icon icon={ExternalLinkIcon} />}
            iconPosition={'end'}
            size={'small'}
            target={'_blank'}
          >
            {t('agentHome.connectLocal.download')}
          </Button>
        </Flexbox>
      </Flexbox>
      <ActionIcon
        icon={XIcon}
        size={'small'}
        title={t('agentHome.connectLocal.dismiss')}
        onClick={dismiss}
      />
    </Flexbox>
  );
});

ConnectLocalComputerHint.displayName = 'ConnectLocalComputerHint';

export default ConnectLocalComputerHint;
