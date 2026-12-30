import {
  AccordionHeader,
  AccordionItem,
  AccordionPanel,
  accordionStyles,
  AccordionTrigger,
  ActionIcon,
  cx,
  Flexbox,
  Spin,
  Tag,
} from '@lobehub/ui';
import { PlusIcon } from 'lucide-react';
import { memo, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import AgentAvatar, { isGeneratedAgentAvatar } from '@/components/AgentAvatar';
import { useAgentAvatarActivity } from '@/features/AgentAvatarActivity/useAgentAvatarActivity';
import NavItem from '@/features/NavPanel/components/NavItem';
import SectionTitle, { useSectionTriggerStyle } from '@/features/NavPanel/components/SectionTitle';
import SkeletonList from '@/features/NavPanel/components/SkeletonList';
import WorkspaceLink from '@/features/Workspace/WorkspaceLink';
import { usePrefetchAgent } from '@/hooks/usePrefetchAgent';
import { useChatStore } from '@/store/chat';
import { operationSelectors } from '@/store/chat/selectors';
import type { ProjectDetail } from '@/store/project';

import InviteAgentsModal from '../Members/InviteAgentsModal';
import { useProjectAgentMeta } from '../useProjectAgentMeta';
import {
  type ProjectComposerAgent,
  projectComposerAgents,
} from '../Workspace/projectComposerAgents';
import { getProjectAgentPath } from './navigation';

/** Opens the agent's own page, where its 1:1 conversations live; back returns to the project. */
const AgentRow = memo<{ agent: ProjectComposerAgent }>(({ agent }) => {
  const { t } = useTranslation('project');
  const meta = useProjectAgentMeta(agent);
  const prefetchAgent = usePrefetchAgent();
  const running = useChatStore(operationSelectors.isAgentVisiblyRunning(agent.id));
  // A generated character acts the run out, so only an emoji or image needs the spinner.
  const { avatar: avatarActivity, hover } = useAgentAvatarActivity(agent.id);

  return (
    <WorkspaceLink
      aria-label={meta.name}
      to={getProjectAgentPath(agent.id)}
      onMouseLeave={hover.onMouseLeave}
      onMouseEnter={() => {
        prefetchAgent(agent.id);
        hover.onMouseEnter();
      }}
    >
      <NavItem
        extra={running && !isGeneratedAgentAvatar(meta.avatar) ? <Spin size={12} /> : undefined}
        title={meta.name}
        icon={
          <AgentAvatar
            {...avatarActivity}
            agentId={agent.id}
            avatar={meta.avatar}
            background={meta.background}
            name={meta.name}
            size={22}
          />
        }
        slots={
          agent.isMain
            ? { titleSuffix: <Tag size={'small'}>{t('directories.coordinator')}</Tag> }
            : undefined
        }
      />
    </WorkspaceLink>
  );
});

AgentRow.displayName = 'ProjectSidebarAgentRow';

interface SidebarAgentsProps {
  /** Absent until the project loads. */
  detail?: ProjectDetail;
  /** The accordion item value; the parent `AccordionRoot` owns the expanded state. */
  itemKey: string;
}

/** The project's agents, the main one first. */
const SidebarAgents = memo<SidebarAgentsProps>(({ detail, itemKey }) => {
  const { t } = useTranslation(['project', 'common']);
  const sectionTriggerStyle = useSectionTriggerStyle();
  const [inviteOpen, setInviteOpen] = useState(false);
  const agents = useMemo(() => detail && projectComposerAgents(detail), [detail]);

  return (
    <AccordionItem value={itemKey}>
      <AccordionHeader>
        <AccordionTrigger style={sectionTriggerStyle}>
          <SectionTitle>{t('navPanel.agent', { ns: 'common' })}</SectionTitle>
        </AccordionTrigger>
        {detail?.permissions?.canManageMembers && (
          <Flexbox
            horizontal
            align="center"
            className={cx(
              'accordion-action',
              accordionStyles.action,
              accordionStyles.actionBorderless,
            )}
          >
            <ActionIcon
              aria-label={t('members.invite')}
              icon={PlusIcon}
              size="small"
              title={t('members.invite')}
              onClick={(event) => {
                event.stopPropagation();
                setInviteOpen(true);
              }}
            />
          </Flexbox>
        )}
      </AccordionHeader>
      <AccordionPanel contentStyle={{ padding: 0 }}>
        <Flexbox gap={1} paddingBlock={1}>
          {agents ? (
            agents.map((agent) => <AgentRow agent={agent} key={agent.id} />)
          ) : (
            <SkeletonList rows={1} />
          )}
        </Flexbox>
      </AccordionPanel>
      {detail && (
        <InviteAgentsModal detail={detail} open={inviteOpen} onClose={() => setInviteOpen(false)} />
      )}
    </AccordionItem>
  );
});

SidebarAgents.displayName = 'ProjectSidebarAgents';

export default SidebarAgents;
