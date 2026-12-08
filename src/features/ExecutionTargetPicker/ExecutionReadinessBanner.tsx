'use client';

import { isManagedCloudDevice } from '@lobechat/types';
import { Button, Flexbox, Icon, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { AlertTriangleIcon, ArrowRightIcon, BoxIcon, CloudIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { buildAgentProfileTabPath } from '@/features/AgentProfileTabs/tabOptions';
import { useProfileExecutionTarget } from '@/features/HeterogeneousAgent/ExecutionEnvironment/useProfileExecutionTarget';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { useAgentStore } from '@/store/agent';
import { useDeviceList } from '@/store/device';

import { devicePoolForAgent } from './index';

const styles = stylex.create({
  banner: {
    alignItems: 'center',
    borderRadius: cssVar.borderRadiusLG,
    borderStyle: 'solid',
    borderWidth: 1,
    display: 'flex',
    flexWrap: 'wrap',
    gap: 12,
    justifyContent: 'space-between',
    paddingBlock: 10,
    paddingInline: 14,
    width: '100%',
  },
  bannerNeutral: {
    backgroundColor: cssVar.colorFillQuaternary,
    borderColor: cssVar.colorBorderSecondary,
  },
  bannerWarning: {
    backgroundColor: cssVar.colorWarningBg,
    borderColor: cssVar.colorWarningBorder,
  },
  iconNeutral: {
    color: cssVar.colorTextSecondary,
    flexShrink: 0,
  },
  iconWarning: {
    color: cssVar.colorWarning,
    flexShrink: 0,
  },
});

export interface ExecutionReadinessBannerProps {
  agentId: string;
}

/**
 * Contextual readiness notice for unattended surfaces (IM bots, automations, webhooks):
 * renders only when the agent's execution target carries a real unattended-run risk
 * (personal computer that pauses when offline, or an ephemeral sandbox).
 */
const ExecutionReadinessBanner = ({ agentId }: ExecutionReadinessBannerProps) => {
  const { t } = useTranslation(['setting', 'chat']);
  const navigate = useWorkspaceAwareNavigate();
  const executionTarget = useProfileExecutionTarget(agentId);
  const isWorkspaceAgent = useAgentStore((s) => !!s.agentMap[agentId]?.workspaceId);
  const { data: devices } = useDeviceList();

  if (!agentId || executionTarget.isPending) return null;

  const pool = devicePoolForAgent(devices, isWorkspaceAgent);
  const boundDevice =
    executionTarget.target === 'device'
      ? pool.find((d) => d.deviceId === executionTarget.deviceId)
      : undefined;

  const isCloud = !!boundDevice && isManagedCloudDevice(boundDevice);
  const isNone = executionTarget.target === 'none';

  // Already hosted on an always-wakeable Cloud Machine, or intentionally chat-only:
  // stay quiet instead of adding banner noise.
  if (isCloud || isNone) return null;

  const openEnvironment = () => navigate(buildAgentProfileTabPath(agentId, 'environment'));

  if (executionTarget.target === 'sandbox') {
    return (
      <div {...stylex.props(styles.banner, styles.bannerNeutral)}>
        <Flexbox
          horizontal
          align={'center'}
          flex={1}
          gap={10}
          style={{ fontSize: 13, minWidth: 200 }}
        >
          <Icon icon={BoxIcon} {...stylex.props(styles.iconNeutral)} />
          <Flexbox gap={2} style={{ minWidth: 0 }}>
            <Text fontSize={13} weight={500}>
              {t('settingAgent.readiness.sandboxTitle')}
            </Text>
            <Text fontSize={12} type={'secondary'}>
              {t('settingAgent.readiness.sandboxDesc')}
            </Text>
          </Flexbox>
        </Flexbox>
        <Button
          icon={<Icon icon={CloudIcon} />}
          size={'small'}
          variant={'ghost'}
          onClick={openEnvironment}
        >
          {t('settingAgent.readiness.switchToCloud')}
        </Button>
      </div>
    );
  }

  const deviceName =
    executionTarget.target === 'local'
      ? t('chat:heteroAgent.executionTarget.local')
      : boundDevice?.friendlyName ||
        boundDevice?.hostname ||
        t('chat:heteroAgent.executionTarget.auto');

  return (
    <div {...stylex.props(styles.banner, styles.bannerWarning)}>
      <Flexbox
        horizontal
        align={'center'}
        flex={1}
        gap={10}
        style={{ fontSize: 13, minWidth: 200 }}
      >
        <Icon icon={AlertTriangleIcon} {...stylex.props(styles.iconWarning)} />
        <Flexbox gap={2} style={{ minWidth: 0 }}>
          <Text fontSize={13} weight={500}>
            {t('settingAgent.readiness.localTitle', { name: deviceName })}
          </Text>
          <Text fontSize={12} type={'secondary'}>
            {t('settingAgent.readiness.localDesc')}
          </Text>
        </Flexbox>
      </Flexbox>
      <Button icon={<Icon icon={ArrowRightIcon} />} size={'small'} onClick={openEnvironment}>
        {t('settingAgent.readiness.switchToCloud')}
      </Button>
    </div>
  );
};

export default ExecutionReadinessBanner;
