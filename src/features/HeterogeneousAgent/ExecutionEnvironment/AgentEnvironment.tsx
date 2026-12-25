'use client';

import { HETEROGENEOUS_TYPE_LABELS } from '@lobechat/heterogeneous-agents';
import {
  type HeterogeneousProviderConfig,
  isCodingPlanDevice,
  type LobeAgentAgencyConfig,
} from '@lobechat/types';
import { Button, Flexbox, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { useTranslation } from 'react-i18next';

import AsyncError from '@/components/AsyncError';
import { buildAgentProfileTabPath } from '@/features/AgentProfileTabs/tabOptions';
import { useAgentSelectionPolicies } from '@/features/ResourcePermission/useAgentSelectionPolicies';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { useDeviceList } from '@/store/device';

import DeviceConfigSections from './DeviceConfigSections';
import EnvironmentRow from './EnvironmentRow';
import type { ScopedTarget } from './executionScope';
import type { ExecutionScopeView } from './useExecutionScope';
import type { ProfileExecutionTarget } from './useProfileExecutionTarget';
import { useTargetName } from './useTargetName';

const styles = stylex.create({
  card: {
    backgroundColor: cssVar.colorBgContainer,
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: cssVar.borderRadiusLG,
    borderStyle: 'solid',
    borderWidth: 1,
    overflow: 'hidden',
  },
});

const usesDevice = (value: ScopedTarget | undefined) =>
  value?.target === 'local' || (value?.target === 'device' && !!value.deviceId);

interface AgentEnvironmentProps {
  agentId: string;
  canEdit: boolean;
  executionTarget: Omit<ProfileExecutionTarget, 'agencyConfig'> & {
    agencyConfig?: LobeAgentAgencyConfig;
  };
  onEnvChange?: (env: Record<string, string>) => Promise<void> | void;
  /** Heterogeneous CLI provider config; absent for a LobeHub agent. */
  provider?: HeterogeneousProviderConfig;
  view: ExecutionScopeView;
}

/**
 * Where an agent runs, one row per audience: the workspace default next to the
 * caller's own pick, or a single row when only one person's choice exists.
 * What the CLI is started with is shared by every row, so it has its own card.
 */
const AgentEnvironment = ({
  agentId,
  canEdit,
  executionTarget,
  onEnvChange,
  provider,
  view,
}: AgentEnvironmentProps) => {
  const { t } = useTranslation('setting');
  const navigate = useWorkspaceAwareNavigate();
  const targetName = useTargetName();
  const { canEditPolicies } = useAgentSelectionPolicies(agentId);
  const { data: devices, error, mutate } = useDeviceList();
  const { isPending } = executionTarget;

  const effective: ScopedTarget = {
    deviceId: executionTarget.deviceId,
    target: executionTarget.target,
  };
  const own = view.scoped && view.canEditSelf && view.hasOverride ? effective : undefined;
  const shown = view.scoped ? [view.workspaceDefault, own] : [effective];
  const runsBundled = executionTarget.panel.kind === 'runtime';
  const isCodingPlan = shown.some((value) => {
    const device =
      value?.target === 'device'
        ? devices?.find((item) => item.deviceId === value.deviceId)
        : undefined;
    return !!device && isCodingPlanDevice(device);
  });

  const common = { agentId, isPending, providerType: provider?.type };

  return (
    <Flexbox gap={24}>
      <Flexbox gap={8}>
        <div {...stylex.props(styles.card)}>
          {view.scoped ? (
            <>
              <EnvironmentRow
                {...common}
                isSelectable={view.canEditDefault}
                label={t('settingAgent.envScope.tab.workspace')}
                scope={'workspace'}
                value={view.workspaceDefault}
                desc={t(
                  view.policy === 'fixed'
                    ? 'settingAgent.envScope.source.fixed'
                    : 'settingAgent.envPage.row.workspaceDesc',
                )}
              />
              {view.canEditSelf && (
                <EnvironmentRow
                  {...common}
                  isSelectable
                  desc={t('settingAgent.envPage.row.selfDesc')}
                  followName={targetName(view.workspaceDefault)}
                  label={t('settingAgent.envScope.tab.self')}
                  scope={'self'}
                  value={own}
                />
              )}
            </>
          ) : (
            <EnvironmentRow
              {...common}
              isSelectable={executionTarget.isSelectable}
              label={t('settingAgent.envPage.row.singleTitle')}
              value={effective}
            />
          )}
        </div>
        {view.scoped && canEditPolicies && (
          <Flexbox horizontal align={'center'} gap={4}>
            <Text fontSize={12} type={'secondary'}>
              {t('settingAgent.envPage.policyHint')}
            </Text>
            <Button
              size={'small'}
              variant={'text'}
              onClick={() => navigate(buildAgentProfileTabPath(agentId, 'permission'))}
            >
              {t('settingAgent.envPage.policyAction')}
            </Button>
          </Flexbox>
        )}
        {error ? (
          <AsyncError error={error} variant={'inline'} onRetry={() => void mutate()} />
        ) : null}
      </Flexbox>

      {provider && !isPending && !runsBundled && shown.some(usesDevice) && (
        <Flexbox gap={8}>
          <Flexbox horizontal align={'baseline'} gap={8} wrap={'wrap'}>
            <Text weight={500}>
              {t('settingAgent.envPage.runtime.title', {
                name: HETEROGENEOUS_TYPE_LABELS[provider.type],
              })}
            </Text>
            <Text fontSize={12} type={'secondary'}>
              {t(
                view.scoped
                  ? 'settingAgent.envPage.runtime.descShared'
                  : 'settingAgent.envPage.runtime.desc',
              )}
            </Text>
          </Flexbox>
          <div {...stylex.props(styles.card)}>
            <DeviceConfigSections
              canEdit={canEdit}
              isCodingPlan={isCodingPlan}
              provider={provider}
              onEnvChange={onEnvChange}
            />
          </div>
        </Flexbox>
      )}
    </Flexbox>
  );
};

export default AgentEnvironment;
