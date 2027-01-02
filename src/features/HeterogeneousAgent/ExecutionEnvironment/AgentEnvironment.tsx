'use client';

import type { LobeAgentAgencyConfig } from '@lobechat/types';
import { Button, Flexbox, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { useTranslation } from 'react-i18next';

import AsyncError from '@/components/AsyncError';
import { buildAgentProfileTabPath } from '@/features/AgentProfileTabs/tabOptions';
import { useAgentSelectionPolicies } from '@/features/ResourcePermission/useAgentSelectionPolicies';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { useDeviceList } from '@/store/device';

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

interface AgentEnvironmentProps {
  agentId: string;
  executionTarget: Omit<ProfileExecutionTarget, 'agencyConfig'> & {
    agencyConfig?: LobeAgentAgencyConfig;
  };
  /** The heterogeneous CLI; absent for a LobeHub agent. */
  providerType?: string;
  view: ExecutionScopeView;
}

/**
 * Where an agent runs, one row per audience: the workspace default next to the
 * caller's own pick, or a single row when only one person's choice exists.
 */
const AgentEnvironment = ({
  agentId,
  executionTarget,
  providerType,
  view,
}: AgentEnvironmentProps) => {
  const { t } = useTranslation('setting');
  const navigate = useWorkspaceAwareNavigate();
  const targetName = useTargetName();
  const { canEditPolicies } = useAgentSelectionPolicies(agentId);
  const { error, mutate } = useDeviceList();
  const { isPending } = executionTarget;

  const effective: ScopedTarget = {
    deviceId: executionTarget.deviceId,
    target: executionTarget.target,
  };
  const own = view.scoped && view.canEditSelf && view.hasOverride ? effective : undefined;

  const common = { agentId, isPending, providerType };

  return (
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
      {error ? <AsyncError error={error} variant={'inline'} onRetry={() => void mutate()} /> : null}
    </Flexbox>
  );
};

export default AgentEnvironment;
