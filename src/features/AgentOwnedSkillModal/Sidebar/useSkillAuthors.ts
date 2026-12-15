import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import { useFetchWorkspaceMembers } from '@/business/client/hooks/useFetchWorkspaceMembers';
import { useWorkspaceMembers } from '@/business/client/hooks/useWorkspaceMembers';
import { buildAuthorMap } from '@/features/AgentViewAll/buildAuthorMap';

/**
 * `userId → { name, avatar }` of the workspace's members, for the "by member"
 * sections. Members who left keep their name, marked as left, so their agents'
 * skills don't fall into "Unknown member"; the include-deleted roster is only
 * fetched while that grouping is on.
 */
export const useSkillAuthors = (enabled: boolean) => {
  const { t } = useTranslation('chat');
  const members = useWorkspaceMembers();
  const { data: allMembers } = useFetchWorkspaceMembers({ enabled, includeDeleted: true });

  return useMemo(
    () =>
      buildAuthorMap(members, allMembers ?? [], (name) =>
        t('agentOwnedSkill.sidebar.userLeft', { name }),
      ),
    [members, allMembers, t],
  );
};
