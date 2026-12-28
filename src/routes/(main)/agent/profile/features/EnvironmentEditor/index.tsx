'use client';

import { HETEROGENEOUS_TYPE_LABELS, isExternalAgentType } from '@lobechat/heterogeneous-agents';
import { Alert, Flexbox, Text } from '@lobehub/ui';
import isEqual from 'fast-deep-equal';
import React, { memo } from 'react';
import { useTranslation } from 'react-i18next';

import HeteroDeviceAccountField from '@/business/client/heteroQuota/HeteroDeviceAccountField';
import CodexLoginRow from '@/features/CodexHostedLogin/CodexLoginRow';
import { AgentDefaultWorkingDirectoryCard } from '@/features/HeterogeneousAgent/ExecutionEnvironment/AgentDefaultWorkingDirectoryCard';
import AgentEnvironment from '@/features/HeterogeneousAgent/ExecutionEnvironment/AgentEnvironment';
import { ApiAuthLocalOnlyNotice } from '@/features/HeterogeneousAgent/ExecutionEnvironment/ApiAuthLocalOnlyNotice';
import { getTargetHint } from '@/features/HeterogeneousAgent/ExecutionEnvironment/heteroTargetSelection';
import { useExecutionScope } from '@/features/HeterogeneousAgent/ExecutionEnvironment/useExecutionScope';
import { useProfileExecutionTarget } from '@/features/HeterogeneousAgent/ExecutionEnvironment/useProfileExecutionTarget';
import { usePermission } from '@/hooks/usePermission';
import { useAgentStore } from '@/store/agent';
import { agentSelectors } from '@/store/agent/selectors';
import { useDeviceList } from '@/store/device';

import CloudHeterogeneousConfig from '../ProfileEditor/CloudHeterogeneousConfig';
import ExternalAgentConfigCard from '../ProfileEditor/ExternalAgentConfigCard';
import HeterogeneousAgentStatusCard from '../ProfileEditor/HeterogeneousAgentStatusCard';
import WorkspaceAgentDevicePolicy from '../ProfileEditor/WorkspaceAgentDevicePolicy';

const EnvironmentEditor = memo(() => {
  const { t } = useTranslation(['setting', 'agent']);
  const { allowed: canEdit } = usePermission('edit_own_content');
  const agentId = useAgentStore((s) => s.activeAgentId || '');
  const config = useAgentStore(agentSelectors.getAgentConfigById(agentId), isEqual);
  const updateAgentConfigById = useAgentStore((s) => s.updateAgentConfigById);
  const isHeterogeneous = useAgentStore(agentSelectors.isCurrentAgentHeterogeneous);
  const heterogeneousProvider = config?.agencyConfig?.heterogeneousProvider;
  // Where this caller's new topics run. The environment picker and the panel
  // below both follow it, so the panel never describes this client by default.
  const executionTarget = useProfileExecutionTarget(agentId);
  const scopeView = useExecutionScope(agentId);
  const isPrivateWorkspaceAgent = useAgentStore(
    (s) => !!s.agentMap[agentId]?.workspaceId && s.agentMap[agentId]?.visibility === 'private',
  );
  const { data: devices } = useDeviceList();
  const device =
    executionTarget.target === 'device'
      ? devices?.find((d) => d.deviceId === executionTarget.deviceId)
      : undefined;
  // A shared device reached through "Only me" keeps its account with the workspace.
  const showsDeviceAccount =
    !!device &&
    (!scopeView.scoped ||
      !scopeView.hasOverride ||
      device.scope === 'personal' ||
      device.visibility === 'private');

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

  const switchToSubscription = async () => {
    if (!canEdit || !heterogeneousProvider) return;
    await updateAgentConfigById(agentId, {
      agencyConfig: {
        heterogeneousProvider: { ...heterogeneousProvider, authMode: 'subscription' },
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
        // The device's own row says when its CLI is missing or unreachable.
        return null;
      }
      case 'local':
      case 'runtime': {
        return (
          <HeterogeneousAgentStatusCard
            provider={heterogeneousProvider}
            onCommandChange={updateHeterogeneousCommand}
          />
        );
      }
      case 'sandbox': {
        // The sandbox signs Codex in with this login, so it is shown where the sandbox is picked.
        if (heterogeneousProvider.type === 'codex') return <CodexLoginRow alwaysVisible />;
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
        {/* Dispatch rejects API auth off this desktop: offer the way back right
            where the environment that cannot use it was picked. */}
        {executionTarget.isApiAuthBlocked && (
          <ApiAuthLocalOnlyNotice
            onUseSubscription={canEdit ? () => void switchToSubscription() : undefined}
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
            : isPrivateWorkspaceAgent
              ? t('settingAgent.envScope.privateOwner')
              : t(
                  scopeView.scoped
                    ? 'heterogeneousStatus.target.desc'
                    : targetHint === 'fixed'
                      ? 'heterogeneousStatus.target.fixed'
                      : targetHint === 'overridden'
                        ? 'heterogeneousStatus.target.overridden'
                        : 'heterogeneousStatus.target.desc',
                )}
        </Text>
      </Flexbox>
      <Flexbox gap={24} style={{ containerType: 'inline-size' }}>
        {isRemoteHetero && heterogeneousProvider ? (
          // Remote platform agents (openclaw / hermes): show device config panel
          <>
            <ExternalAgentConfigCard
              provider={heterogeneousProvider}
              onBoundDeviceChange={updateBoundDeviceId}
            />
            {config?.agencyConfig?.boundDeviceId && (
              <AgentDefaultWorkingDirectoryCard
                agentId={agentId}
                deviceId={config.agencyConfig.boundDeviceId}
                isPending={executionTarget.isPending}
                isSelectable={executionTarget.isSelectable}
                target={'device'}
              />
            )}
            <WorkspaceAgentDevicePolicy agentId={agentId} showDevicePicker={false} />
          </>
        ) : isHeterogeneous && heterogeneousProvider ? (
          // CLI agents: pick where new topics run, then configure that environment.
          <>
            <AgentEnvironment
              agentId={agentId}
              executionTarget={executionTarget}
              providerType={heterogeneousProvider.type}
              view={scopeView}
            />
            {showsDeviceAccount && (
              <HeteroDeviceAccountField
                agentId={agentId}
                deviceId={device.deviceId}
                providerType={heterogeneousProvider.type}
              />
            )}
            {renderHeterogeneousPanel()}
          </>
        ) : (
          // A LobeHub agent: the model runs here, its tools reach the environment picked here.
          <AgentEnvironment agentId={agentId} executionTarget={executionTarget} view={scopeView} />
        )}
      </Flexbox>
    </Flexbox>
  );
});

EnvironmentEditor.displayName = 'EnvironmentEditor';

export default EnvironmentEditor;
