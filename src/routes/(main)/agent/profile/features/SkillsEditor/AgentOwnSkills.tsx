'use client';

import { EMPTY_ARRAY } from '@lobechat/const';
import { ActionIcon, DropdownMenu, Icon, Text } from '@lobehub/ui';
import { SkillsIcon } from '@lobehub/ui/icons';
import { MoreHorizontalIcon } from 'lucide-react';
import { memo, useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import AsyncBoundary from '@/components/AsyncBoundary';
import RowsSketch from '@/components/Skeleton/Sketch/Rows';
import { ICON_SIZE } from '@/const/iconSize';
import { buildAgentDocumentPath } from '@/features/AgentDocumentPage/navigation';
import { useAgentOwnedSkillMenu } from '@/features/AgentOwnedSkillModal/useAgentOwnedSkillMenu';
import { useCanManageUserSkills } from '@/features/Conversation/WorkingSidebar/ResourcesSection/useCanManageUserSkills';
import ItemRow from '@/features/ProfileEditor/ItemRow';
import ToolListGroup from '@/features/ProfileEditor/ToolListGroup';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import {
  agentDocumentActions,
  agentDocumentSelectors,
  useAgentDocumentStore,
} from '@/store/agentDocument';
import {
  agentOwnedSkillActions,
  agentOwnedSkillSelectors,
  useAgentOwnedSkillStore,
} from '@/store/agentOwnedSkill';

interface AgentOwnSkillsProps {
  agentId: string;
  /** Render nothing while loading or when the agent has none (the "All" view, where most agents have none). */
  hideWhenEmpty?: boolean;
}

/**
 * The skills that belong to this agent alone: its registry skills (opening
 * their details, or promoting one to the library for whoever manages the
 * agent) and the skills kept in its documents (opening the document).
 */
const AgentOwnSkills = memo<AgentOwnSkillsProps>(({ agentId, hideWhenEmpty }) => {
  const { t } = useTranslation('chat');
  const navigate = useWorkspaceAwareNavigate();
  const canManage = useCanManageUserSkills(agentId);
  const { buildMenuItems, openDetail } = useAgentOwnedSkillMenu(agentId, canManage);

  const { error: ownedError, revalidate } = agentOwnedSkillActions.useFetchSkillList(agentId);
  const ownedList = useAgentOwnedSkillStore(agentOwnedSkillSelectors.getSkillList(agentId));

  // Document skills are optional extras: a failed document list leaves the registry rows up.
  agentDocumentActions.useFetchDocumentList(agentId);
  const documents = useAgentDocumentStore(agentDocumentSelectors.getDocumentList(agentId));

  const documentSkills = useMemo(() => {
    const list = documents ?? EMPTY_ARRAY;
    return list
      .filter((doc) => doc.isSkillBundle)
      .map((bundle) => ({
        bundle,
        // Open SKILL.md when present; an orphan bundle opens itself for recovery.
        targetDocumentId:
          list.find((doc) => doc.parentId === bundle.documentId && doc.isSkillIndex)?.documentId ??
          bundle.documentId,
      }));
  }, [documents]);

  const skillIcon = <Icon icon={SkillsIcon} size={ICON_SIZE.md} />;

  const rows = [
    ...(ownedList ?? EMPTY_ARRAY).map((skill) => (
      <ItemRow
        description={skill.description || undefined}
        icon={skillIcon}
        key={`owned:${skill.id}`}
        title={skill.name}
        actions={
          canManage ? (
            <DropdownMenu items={buildMenuItems(skill)} placement={'bottomRight'}>
              <ActionIcon
                aria-label={t('agentOwnedSkill.action.more')}
                icon={MoreHorizontalIcon}
                size={'small'}
                title={t('agentOwnedSkill.action.more')}
              />
            </DropdownMenu>
          ) : undefined
        }
        meta={
          skill.latestVersion ? (
            <Text fontSize={12} type={'secondary'}>
              {`v${skill.latestVersion}`}
            </Text>
          ) : undefined
        }
        onClick={() => openDetail(skill)}
      />
    )),
    ...documentSkills.map(({ bundle, targetDocumentId }) => (
      <ItemRow
        description={bundle.description ?? undefined}
        icon={skillIcon}
        key={`doc:${bundle.documentId}`}
        title={bundle.title || bundle.filename || ''}
        onClick={() => navigate(buildAgentDocumentPath(agentId, targetDocumentId))}
      />
    )),
  ];

  if (hideWhenEmpty && !ownedError && rows.length === 0) return null;

  return (
    <AsyncBoundary
      data={ownedList}
      error={ownedError}
      errorVariant={'inline'}
      isLoading={!ownedList && !ownedError}
      loading={<RowsSketch lead={'square'} rows={2} />}
      onRetry={() => void revalidate()}
    >
      <ToolListGroup
        plain
        emptyText={t('skillScope.agentEmpty')}
        fold={false}
        rows={rows}
        title={t('skillScope.agentGroupTitle')}
      />
    </AsyncBoundary>
  );
});

AgentOwnSkills.displayName = 'AgentOwnSkills';

export default AgentOwnSkills;
