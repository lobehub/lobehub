'use client';

import {
  AccordionHeader,
  AccordionItem,
  AccordionPanel,
  AccordionTrigger,
  Flexbox,
  Text,
} from '@lobehub/ui';
import { SkillsIcon } from '@lobehub/ui/icons';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';
import urlJoin from 'url-join';

import { useActiveWorkspaceSlug } from '@/business/client/hooks/useActiveWorkspaceSlug';
import { useAgentOwnedSkillMenu } from '@/features/AgentOwnedSkillModal/useAgentOwnedSkillMenu';
import { useCanManageUserSkills } from '@/features/Conversation/WorkingSidebar/ResourcesSection/useCanManageUserSkills';
import NavItem from '@/features/NavPanel/components/NavItem';
import SectionTitle, { useSectionTriggerStyle } from '@/features/NavPanel/components/SectionTitle';
import { buildWorkspaceAwarePath } from '@/features/Workspace/workspaceAwarePath';
import { useActiveLocation } from '@/hooks/useActiveLocation';
import { useQueryRoute } from '@/hooks/useQueryRoute';
import {
  agentOwnedSkillActions,
  agentOwnedSkillSelectors,
  useAgentOwnedSkillStore,
} from '@/store/agentOwnedSkill';
import { useChatStore } from '@/store/chat';

const SKILL_DETAIL_ROUTE = /\/agent\/[^/]+\/skills\/([^/?#]+)/;

/** The skill a `/agent/:aid/skills/:skillId` URL points at, if any. */
export const getActiveAgentSkillId = (pathname: string) => SKILL_DETAIL_ROUTE.exec(pathname)?.[1];

export const buildAgentSkillPath = (agentId: string, skillId: string) =>
  urlJoin('/agent', agentId, 'skills', skillId);

interface SkillProps {
  agentId: string;
  itemKey: string;
}

/**
 * The agent's own skills, one row each, above its topics. A row opens the
 * skill's page (`/agent/:aid/skills/:skillId`). Most agents have none, so the
 * group stays out of the sidebar until the agent owns one.
 */
const Skill = memo<SkillProps>(({ agentId, itemKey }) => {
  const { t } = useTranslation('chat');
  const sectionTriggerStyle = useSectionTriggerStyle();
  const router = useQueryRoute();
  const { pathname } = useActiveLocation();
  const activeWorkspaceSlug = useActiveWorkspaceSlug();
  const switchTopic = useChatStore((s) => s.switchTopic);
  const canManage = useCanManageUserSkills(agentId);
  const { buildMenuItems } = useAgentOwnedSkillMenu(agentId, canManage);

  agentOwnedSkillActions.useFetchSkillList(agentId);
  const skills = useAgentOwnedSkillStore(agentOwnedSkillSelectors.getSkillList(agentId));

  if (!skills || skills.length === 0) return null;

  const activeSkillId = getActiveAgentSkillId(pathname);

  return (
    <AccordionItem value={itemKey}>
      <AccordionHeader>
        <AccordionTrigger style={sectionTriggerStyle}>
          <Flexbox horizontal align="center" gap={4}>
            <SectionTitle>{t('tab.skills')}</SectionTitle>
            <Text fontSize={11} type="secondary">
              {skills.length}
            </Text>
          </Flexbox>
        </AccordionTrigger>
      </AccordionHeader>
      <AccordionPanel contentStyle={{ padding: 0 }}>
        <Flexbox gap={1} paddingBlock={1}>
          {skills.map((skill) => {
            const path = buildAgentSkillPath(agentId, skill.id);
            return (
              <NavItem
                active={activeSkillId === skill.id}
                href={buildWorkspaceAwarePath(path, activeWorkspaceSlug)}
                icon={SkillsIcon}
                key={skill.id}
                title={skill.name}
                // The row itself is "details"; keep the rest of the shared menu.
                contextMenuItems={() =>
                  buildMenuItems(skill).filter((item) => item && item.key !== 'details')
                }
                extra={
                  skill.latestVersion ? (
                    <Text fontSize={11} type="secondary">
                      {`v${skill.latestVersion}`}
                    </Text>
                  ) : undefined
                }
                onClick={() => {
                  switchTopic(null, { skipRefreshMessage: true });
                  router.push(path);
                }}
              />
            );
          })}
        </Flexbox>
      </AccordionPanel>
    </AccordionItem>
  );
});

Skill.displayName = 'AgentSidebarSkill';

export default Skill;
