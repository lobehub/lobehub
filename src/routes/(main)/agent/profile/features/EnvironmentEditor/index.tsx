'use client';

import { isDesktop } from '@lobechat/const';
import {
  CLAUDE_CODE_ENTRYPOINT,
  CLAUDE_CODE_ENTRYPOINT_ENV,
  HETEROGENEOUS_TYPE_LABELS,
  isExternalAgentType,
  isHeterogeneousProviderBindingSupported,
  isServerDefaultHeterogeneousAgentType,
  resolveClaudeCodeEntrypoint,
} from '@lobechat/heterogeneous-agents';
import {
  accountPoolProviderOf,
  type HeterogeneousApiConfig,
  type HeterogeneousAuthMode,
} from '@lobechat/types';
import { Alert, Flexbox, Switch, Text } from '@lobehub/ui';
import isEqual from 'fast-deep-equal';
import { Fingerprint, LayersIcon, ServerCogIcon } from 'lucide-react';
import React, { memo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import AgentSubscriptionAccounts, {
  ManagePoolsButton,
} from '@/features/AgentAccountPool/AgentSubscriptionAccounts';
import { useAccountPoolFeatures } from '@/features/AgentAccountPool/useAccountPoolFeatures';
import AgentDevicePoolBinding, {
  ManageDevicePoolsButton,
} from '@/features/AgentDevicePool/AgentDevicePoolBinding';
import AgentEnvironmentPanel from '@/features/HeterogeneousAgent/ExecutionEnvironment/AgentEnvironmentPanel';
import { ApiAuthLocalOnlyNotice } from '@/features/HeterogeneousAgent/ExecutionEnvironment/ApiAuthLocalOnlyNotice';
import { DeviceCliStatusCard } from '@/features/HeterogeneousAgent/ExecutionEnvironment/DeviceCliStatusCard';
import { getTargetHint } from '@/features/HeterogeneousAgent/ExecutionEnvironment/heteroTargetSelection';
import { useProfileExecutionTarget } from '@/features/HeterogeneousAgent/ExecutionEnvironment/useProfileExecutionTarget';
import { resolveServerDefaultAgentModels } from '@/features/HeterogeneousAgent/modelPicker';
import { usePermission } from '@/hooks/usePermission';
import { useAgentStore } from '@/store/agent';
import { agentByIdSelectors, agentSelectors } from '@/store/agent/selectors';

import CloudHeterogeneousConfig from '../ProfileEditor/CloudHeterogeneousConfig';
import ExternalAgentConfigCard from '../ProfileEditor/ExternalAgentConfigCard';
import HeterogeneousAgentStatusCard from '../ProfileEditor/HeterogeneousAgentStatusCard';
import WorkspaceAgentDevicePolicy from '../ProfileEditor/WorkspaceAgentDevicePolicy';
import { WorkspaceAgentPolicyCard } from '../ProfileEditor/WorkspaceAgentPolicyCard';

const EnvironmentEditor = memo(() => {
  const { t } = useTranslation(['setting', 'agent']);
  const { enabled: poolsEnabled } = useAccountPoolFeatures();
  const { allowed: canEdit } = usePermission('edit_own_content');
  const agentId = useAgentStore((s) => s.activeAgentId || '');
  const config = useAgentStore(agentSelectors.getAgentConfigById(agentId), isEqual);
  const isWorkspaceAgent = useAgentStore(agentByIdSelectors.isWorkspaceAgentById(agentId));
  const updateAgentConfigById = useAgentStore((s) => s.updateAgentConfigById);
  const isHeterogeneous = useAgentStore(agentSelectors.isCurrentAgentHeterogeneous);
  const heterogeneousProvider = config?.agencyConfig?.heterogeneousProvider;
  const [savingLaunchSource, setSavingLaunchSource] = useState(false);
  // Where this caller's new topics run. The environment picker and the panel
  // below both follow it, so the panel never describes this client by default.
  const executionTarget = useProfileExecutionTarget(agentId);

  const updateHeterogeneousCommand = async (command: string) => {
    if (!canEdit) return;
    if (!heterogeneousProvider) return;
    await updateAgentConfigById(agentId, {
      agencyConfig: {
        heterogeneousProvider: { ...heterogeneousProvider, command },
      },
    });
  };

  const updateHeterogeneousEnv = async (env: Record<string, string>) => {
    if (!canEdit) return;
    if (!heterogeneousProvider) return;
    await updateAgentConfigById(agentId, {
      agencyConfig: {
        heterogeneousProvider: { ...heterogeneousProvider, env },
      },
    });
  };

  const updateLaunchSource = async (enabled: boolean) => {
    if (!canEdit || savingLaunchSource || heterogeneousProvider?.type !== 'claude-code') return;

    try {
      setSavingLaunchSource(true);
      await updateHeterogeneousEnv({
        ...heterogeneousProvider.env,
        [CLAUDE_CODE_ENTRYPOINT_ENV]: enabled ? CLAUDE_CODE_ENTRYPOINT : '',
      });
    } finally {
      setSavingLaunchSource(false);
    }
  };

  const updateHeterogeneousAuthMode = async (
    authMode: HeterogeneousAuthMode,
    apiConfig?: HeterogeneousApiConfig,
  ) => {
    if (!canEdit || !heterogeneousProvider) return;
    await updateAgentConfigById(agentId, {
      agencyConfig: {
        heterogeneousProvider: { ...heterogeneousProvider, apiConfig, authMode },
      },
    });
  };

  const updateHeterogeneousApiConfig = async (apiConfig: HeterogeneousApiConfig | undefined) => {
    if (!canEdit || !heterogeneousProvider) return;
    await updateAgentConfigById(agentId, {
      agencyConfig: {
        heterogeneousProvider: { ...heterogeneousProvider, apiConfig },
      },
    });
  };

  const updateBoundDeviceId = async (boundDeviceId: string) => {
    await updateAgentConfigById(agentId, {
      agencyConfig: { ...config?.agencyConfig, boundDeviceId, executionTarget: 'device' },
    });
  };

  const isRemoteHetero =
    isHeterogeneous && !!heterogeneousProvider && isExternalAgentType(heterogeneousProvider.type);
  const localDesktopAvailable =
    isDesktop && !!heterogeneousProvider && executionTarget.target === 'local';
  // Workspace agents are excluded even when the author could spawn them
  // locally: the binding UI would list workspace-scoped providers, but Desktop
  // main resolves the reference in the personal scope only (see
  // `selectRuntimeType`'s personal-scope guard). The deployment-default API
  // source is not a user-provider binding, so it stays available whenever
  // local Desktop execution is available.
  const apiModeAvailable =
    localDesktopAvailable &&
    !isWorkspaceAgent &&
    isHeterogeneousProviderBindingSupported(heterogeneousProvider.type);
  const useFetchServerDefaultCapability = useAgentStore(
    (s) => s.useFetchServerDefaultHeterogeneousCapability,
  );
  // The shared matrix owns which native drivers can reach the deployment relay;
  // model/runtime compatibility continues to come from the server capability below.
  const serverDefaultAgentType =
    heterogeneousProvider && isServerDefaultHeterogeneousAgentType(heterogeneousProvider.type)
      ? heterogeneousProvider.type
      : undefined;
  const serverCapabilityEnabled = localDesktopAvailable && !!serverDefaultAgentType;
  const serverCapabilitySync = useFetchServerDefaultCapability(serverCapabilityEnabled);
  // The last confirmed capability paints at once; the sync only confirms it, and
  // a failed background refresh keeps it instead of turning into an error.
  const serverCapability = useAgentStore(agentSelectors.heteroServerDefaultCapability);
  const serverCapabilityError = !serverCapability && serverCapabilitySync.error;
  const serverCapabilityLoading =
    serverCapabilityEnabled && !serverCapability && !serverCapabilitySync.error;
  const serverDefaultModels =
    serverCapability?.enabled === true && serverDefaultAgentType
      ? resolveServerDefaultAgentModels(serverCapability.models, serverDefaultAgentType)
      : [];
  const serverDefaultAvailable = serverCapabilityEnabled && serverDefaultModels.length > 0;
  const serverDefaultUnavailableReason = !localDesktopAvailable
    ? t('heterogeneousStatus.apiMode.localOnly')
    : serverCapabilityError
      ? t('heterogeneousStatus.apiMode.serverDefault.loadFailed')
      : serverCapability?.enabled === false
        ? t(
            serverCapability.reason === 'disabled'
              ? 'heterogeneousStatus.apiMode.serverDefault.disabled'
              : 'heterogeneousStatus.apiMode.serverDefault.invalidConfiguration',
          )
        : serverCapabilityEnabled && !serverCapabilityLoading && !serverDefaultAvailable
          ? t('heterogeneousStatus.apiMode.serverDefault.unsupported')
          : undefined;
  const renderHeterogeneousPanelBody = () => {
    if (!heterogeneousProvider) return null;

    const { panel } = executionTarget;

    switch (panel.kind) {
      case 'cloud': {
        return (
          <CloudHeterogeneousConfig
            provider={heterogeneousProvider}
            onEnvChange={updateHeterogeneousEnv}
          />
        );
      }
      case 'device': {
        return <DeviceCliStatusCard deviceId={panel.deviceId} provider={heterogeneousProvider} />;
      }
      case 'local':
      case 'runtime': {
        return (
          <HeterogeneousAgentStatusCard
            apiModeAvailable={apiModeAvailable}
            apiModeWorkspaceBlocked={isWorkspaceAgent}
            provider={heterogeneousProvider}
            serverDefaultAvailable={serverDefaultAvailable}
            serverDefaultLoading={serverCapabilityLoading}
            serverDefaultModels={serverDefaultModels}
            serverDefaultUnavailableReason={serverDefaultUnavailableReason}
            onApiConfigChange={updateHeterogeneousApiConfig}
            onAuthModeChange={updateHeterogeneousAuthMode}
            onCommandChange={updateHeterogeneousCommand}
            onServerDefaultRetry={() => {
              void serverCapabilitySync.revalidate();
            }}
          />
        );
      }
      case 'sandbox': {
        return (
          <Alert
            showIcon
            type={'info'}
            title={t('heterogeneousStatus.sandbox.desc', {
              name: HETEROGENEOUS_TYPE_LABELS[heterogeneousProvider.type],
            })}
          />
        );
      }
      case 'pending': {
        return null;
      }
    }
  };

  const renderHeterogeneousPanel = () => {
    // Until the member's own override loads, the target may still flip.
    if (!heterogeneousProvider || executionTarget.isPending) return null;

    return (
      <>
        {/* Dispatch rejects API auth off this desktop, and only the local card
            edits auth — so every other environment offers the way back. */}
        {executionTarget.isApiAuthBlocked && (
          <ApiAuthLocalOnlyNotice
            onUseSubscription={
              canEdit
                ? () =>
                    void updateHeterogeneousAuthMode(
                      'subscription',
                      heterogeneousProvider.apiConfig,
                    )
                : undefined
            }
          />
        )}
        {renderHeterogeneousPanelBody()}
      </>
    );
  };

  const targetHint = getTargetHint({
    isOverridden: executionTarget.isOverridden,
    isSelectable: executionTarget.isSelectable,
  });

  return (
    <Flexbox gap={32} paddingBlock={'8px 48px'}>
      <Flexbox gap={4}>
        <Text fontSize={24} weight={600}>
          {t('settingAgent.environment.title')}
        </Text>
        <Text type={'secondary'}>
          {isRemoteHetero
            ? t('settingAgent.environment.desc')
            : t(
                targetHint === 'fixed'
                  ? 'heterogeneousStatus.target.fixed'
                  : targetHint === 'overridden'
                    ? 'heterogeneousStatus.target.overridden'
                    : 'heterogeneousStatus.target.desc',
              )}
        </Text>
      </Flexbox>
      <Flexbox gap={8} style={{ containerType: 'inline-size' }}>
        {isRemoteHetero && heterogeneousProvider ? (
          // Remote platform agents (openclaw / hermes): show device config panel
          <>
            <ExternalAgentConfigCard
              provider={heterogeneousProvider}
              onBoundDeviceChange={updateBoundDeviceId}
            />
            <WorkspaceAgentDevicePolicy agentId={agentId} showDevicePicker={false} />
          </>
        ) : isHeterogeneous && heterogeneousProvider ? (
          // CLI agents: pick where new topics run, then configure that environment.
          <>
            {/* Which devices the agent may operate: all of them, or only a pool's. */}
            <WorkspaceAgentPolicyCard
              fullWidth
              action={<ManageDevicePoolsButton />}
              icon={ServerCogIcon}
              title={t('devicePools.agent.title')}
            >
              <AgentDevicePoolBinding agentId={agentId} />
            </WorkspaceAgentPolicyCard>
            <AgentEnvironmentPanel
              agentId={agentId}
              deviceId={executionTarget.deviceId}
              isPending={executionTarget.isPending}
              isSelectable={executionTarget.isSelectable}
              providerType={heterogeneousProvider.type}
              target={executionTarget.target}
            />
            {/* Agents of a type a pool can run: which pool, and the accounts behind it. */}
            {poolsEnabled && accountPoolProviderOf(heterogeneousProvider.type) && (
              <WorkspaceAgentPolicyCard
                fullWidth
                action={<ManagePoolsButton />}
                icon={LayersIcon}
                title={t('settingAgent.subscriptionAccounts.title')}
              >
                <AgentSubscriptionAccounts agentId={agentId} />
              </WorkspaceAgentPolicyCard>
            )}
            {renderHeterogeneousPanel()}
            {heterogeneousProvider.type === 'claude-code' && (
              <WorkspaceAgentPolicyCard
                fullWidth
                icon={Fingerprint}
                title={t('heterogeneousStatus.entrypoint.label')}
                action={
                  <Switch
                    aria-label={t('heterogeneousStatus.entrypoint.label')}
                    disabled={!canEdit}
                    loading={savingLaunchSource}
                    size="small"
                    checked={Boolean(
                      resolveClaudeCodeEntrypoint(
                        heterogeneousProvider.env?.[CLAUDE_CODE_ENTRYPOINT_ENV],
                      ),
                    )}
                    onChange={(enabled) => void updateLaunchSource(enabled)}
                  />
                }
              >
                <Text type={'secondary'}>
                  {t('heterogeneousStatus.entrypoint.description', {
                    name: CLAUDE_CODE_ENTRYPOINT,
                  })}
                </Text>
              </WorkspaceAgentPolicyCard>
            )}
          </>
        ) : (
          // A LobeHub agent: the model runs here, its tools reach the environment picked here.
          <AgentEnvironmentPanel
            agentId={agentId}
            deviceId={executionTarget.deviceId}
            isPending={executionTarget.isPending}
            isSelectable={executionTarget.isSelectable}
            target={executionTarget.target}
          />
        )}
      </Flexbox>
    </Flexbox>
  );
});

EnvironmentEditor.displayName = 'EnvironmentEditor';

export default EnvironmentEditor;
