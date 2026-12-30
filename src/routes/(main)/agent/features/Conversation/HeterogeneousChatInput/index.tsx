'use client';

import { HETEROGENEOUS_TYPE_LABELS } from '@lobechat/heterogeneous-agents';
import { isHeteroSelectorAvailable, isManagedCloudDevice } from '@lobechat/types';
import { type ChatInputActionsProps } from '@lobehub/editor/react';
import { Alert, Button, Flexbox } from '@lobehub/ui';
import { memo, type ReactNode, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useHeteroDeviceBrainHint } from '@/business/client/heteroQuota/useHeteroDeviceBrainHint';
import { useHeteroSandboxPlanCoverage } from '@/business/client/heteroQuota/useHeteroSandboxPlanCoverage';
import { useHeteroAgentCloudConfig } from '@/business/client/hooks/useHeteroAgentCloudConfig';
import { isDesktop } from '@/const/version';
import { type ActionKeys } from '@/features/ChatInput';
import { DevicePickerOpenContext } from '@/features/ChatInput/ControlBar/devicePickerOpen';
import HeteroControlBar from '@/features/ChatInput/ControlBar/HeteroControlBar';
import HeteroModel from '@/features/ChatInput/ControlBar/HeteroModel';
import { stagedProjectDirectoryIdSelector } from '@/features/ChatInput/ControlBar/useProjectTopicDirectory';
import CodexLoginCard from '@/features/CodexHostedLogin/CodexLoginCard';
import { openCodexSignInModal } from '@/features/CodexHostedLogin/CodexSignInModal';
import { ChatInput } from '@/features/Conversation';
import { contextSelectors, useConversationStore } from '@/features/Conversation/store';
import { useProviderBindingValidation } from '@/features/HeterogeneousAgent/hooks/useProviderBinding';
import { useManagedDeviceWake } from '@/features/WorkingDirectory/sources/useManagedDeviceWake';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { resolveExecutionTarget } from '@/helpers/executionTarget';
import { resolveProviderBindingGuard } from '@/helpers/providerBinding';
import { useEffectiveAgencyConfig } from '@/hooks/useEffectiveAgencyConfig';
import { useRemoteAgentDeviceGuard } from '@/hooks/useRemoteAgentDeviceGuard';
import { agentQuotaSelectors, useAgentQuotaStore } from '@/store/agentQuota';
import { useChatStore } from '@/store/chat';
import { deviceSelectors, useDeviceStore } from '@/store/device';
import { useProjectDirectoryStore } from '@/store/projectWorkingDirectory';

import ApiModeModelBar from './ApiModeModelBar';
import { resolveCodexLoginNotice } from './codexLoginNotice';
import { resolveDeviceSelectionGap } from './deviceSelectionGap';
import HeteroPlus from './HeteroPlus';
import ScheduledSendChip from './ScheduledSendChip';
import { shouldShowHeteroModelSelector } from './shouldShowHeteroModelSelector';

// Heterogeneous agents (e.g. Claude Code) bring their own toolchain and memory,
// so most LobeHub-side pickers don't apply — no built-in left action fits, and
// the bar is composed entirely from `extraActionItems`: a hetero-only `+` menu
// (uploads, formatting toolbar, "Send later"), then the CLI model + thinking-effort
// selector. Both sit in the input's bottom-left corner, where the agent composer
// puts its `+` and model picker, rather than off in the control-bar strip below.
const leftActions: ActionKeys[] = [];
// Voice messages are transcribed before they reach the CLI, so they sit beside Send like on the
// agent composer. Hidden while the input is blocked: a recording could not be sent anyway.
const rightActions: ActionKeys[] = ['voiceMessage'];
const blockedRightActions: ActionKeys[] = [];

/**
 * GuardBanner
 *
 * A deliberately thin, single-line notice that sits just above the input. We
 * fold the headline and the hint onto one line (no separate `description`
 * block, no oversized 24px icon) so the guard stays a compact strip instead of
 * eating a chunk of the conversation area. It is a blocking state, not an
 * emergency, so the strip stays neutral (`secondary`) rather than yellow.
 *
 * Rendered through `ChatInput`'s `notices` slot, which places it at the top of
 * the composer's floating stack: above the run-status tray, and with no inline
 * padding or width cap of its own so its edges land on the input's edges.
 */
const GuardBanner = memo<{
  action?: ReactNode;
  hint?: string;
  title: string;
}>(({ title, hint, action }) => (
  <Flexbox paddingBlock={'0 8px'}>
    <Alert
      action={action}
      type={'secondary'}
      title={
        <Flexbox horizontal align={'baseline'} gap={6} style={{ flexWrap: 'wrap' }}>
          <span>{title}</span>
          {hint && <span style={{ fontWeight: 400, opacity: 0.75 }}>{hint}</span>}
        </Flexbox>
      }
    />
  </Flexbox>
));

GuardBanner.displayName = 'GuardBanner';

/**
 * HeterogeneousChatInput
 *
 * Simplified ChatInput for heterogeneous agents (Claude Code, etc.).
 * Keeps only: text input, attachments, typo toggle, send button, and a
 * working-directory picker — no model/tools/memory/KB/MCP/runtime-mode.
 *
 * In cloud (web) mode, shows a configuration prompt and disables the input
 * until the user sets up their cloud credentials in agent profile.
 */
const HeterogeneousChatInput = memo(() => {
  const { t } = useTranslation('chat');
  // Scope every hetero check to the conversation's agent. Passing `agentId`
  // into the cloud-credential and device guards keeps them validating the same
  // agent that `agencyConfig`/`isDeviceExecution` are computed from, instead of
  // the global (hijack-prone) active agent.
  const agentId = useConversationStore(contextSelectors.agentId);
  // The conversation's own topic: a side-by-side pane must gate on its topic's
  // device binding, not the main column's.
  const topicId = useConversationStore(contextSelectors.topicId);
  const { isConfigured, goToConfig } = useHeteroAgentCloudConfig(agentId);
  const navigate = useWorkspaceAwareNavigate();

  // Effective config = shared row + this member's per-agent device override
  // — the raw shared `agencyConfig` may carry another member's
  // device pick, which would drive the guard/model-selector gates off the
  // wrong machine.
  // While the preference is loading, the merged config may still reflect only
  // the shared row — hold the input closed (below) instead of gating device
  // runs off a value that can flip once the override arrives.
  const scopeTopicId = topicId ?? null;
  const { agencyConfig, canSelectExecutionTarget, isPreferenceLoading, workspaceScoped } =
    useEffectiveAgencyConfig(agentId, {
      topicId: scopeTopicId,
    });
  const heterogeneousProvider = agencyConfig?.heterogeneousProvider;
  const providerType = heterogeneousProvider?.type;
  const isApiAuth = heterogeneousProvider?.authMode === 'api';
  const providerApiConfig =
    isApiAuth &&
    heterogeneousProvider.apiConfig &&
    heterogeneousProvider.apiConfig.source !== 'server-default'
      ? heterogeneousProvider.apiConfig
      : undefined;
  const apiConfigMissing = isApiAuth && !heterogeneousProvider.apiConfig;
  const executionTarget = resolveExecutionTarget(agencyConfig, {
    isHetero: !!providerType,
    clientExecutionAvailable: isDesktop,
    workspaceScoped,
  });
  const { error: apiBindingValidationError, isReady: isApiBindingStateReady } =
    useProviderBindingValidation(providerType, providerApiConfig);
  const stagedProjectDirectoryId = useChatStore(
    stagedProjectDirectoryIdSelector(agentId, scopeTopicId),
  );
  const stagedProjectDirectoryDeviceId = useProjectDirectoryStore((state) =>
    stagedProjectDirectoryId
      ? Object.values(state.directoriesMap)
          .flat()
          .find((directory) => directory.id === stagedProjectDirectoryId)?.deviceId
      : undefined,
  );
  const deviceSelectionGap = resolveDeviceSelectionGap({
    agencyConfig,
    executionTarget,
    providerType,
    stagedDirectoryDeviceId: stagedProjectDirectoryDeviceId,
  });
  const deviceSelectionRequired = !!deviceSelectionGap;

  const showHeteroModel =
    !isApiAuth &&
    isHeteroSelectorAvailable(providerType) &&
    shouldShowHeteroModelSelector({
      boundDeviceId: agencyConfig?.boundDeviceId,
      executionTarget,
      isDesktopClient: isDesktop,
      providerType,
    });
  const showApiModeModel = !!agentId && isApiAuth && executionTarget === 'local';
  const apiModeTargetUnsupported = isApiAuth && executionTarget !== 'local';
  const validateProviderBinding =
    (apiConfigMissing || !!providerApiConfig) && executionTarget === 'local';
  const { blocked: apiModeBindingBlocked, error: apiModeBindingError } =
    resolveProviderBindingGuard({
      active: validateProviderBinding,
      error: apiBindingValidationError,
      isReady: isApiBindingStateReady,
    });
  // The armed-schedule chip sits immediately after the `+` that armed it, so the
  // state and the control that produced it read as one unit.
  const extraActionItems = useMemo<ChatInputActionsProps['items']>(
    () => [
      {
        alwaysDisplay: true,
        children: <HeteroPlus providerType={providerType} />,
        key: 'heteroPlus',
      },
      { alwaysDisplay: true, children: <ScheduledSendChip />, key: 'scheduledSendChip' },
    ],
    [providerType],
  );

  // The model selector rides in the send-area prefix rather than the
  // (left-aligned) action bar, so it sits right next to Send — it qualifies the
  // run the send button is about to commit.
  const sendAreaPrefix = useMemo(
    () =>
      showApiModeModel ? (
        <ApiModeModelBar agentId={agentId} />
      ) : showHeteroModel ? (
        <HeteroModel />
      ) : undefined,
    [agentId, showApiModeModel, showHeteroModel],
  );

  // A run goes to an `lh connect` device when its execution target resolves to a
  // bound device (including desktop "local" opened from web). The
  // bound device must be online before we let the user send — guard it here
  // instead of failing at dispatch time.
  const isDeviceExecution = executionTarget === 'device' && !!agencyConfig?.boundDeviceId;

  const { deviceName, status, refresh } = useRemoteAgentDeviceGuard({
    agentId,
    enabled: isDeviceExecution,
    topicId: scopeTopicId,
  });

  // A sleeping managed cloud machine is woken as soon as this input needs it. Until it
  // is online the draft stays in the editor but cannot be sent, so the run is not
  // dispatched into a machine that is still booting. Waking has a cost and cannot be undone, so
  // it waits for the member's own device preference: until then `boundDeviceId` may be the
  // shared row's machine, not the one this member picked.
  const wakeEnabled = isDeviceExecution && !isPreferenceLoading;
  const wake = useManagedDeviceWake(wakeEnabled ? (agencyConfig?.boundDeviceId ?? '') : '');
  const deviceWaking = wakeEnabled && wake.status === 'waking';
  const deviceWakeStalled = wakeEnabled && (wake.status === 'starting' || wake.status === 'failed');
  // A persisted device row reads offline until the server confirms it, so a sleeping machine is
  // not yet known to be asleep: Send waits for that answer, silently, rather than dispatching
  // before the wake can start.
  const deviceWakeChecking = wakeEnabled && wake.status === 'checking';

  // In split Brain-Hand runs (execution on a local/private device or Cloud Sandbox while a coding
  // plan routes credentials through a separate Brain cloud machine), wake the Brain proactively
  // and surface its wake status beside the Hand's controls so users aren't left staring at an
  // online Hand while the Brain boots silently.
  const brainHint = useHeteroDeviceBrainHint({
    activeDeviceId: executionTarget === 'device' ? agencyConfig?.boundDeviceId : undefined,
    agentId,
    enabled:
      !isApiAuth &&
      !isPreferenceLoading &&
      !deviceSelectionRequired &&
      providerType === 'claude-code',
    executionTarget,
    providerType,
  });
  const { brainDeviceName, wakeDeviceId } = brainHint as {
    brainDeviceName?: string;
    wakeDeviceId?: string;
  };
  const splitBrainDeviceId =
    !isApiAuth &&
    !isPreferenceLoading &&
    !deviceSelectionRequired &&
    wakeDeviceId &&
    (executionTarget !== 'device' || wakeDeviceId !== agencyConfig?.boundDeviceId)
      ? wakeDeviceId
      : '';
  const brainWakeEnabled = Boolean(splitBrainDeviceId);
  const brainWake = useManagedDeviceWake(splitBrainDeviceId);
  const brainWaking = brainWakeEnabled && brainWake.status === 'waking';
  const brainWakeStalled =
    brainWakeEnabled && (brainWake.status === 'starting' || brainWake.status === 'failed');
  const brainWakeChecking = brainWakeEnabled && brainWake.status === 'checking';
  const resolvedBrainName = brainDeviceName || brainWake.deviceName;
  const brainWakeLabel = brainWaking
    ? resolvedBrainName
      ? t('platformAgent.deviceGuard.wakingNamed.title', { name: resolvedBrainName })
      : t('platformAgent.deviceGuard.wakingBrain.title')
    : undefined;

  const devicePickerOpen = useState(false);
  const [, setDevicePickerOpen] = devicePickerOpen;

  const goToAgentEngine = () => {
    if (agentId) navigate(`/agent/${agentId}/engine`);
  };

  const deviceBlocked =
    isDeviceExecution &&
    (status === 'device-offline' || status === 'platform-unavailable' || status === 'no-device');

  const renderDeviceGuard = () => {
    if (!deviceBlocked) return null;

    const device = deviceName || t('heteroAgent.executionTarget.unknownDevice');
    let title: string;
    let desc: string;

    if (status === 'no-device') {
      title = t('platformAgent.deviceGuard.noDevice.title');
      desc = t('platformAgent.deviceGuard.noDevice.desc');
    } else if (status === 'device-offline') {
      title = t('platformAgent.deviceGuard.deviceOffline.title', { name: device });
      desc = t('platformAgent.deviceGuard.deviceOffline.desc');
    } else {
      // `platform-unavailable` only arises for remote-typed agents (the guard's
      // capability check), so providerType is always set here — fall back safely.
      const name = (providerType && HETEROGENEOUS_TYPE_LABELS[providerType]) || providerType || '';
      title = t('platformAgent.deviceGuard.platformUnavailable.title', { device, name });
      desc = t('platformAgent.deviceGuard.platformUnavailable.desc');
    }

    return (
      <GuardBanner
        hint={desc}
        title={title}
        action={
          <Flexbox horizontal gap={4}>
            <Button size={'small'} variant={'secondary'} onClick={refresh}>
              {t('platformAgent.deviceGuard.refresh')}
            </Button>
            {/* The picker below the input also moves the open topic, which the
                agent's settings page does not. */}
            {canSelectExecutionTarget && (
              <Button size={'small'} variant={'primary'} onClick={() => setDevicePickerOpen(true)}>
                {t(
                  status === 'no-device'
                    ? 'platformAgent.deviceGuard.configure'
                    : 'platformAgent.deviceGuard.changeDevice',
                )}
              </Button>
            )}
          </Flexbox>
        }
      />
    );
  };

  const renderDeviceWakeGuard = () => {
    // Waking is routine, so the control bar says it quietly beside the device chip; only a wake
    // that went wrong is a warning here.
    const stalledWake = deviceWakeStalled ? wake : brainWakeStalled ? brainWake : undefined;
    if (!stalledWake) return null;

    // A refusal (no device time left, machine limit reached) is not cured by asking again: point
    // to usage instead of offering a retry.
    if (stalledWake.refusal) {
      return (
        <GuardBanner
          action={
            <Button size={'small'} variant={'primary'} onClick={() => navigate('/settings/usage')}>
              {t('heteroAgent.executionTarget.wakeUpgradeAction')}
            </Button>
          }
          title={t(
            stalledWake.refusal === 'funds'
              ? 'heteroAgent.executionTarget.wakeNoDeviceTime'
              : 'heteroAgent.executionTarget.wakeRunningLimit',
          )}
        />
      );
    }

    const kind = stalledWake.status === 'failed' ? 'wakeFailed' : 'wakeStarting';
    return (
      <GuardBanner
        hint={t(`platformAgent.deviceGuard.${kind}.desc`)}
        title={t(`platformAgent.deviceGuard.${kind}.title`)}
        action={
          <Button size={'small'} variant={'primary'} onClick={stalledWake.retry}>
            {t('platformAgent.deviceGuard.wakeRetry')}
          </Button>
        }
      />
    );
  };

  // Codex on a cloud machine runs on the login LobeHub keeps for this member. The notice never
  // blocks sending: the answer comes from the device, and a login made there by hand is reported late.
  const boundDeviceId = agencyConfig?.boundDeviceId;
  const boundDevice = useDeviceStore(deviceSelectors.getDeviceById(boundDeviceId));
  const codexLoginDeviceId =
    providerType === 'codex' &&
    !isApiAuth &&
    isDeviceExecution &&
    !isPreferenceLoading &&
    !deviceBlocked &&
    !deviceWaking &&
    !deviceWakeStalled &&
    boundDevice &&
    isManagedCloudDevice(boundDevice)
      ? boundDeviceId
      : undefined;
  const useFetchCodexDeviceLogin = useAgentQuotaStore((s) => s.useFetchCodexDeviceLogin);
  useFetchCodexDeviceLogin(agentId, codexLoginDeviceId);
  const codexLogin = useAgentQuotaStore(
    agentQuotaSelectors.codexDeviceLogin(agentId, codexLoginDeviceId),
  );
  // The sandbox signs Codex in with the same login, and has no other.
  const codexInSandbox =
    providerType === 'codex' &&
    !isApiAuth &&
    !isPreferenceLoading &&
    !deviceSelectionRequired &&
    executionTarget === 'sandbox';
  const useFetchCodexLogin = useAgentQuotaStore((s) => s.useFetchCodexLogin);
  useFetchCodexLogin(codexInSandbox);
  const codexSandboxLogin = useAgentQuotaStore(agentQuotaSelectors.codexLogin);
  const { blocksSending: codexLoginBlocked, notice: codexNotice } = resolveCodexLoginNotice(
    codexInSandbox ? codexSandboxLogin : codexLogin,
    { inSandbox: codexInSandbox },
  );

  const renderCodexLoginNotice = () =>
    codexNotice && (
      <Flexbox paddingBlock={'0 8px'}>
        <CodexLoginCard
          description={t(`codexLogin.notice.${codexNotice}.desc`)}
          title={t(`codexLogin.notice.${codexNotice}.title`)}
          actions={
            codexNotice !== 'updateRequired' && (
              <Button variant={'primary'} onClick={openCodexSignInModal}>
                {t(codexNotice === 'expired' ? 'codexLogin.signInAgain' : 'codexLogin.signIn')}
              </Button>
            )
          }
        />
      </Flexbox>
    );

  const coveredBySandboxCodingPlan = useHeteroSandboxPlanCoverage({
    agentId,
    enabled: !isDeviceExecution && !isApiAuth && providerType === 'claude-code',
    executionTarget,
    providerType,
  });
  const effectiveConfigured = isConfigured || coveredBySandboxCodingPlan;

  const renderCloudConfigGuard = () => {
    // Until the override loads, `isDeviceExecution` may be a false negative —
    // don't flash the cloud-config prompt for what turns out to be a device run.
    if (
      apiModeTargetUnsupported ||
      isPreferenceLoading ||
      deviceSelectionRequired ||
      isDeviceExecution ||
      effectiveConfigured
    ) {
      return null;
    }

    return (
      <GuardBanner
        hint={t('heteroAgent.cloudNotConfigured.desc')}
        title={t('heteroAgent.cloudNotConfigured.title')}
        action={
          <Button size={'small'} variant={'primary'} onClick={goToConfig}>
            {t('heteroAgent.cloudNotConfigured.action')}
          </Button>
        }
      />
    );
  };

  const renderApiModeTargetGuard = () => {
    if (!apiModeTargetUnsupported) return null;

    return (
      <GuardBanner
        hint={t('heteroAgent.apiMode.localOnly.desc')}
        title={t('heteroAgent.apiMode.localOnly.title')}
        action={
          <Button size={'small'} variant={'primary'} onClick={goToAgentEngine}>
            {t('platformAgent.deviceGuard.configure')}
          </Button>
        }
      />
    );
  };

  const renderApiModeBindingGuard = () => {
    if (!apiModeBindingError) return null;

    const title =
      apiModeBindingError.code === 'configMissing'
        ? t('heteroAgent.apiMode.configMissing')
        : apiModeBindingError.code === 'agentUnsupported'
          ? t('heteroAgent.apiMode.agentUnsupported', { name: providerType })
          : t(`heteroAgent.apiMode.${apiModeBindingError.code}`, apiModeBindingError);

    return (
      <GuardBanner
        title={title}
        action={
          <Button size={'small'} variant={'primary'} onClick={goToAgentEngine}>
            {t('platformAgent.deviceGuard.configure')}
          </Button>
        }
      />
    );
  };

  const renderDeviceSelectionGuard = () => {
    if (!deviceSelectionRequired) return null;

    if (deviceSelectionGap === 'unselected')
      return (
        <GuardBanner
          hint={t('heteroAgent.executionTarget.selectRequired.desc')}
          title={t('heteroAgent.executionTarget.selectRequired.title')}
        />
      );

    return (
      <GuardBanner
        title={t('platformAgent.deviceGuard.noDevice.title')}
        hint={t('heteroAgent.executionTarget.sandboxUnsupported', {
          name: providerType ? HETEROGENEOUS_TYPE_LABELS[providerType] : undefined,
        })}
      />
    );
  };

  // Device execution doesn't use the cloud sandbox, so it doesn't need cloud
  // credentials — only the sandbox path gates on `isConfigured`. While the
  // workspace preference loads, keep send disabled: the effective target isn't
  // known yet, so neither guard can vouch for the run.
  const inputDisabled =
    apiModeTargetUnsupported ||
    apiModeBindingBlocked ||
    isPreferenceLoading ||
    deviceSelectionRequired ||
    (!effectiveConfigured && !isDeviceExecution) ||
    deviceBlocked ||
    deviceWaking ||
    deviceWakeStalled ||
    deviceWakeChecking ||
    brainWaking ||
    brainWakeStalled ||
    brainWakeChecking ||
    codexLoginBlocked;
  const hasGuard =
    apiModeTargetUnsupported ||
    !!apiModeBindingError ||
    deviceSelectionRequired ||
    deviceBlocked ||
    deviceWakeStalled ||
    brainWakeStalled ||
    !!codexNotice ||
    (!effectiveConfigured && !isDeviceExecution);

  // The guards go through `notices` rather than as siblings above `ChatInput`:
  // the running-status / queue trays float above this column, so a sibling
  // guard would sit underneath them. The slot puts it on top of that stack.
  const notices = hasGuard ? (
    <>
      {renderApiModeTargetGuard()}
      {renderApiModeBindingGuard()}
      {renderDeviceSelectionGuard()}
      {renderCloudConfigGuard()}
      {renderDeviceGuard()}
      {renderDeviceWakeGuard()}
      {renderCodexLoginNotice()}
    </>
  ) : undefined;

  return (
    <DevicePickerOpenContext value={devicePickerOpen}>
      <Flexbox>
        <ChatInput
          skipScrollMarginWithList
          allowExpand={false}
          extraActionItems={extraActionItems}
          leftActions={leftActions}
          notices={notices}
          rightActions={inputDisabled ? blockedRightActions : rightActions}
          sendAreaPrefix={sendAreaPrefix}
          sendButtonProps={{ disabled: inputDisabled, shape: 'round' }}
          controlBarSlot={
            <HeteroControlBar brainWakeLabel={brainWakeLabel} deviceWaking={deviceWaking} />
          }
          onEditorReady={(instance) => {
            // Sync to global ChatStore for compatibility with other features
            useChatStore.setState({ mainInputEditor: instance });
          }}
        />
      </Flexbox>
    </DevicePickerOpenContext>
  );
});

HeterogeneousChatInput.displayName = 'HeterogeneousChatInput';

export default HeterogeneousChatInput;
