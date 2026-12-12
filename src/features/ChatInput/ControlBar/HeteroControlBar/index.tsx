'use client';

import { isDesktop } from '@lobechat/const';
import {
  type HeterogeneousAgentRuntimeState,
  type HeterogeneousAgentRuntimeStatus,
  useWatchBroadcast,
} from '@lobechat/electron-client-ipc';
import { Flexbox, Icon, Tooltip } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import {
  ActivityIcon,
  CircleAlertIcon,
  type LucideIcon,
  RadioTowerIcon,
  TimerResetIcon,
} from 'lucide-react';
import { memo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import AccountPoolQuotaMenu from '@/business/client/accountPool/AccountPoolQuotaMenu';
import { useAccountPoolRouting } from '@/business/client/accountPool/useAccountPoolRouting';
import ChatInputCredits from '@/business/client/features/ChatInputCredits';
import { useHeteroQuotaMenu } from '@/business/client/heteroQuota/useHeteroQuotaMenu';
import { SkeletonBar } from '@/components/Skeleton';
import DeviceSwitcher from '@/features/ChatInput/ControlBar/DeviceSwitcher';
import DeviceWakeHint from '@/features/ChatInput/ControlBar/DeviceWakeHint';
import WorkspaceControls from '@/features/ChatInput/ControlBar/WorkspaceControls';
import { useAgentId } from '@/features/ChatInput/hooks/useAgentId';
import { useChatInputResourceAccess } from '@/features/ChatInput/hooks/useChatInputResourceAccess';
import { useTopicId } from '@/features/ChatInput/hooks/useTopicId';
import { resolveExecutionTarget } from '@/helpers/executionTarget';
import { useEffectiveAgencyConfig } from '@/hooks/useEffectiveAgencyConfig';
import { useAgentStore } from '@/store/agent';
import { agentByIdSelectors } from '@/store/agent/selectors';

import PermissionModeSelector from './PermissionMode';
import PlanModeSwitch from './PlanMode';
import {
  AntigravityQuotaMenu,
  ClaudeCodeQuotaMenu,
  CodexQuotaMenu,
  KimiCodeQuotaMenu,
} from './QuotaMenu';

const styles = stylex.create({
  // Pinned to the same 28px row as the plain ControlBar so the composer footer
  // keeps its rhythm regardless of which chips render. `flex: none` matters:
  // the bar sits in a column flex parent and would otherwise shrink to the
  // (compact) chips' min-content height.
  bar: {
    containerName: 'runtimebar',
    containerType: 'inline-size',
    flex: 'none',
    height: '28px',
    paddingBlock: '0',
    paddingInline: '4px',
  },
  fullAccess: {
    cursor: 'default',
    display: 'flex',
    flex: 'none',
    gap: '6px',
    alignItems: 'center',
    paddingBlock: '2px',
    paddingInline: '4px',
    borderRadius: '4px',
    fontSize: '12px',
    color: cssVar.colorTextSecondary,
    whiteSpace: 'nowrap',
  },
  // On a narrow bar the "full access" badge collapses to just its icon — the
  // hover tooltip still spells it out. Saves a chunk of horizontal space that
  // the truncating workspace cluster can use instead.
  fullAccessLabel: {
    display: {
      'default': null,
      '@container runtimebar (width < 600px)': 'none',
    },
  },
  // Mirror RuntimeConfig: the workspace cluster shrinks then scrolls horizontally
  // (hidden scrollbar) instead of wrapping each chip's text on narrow screens.
  leftGroup: {
    'scrollbarWidth': 'none',
    'overflowX': 'auto',
    'overflowY': 'hidden',
    'flex': '1',
    'minWidth': '0',
    '::-webkit-scrollbar': { display: 'none' },
  },
  rightGroup: { flex: 'none' },
  sdkRuntime: {
    cursor: 'default',
    display: 'flex',
    flex: 'none',
    gap: '6px',
    alignItems: 'center',
    paddingBlock: '2px',
    paddingInline: '4px',
    borderRadius: '4px',
    fontSize: '12px',
    color: cssVar.colorInfo,
    whiteSpace: 'nowrap',
    backgroundColor: `color-mix(in srgb, ${cssVar.colorInfoBg} 55%, transparent)`,
    backgroundImage: 'none',
  },
  sdkRuntimeClosing: {
    color: cssVar.colorTextDescription,
    backgroundColor: cssVar.colorFillQuaternary,
    backgroundImage: 'none',
  },
  sdkRuntimeError: {
    color: cssVar.colorError,
    backgroundColor: `color-mix(in srgb, ${cssVar.colorErrorBg} 55%, transparent)`,
    backgroundImage: 'none',
  },
  sdkRuntimeIdle: {
    color: cssVar.colorTextSecondary,
    backgroundColor: cssVar.colorFillQuaternary,
    backgroundImage: 'none',
  },
  sdkRuntimeMonitoring: {
    color: cssVar.colorWarning,
    backgroundColor: `color-mix(in srgb, ${cssVar.colorWarningBg} 55%, transparent)`,
    backgroundImage: 'none',
  },
  sdkRuntimeStale: {
    color: cssVar.colorWarning,
    backgroundColor: `color-mix(in srgb, ${cssVar.colorWarningBg} 55%, transparent)`,
    backgroundImage: 'none',
  },
});

const visibleSdkRuntimeStates = new Set<HeterogeneousAgentRuntimeState>([
  'starting',
  'running',
  'monitoring',
  'idle',
  'stale',
  'closing',
  'error',
]);

// States without an entry keep the base `sdkRuntime` (info) styling.
const sdkRuntimeStateStyles: Partial<Record<HeterogeneousAgentRuntimeState, stylex.StyleXStyles>> =
  {
    closing: styles.sdkRuntimeClosing,
    error: styles.sdkRuntimeError,
    idle: styles.sdkRuntimeIdle,
    monitoring: styles.sdkRuntimeMonitoring,
    stale: styles.sdkRuntimeStale,
  };

// States without an entry fall back to `ActivityIcon`.
const sdkRuntimeStateIcons: Partial<Record<HeterogeneousAgentRuntimeState, LucideIcon>> = {
  closing: TimerResetIcon,
  idle: TimerResetIcon,
  monitoring: RadioTowerIcon,
};

/**
 * Same 28px row as the loaded bar: the workspace / device chip on the left and,
 * on desktop once config is known, the full-access badge on the right. Keeps the
 * composer from jumping while access or agent config resolve.
 */
const HeteroControlBarSkeleton = ({ showRight }: { showRight?: boolean }) => (
  <Flexbox
    aria-busy
    horizontal
    align={'center'}
    className={stylex.props(styles.bar).className}
    data-testid={'hetero-control-bar-skeleton'}
    gap={4}
    justify={'space-between'}
  >
    <SkeletonBar height={22} radius={4} width={100} />
    {showRight && <SkeletonBar height={22} radius={4} width={80} />}
  </Flexbox>
);

interface HeteroControlBarProps {
  /** The selected cloud machine is waking up; says so next to the device chip. */
  deviceWaking?: boolean;
}

const HeteroControlBar = memo<HeteroControlBarProps>(({ deviceWaking }) => {
  const { t: tChat } = useTranslation('chat');
  const agentId = useAgentId();
  const topicId = useTopicId();
  const { canConfigureResource, isAccessLoading } = useChatInputResourceAccess();
  const [runtimeStatus, setRuntimeStatus] = useState<HeterogeneousAgentRuntimeStatus>();

  useWatchBroadcast('heteroAgentRuntimeStatus', (status) => {
    if (status.transport !== 'claude-sdk') return;
    setRuntimeStatus(status);
  });

  // All hooks must be called unconditionally (Rules of Hooks)
  const isLoading = useAgentStore(agentByIdSelectors.isAgentConfigLoadingById(agentId));
  // Effective config = shared row + this member's device override,
  // so the quota badges gate on where THIS member's run actually executes.
  const { agencyConfig, workspaceScoped } = useEffectiveAgencyConfig(agentId, { topicId });

  const heteroProvider = agencyConfig?.heterogeneousProvider;
  // Claude Code picks how it asks before acting, per topic.
  const permissionModeChip =
    heteroProvider?.type === 'claude-code' && agentId ? (
      <PermissionModeSelector agentId={agentId} topicId={topicId} />
    ) : null;
  // Codex gets a Plan switch beside its unchanged full access.
  const planModeSwitch =
    heteroProvider?.type === 'codex' && agentId ? (
      <PlanModeSwitch agentId={agentId} topicId={topicId} />
    ) : null;
  const executionTarget = resolveExecutionTarget(agencyConfig, {
    clientExecutionAvailable: isDesktop,
    isHetero: !!heteroProvider,
    workspaceScoped,
  });
  const isLocalHeteroExecution = executionTarget === 'local';
  // Subscription windows (5h / weekly) only exist when the CLI is signed into
  // a Claude / Codex account. API mode bills the bound provider key instead,
  // so the remaining-quota chip in the corner would be stale or empty.
  const isSubscriptionAuth = (heteroProvider?.authMode ?? 'subscription') === 'subscription';
  const shouldShowApiCredits = heteroProvider?.authMode === 'api';
  // A pool-bound agent's runs take a pool account on whichever device holds
  // it, so its quota is the pool's, not this device's login.
  const { routed: poolRouted } = useAccountPoolRouting(agencyConfig);
  const accountPoolQuotaMenu =
    poolRouted && isSubscriptionAuth && agentId && agencyConfig?.accountPoolId && heteroProvider ? (
      <AccountPoolQuotaMenu
        agentId={agentId}
        poolId={agencyConfig.accountPoolId}
        providerType={heteroProvider.type}
      />
    ) : null;
  // An explicit bound device (including web's device-upgraded "local" pick)
  // samples quota through the gateway; `auto` has no concrete device to ask
  // and the cloud sandbox has no sampler, so both stay quota-less.
  const quotaDeviceId = executionTarget === 'device' ? agencyConfig?.boundDeviceId : undefined;
  // Runs the deployment pays for with its own allowance show that allowance, not the device login's.
  const deploymentQuotaMenu = useHeteroQuotaMenu({
    agentId,
    deviceId: quotaDeviceId,
    executionTarget,
    providerType: heteroProvider?.type,
  });
  const poolQuotaMenu = accountPoolQuotaMenu ?? (isSubscriptionAuth ? deploymentQuotaMenu : null);
  const shouldShowClaudeQuota =
    !poolQuotaMenu &&
    isSubscriptionAuth &&
    heteroProvider?.type === 'claude-code' &&
    (isLocalHeteroExecution || !!quotaDeviceId);
  const shouldShowCodexQuota =
    !poolQuotaMenu &&
    isSubscriptionAuth &&
    heteroProvider?.type === 'codex' &&
    (isLocalHeteroExecution || !!quotaDeviceId);
  // Kimi Code carries no client-side auth mode: whether the login is a
  // subscription is only knowable from the sampled snapshot, so gate exactly
  // like Claude and let the snapshot's unavailable reason explain the rest.
  const shouldShowKimiCodeQuota =
    isSubscriptionAuth &&
    heteroProvider?.type === 'kimi-code' &&
    (isLocalHeteroExecution || !!quotaDeviceId);

  const shouldShowAntigravityQuota =
    isSubscriptionAuth &&
    heteroProvider?.type === 'antigravity' &&
    (isLocalHeteroExecution || !!quotaDeviceId);

  if (isAccessLoading) return <HeteroControlBarSkeleton />;

  // A can-use collaborator may choose only their execution device; working
  // directory, git, provider quota and runtime details remain author/editor config.
  if (!canConfigureResource) {
    if (!agentId || isLoading) return <HeteroControlBarSkeleton />;
    return (
      <Flexbox
        horizontal
        align={'center'}
        className={stylex.props(styles.bar).className}
        justify={'space-between'}
      >
        <Flexbox
          horizontal
          align={'center'}
          className={stylex.props(styles.leftGroup).className}
          gap={4}
        >
          <DeviceSwitcher agentId={agentId} />
          {deviceWaking && <DeviceWakeHint />}
        </Flexbox>
        <Flexbox horizontal align={'center'} gap={4}>
          {permissionModeChip}
          {planModeSwitch}
          {shouldShowApiCredits && <ChatInputCredits />}
        </Flexbox>
      </Flexbox>
    );
  }

  // On web there's no full-access badge / skeleton — just the workspace
  // controls (the cloud repo switcher is rendered inside WorkspaceControls)
  // plus the Claude quota badge when the run executes on a bound device that
  // can sample it. The CLI model + thinking-effort selector now lives in the
  // input's bottom-left action bar (see HeterogeneousChatInput), not here.
  if (!isDesktop) {
    if (!agentId) return null;
    return (
      <Flexbox
        horizontal
        align={'center'}
        className={stylex.props(styles.bar).className}
        justify={'space-between'}
      >
        <Flexbox
          horizontal
          align={'center'}
          className={stylex.props(styles.leftGroup).className}
          gap={4}
        >
          <WorkspaceControls alwaysShowWorkspace agentId={agentId} deviceWaking={deviceWaking} />
        </Flexbox>
        {(permissionModeChip ||
          planModeSwitch ||
          shouldShowApiCredits ||
          poolQuotaMenu ||
          (shouldShowClaudeQuota && quotaDeviceId) ||
          (shouldShowCodexQuota && quotaDeviceId) ||
          (shouldShowKimiCodeQuota && quotaDeviceId) ||
          (shouldShowAntigravityQuota && quotaDeviceId)) && (
          <Flexbox
            horizontal
            align={'center'}
            className={stylex.props(styles.rightGroup).className}
            gap={4}
          >
            {permissionModeChip}
            {planModeSwitch}
            {shouldShowApiCredits && <ChatInputCredits />}
            {poolQuotaMenu}
            {shouldShowAntigravityQuota && quotaDeviceId && (
              <AntigravityQuotaMenu
                command={heteroProvider?.command}
                deviceId={quotaDeviceId}
                env={heteroProvider?.env}
              />
            )}
            {shouldShowClaudeQuota && quotaDeviceId && (
              <ClaudeCodeQuotaMenu deviceId={quotaDeviceId} env={heteroProvider?.env} />
            )}
            {shouldShowCodexQuota && quotaDeviceId && (
              <CodexQuotaMenu
                command={heteroProvider?.command}
                deviceId={quotaDeviceId}
                env={heteroProvider?.env}
              />
            )}
            {shouldShowKimiCodeQuota && quotaDeviceId && (
              <KimiCodeQuotaMenu deviceId={quotaDeviceId} env={heteroProvider?.env} />
            )}
          </Flexbox>
        )}
      </Flexbox>
    );
  }

  if (!agentId || isLoading) return <HeteroControlBarSkeleton showRight />;

  const fullAccessBadge = (
    <div {...stylex.props(styles.fullAccess)}>
      <Icon icon={CircleAlertIcon} />
      <span {...stylex.props(styles.fullAccessLabel)}>{tChat('heteroAgent.fullAccess.label')}</span>
    </div>
  );
  const shouldShowSdkRuntime =
    heteroProvider?.type === 'claude-code' &&
    isLocalHeteroExecution &&
    runtimeStatus?.transport === 'claude-sdk' &&
    visibleSdkRuntimeStates.has(runtimeStatus.state);
  const sdkRuntimeState = runtimeStatus?.state;
  const sdkRuntimeClassName = sdkRuntimeState ? sdkRuntimeStateStyles[sdkRuntimeState] : undefined;
  const sdkRuntimeIcon = (sdkRuntimeState && sdkRuntimeStateIcons[sdkRuntimeState]) ?? ActivityIcon;
  const sdkRuntimeBadge = shouldShowSdkRuntime ? (
    <Tooltip
      title={tChat('heteroAgent.claudeSdkRuntime.tooltip', {
        count: runtimeStatus.activeTasks.length,
        state: tChat(`heteroAgent.claudeSdkRuntime.state.${runtimeStatus.state}`),
      })}
    >
      <div {...stylex.props(styles.sdkRuntime, sdkRuntimeClassName)}>
        <Icon icon={sdkRuntimeIcon} />
        <span {...stylex.props(styles.fullAccessLabel)}>
          {tChat(`heteroAgent.claudeSdkRuntime.state.${runtimeStatus.state}`)}
        </span>
      </div>
    </Tooltip>
  ) : null;

  return (
    <Flexbox
      horizontal
      align={'center'}
      className={stylex.props(styles.bar).className}
      justify={'space-between'}
    >
      <Flexbox
        horizontal
        align={'center'}
        className={stylex.props(styles.leftGroup).className}
        gap={4}
      >
        <WorkspaceControls alwaysShowWorkspace agentId={agentId} deviceWaking={deviceWaking} />
      </Flexbox>
      <Flexbox
        horizontal
        align={'center'}
        className={stylex.props(styles.rightGroup).className}
        gap={4}
      >
        {shouldShowApiCredits && <ChatInputCredits />}
        {shouldShowAntigravityQuota && (
          <AntigravityQuotaMenu
            command={heteroProvider?.command}
            deviceId={quotaDeviceId}
            env={heteroProvider?.env}
          />
        )}
        {shouldShowCodexQuota && (
          <CodexQuotaMenu
            command={heteroProvider?.command}
            deviceId={quotaDeviceId}
            env={heteroProvider?.env}
          />
        )}
        {shouldShowKimiCodeQuota && (
          <KimiCodeQuotaMenu deviceId={quotaDeviceId} env={heteroProvider?.env} />
        )}
        {shouldShowClaudeQuota && (
          <ClaudeCodeQuotaMenu deviceId={quotaDeviceId} env={heteroProvider?.env} />
        )}
        {poolQuotaMenu}
        {sdkRuntimeBadge}
        {planModeSwitch}
        {permissionModeChip ?? (
          <Tooltip title={tChat('heteroAgent.fullAccess.tooltip')}>{fullAccessBadge}</Tooltip>
        )}
      </Flexbox>
    </Flexbox>
  );
});

HeteroControlBar.displayName = 'HeteroControlBar';

export default HeteroControlBar;
