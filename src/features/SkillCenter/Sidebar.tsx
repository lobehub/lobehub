'use client';

import { cssVar, Flexbox, Text } from '@lobehub/ui';
import { SkillsIcon } from '@lobehub/ui/icons';
import { ChevronDownIcon, StoreIcon } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { useTranslation } from 'react-i18next';

import AgentAvatar from '@/components/AgentAvatar';
import { ICON_SIZE } from '@/const/iconSize';
import NavItem, { type NavItemProps } from '@/features/NavPanel/components/NavItem';
import SectionTitle from '@/features/NavPanel/components/SectionTitle';
import { NavPanelPortal } from '@/features/NavPanel/NavPanelPortal';
import SideBarHeaderLayout from '@/features/NavPanel/SideBarHeaderLayout';
import SideBarLayout from '@/features/NavPanel/SideBarLayout';
import WorkspaceLink from '@/features/Workspace/WorkspaceLink';
import { useActiveLocation } from '@/hooks/useActiveLocation';

import { useSkillSyncUpdates } from '../SkillSync/useSkillSync';
import LocalAgentIcon from './LocalAgentIcon';
import {
  assistantPath,
  localAgentPath,
  SKILL_INSTALL_PATH,
  SKILL_SYNC_PATH,
  SKILLS_PATH,
} from './paths';
import { hasAgent } from './skillCards';
import { useAssistants, useOwnSkills } from './useAssistants';
import { localAgentName, useSkillCenter } from './useSkillCenter';

interface RowProps {
  active: boolean;
  count?: number;
  icon: NavItemProps['icon'];
  title: string;
  to: string;
}

const Row = ({ active, count, icon, title, to }: RowProps) => (
  <WorkspaceLink aria-current={active ? 'page' : undefined} to={to}>
    <NavItem
      active={active}
      icon={icon}
      title={title}
      slots={{
        titleSuffix: count !== undefined && (
          <Text color={cssVar.colorTextDescription} fontSize={12} style={{ flex: 'none' }}>
            {count}
          </Text>
        ),
      }}
    />
  </WorkspaceLink>
);

const Section = ({ children, title }: { children: ReactNode; title: string }) => (
  <Flexbox gap={1}>
    <Flexbox horizontal align={'center'} paddingInline={8} style={{ minHeight: 28 }}>
      <SectionTitle>{title}</SectionTitle>
    </Flexbox>
    {children}
  </Flexbox>
);

/**
 * The Skills page's own sidebar: where to go, never the skills themselves. The agents of
 * this computer and the assistants each lead to the skills they can use.
 */
const SkillSidebar = () => {
  const { t } = useTranslation(['setting', 'chat']);
  const { pathname } = useActiveLocation();
  const { cards, localAgents } = useSkillCenter();
  const assistants = useAssistants();
  const { data: own } = useOwnSkills();
  const [showAll, setShowAll] = useState(false);
  useSkillSyncUpdates();

  // `/:workspaceSlug` may come first.
  const at = (path: string) => pathname.endsWith(path);

  const rows = assistants.map((assistant) => ({
    ...assistant,
    count:
      cards.filter(({ assistantIds }) => assistantIds.includes(assistant.id)).length +
      (own?.filter(({ agentId }) => agentId === assistant.id).length ?? 0),
  }));
  // One without skills is a click away, and stays listed while its page is open.
  const listed = (row: (typeof rows)[number]) =>
    showAll || row.count > 0 || at(assistantPath(row.id));
  const hidden = rows.filter((row) => !listed(row)).length;

  return (
    <NavPanelPortal navKey="skills">
      <SideBarLayout
        header={<SideBarHeaderLayout left={t('agentOwnedSkill.sidebar.title', { ns: 'chat' })} />}
        body={
          <Flexbox gap={12} paddingBlock={4} paddingInline={4}>
            <Flexbox gap={1}>
              <Row
                active={at(SKILLS_PATH) || at(SKILL_SYNC_PATH)}
                count={cards.length}
                icon={SkillsIcon}
                title={t('skillCenter.nav.library')}
                to={SKILLS_PATH}
              />
              <Row
                active={at(SKILL_INSTALL_PATH)}
                icon={StoreIcon}
                title={t('skillCenter.nav.install')}
                to={SKILL_INSTALL_PATH}
              />
            </Flexbox>
            {localAgents.length > 0 && (
              <Section title={t('skillCenter.agents.local')}>
                {localAgents.map((id) => (
                  <Row
                    active={at(localAgentPath(id))}
                    count={cards.filter((card) => hasAgent(card, id)).length}
                    icon={() => <LocalAgentIcon id={id} size={ICON_SIZE.lg} />}
                    key={id}
                    title={localAgentName(id)}
                    to={localAgentPath(id)}
                  />
                ))}
              </Section>
            )}
            {rows.length > 0 && (
              <Section title={t('skillCenter.agents.assistants')}>
                {rows.filter(listed).map(({ avatar, backgroundColor, count, id, name }) => (
                  <Row
                    active={at(assistantPath(id))}
                    count={count}
                    key={id}
                    title={name}
                    to={assistantPath(id)}
                    icon={() => (
                      <AgentAvatar
                        agentId={id}
                        avatar={avatar}
                        background={backgroundColor}
                        name={name}
                        size={20}
                      />
                    )}
                  />
                ))}
                {hidden > 0 && (
                  <NavItem
                    icon={ChevronDownIcon}
                    title={t('skillCenter.nav.more', { count: hidden })}
                    onClick={() => setShowAll(true)}
                  />
                )}
              </Section>
            )}
          </Flexbox>
        }
      />
    </NavPanelPortal>
  );
};

SkillSidebar.displayName = 'SkillSidebar';

export default SkillSidebar;
