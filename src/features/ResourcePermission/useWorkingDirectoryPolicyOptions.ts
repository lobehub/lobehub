'use client';

import type { AgentModelSelectionPolicy } from '@lobechat/types';
import { LockIcon, UsersIcon } from 'lucide-react';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import type { PolicyOption } from './PolicySelect';
import { getSelectionPolicyLabelKeys } from './selectionPolicyLabels';
import type { AgentSelectionPoliciesState } from './useAgentSelectionPolicies';

/**
 * Options of the Working directory row, shared by the Agent and Agent Group
 * Permission pages. Same `member` / `fixed` pair as the execution-environment
 * row above it; when fixing is not possible yet, the disabled option says what
 * to do first instead of letting the click fail silently.
 */
export const useWorkingDirectoryPolicyOptions = ({
  blocker,
  isPrivate,
}: {
  blocker: AgentSelectionPoliciesState['workingDirectoryFixBlocker'];
  isPrivate: boolean;
}): PolicyOption<AgentModelSelectionPolicy>[] => {
  const { t } = useTranslation('setting');
  const labelKeys = getSelectionPolicyLabelKeys(isPrivate);

  return useMemo(
    (): PolicyOption<AgentModelSelectionPolicy>[] => [
      {
        desc: t('permission.page.workingDirectoryPolicyMemberDesc'),
        icon: UsersIcon,
        label: t(labelKeys.member),
        value: 'member',
      },
      {
        desc: t(
          blocker === 'deviceNotFixed'
            ? 'permission.page.workingDirectoryPolicyNeedsFixedDevice'
            : blocker === 'directoryUnset'
              ? 'permission.page.workingDirectoryPolicyUnset'
              : 'permission.page.workingDirectoryPolicyFixedDesc',
        ),
        disabled: !!blocker,
        icon: LockIcon,
        label: t(labelKeys.fixed),
        value: 'fixed',
      },
    ],
    [blocker, labelKeys, t],
  );
};
