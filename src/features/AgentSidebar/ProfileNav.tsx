'use client';

import { cssVar, Flexbox, Icon, Text } from '@lobehub/ui';
import { SkillsIcon } from '@lobehub/ui/icons';
import type { LucideIcon } from 'lucide-react';
import {
  ArrowUpRightIcon,
  ChartColumnBigIcon,
  ChevronLeftIcon,
  CpuIcon,
  DnaIcon,
  GitBranchIcon,
  IdCardIcon,
  InboxIcon,
  KeyRoundIcon,
  LibraryBigIcon,
  MailIcon,
  MessageSquareHeartIcon,
  MonitorSmartphoneIcon,
  PackageCheckIcon,
  RadioTowerIcon,
  ScrollTextIcon,
  Share2Icon,
  UserRoundIcon,
  UsersIcon,
  WebhookIcon,
  WrenchIcon,
  ZapIcon,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import urlJoin from 'url-join';

import {
  type AgentProfileTab,
  buildAgentProfileTabPath,
  type BuiltinAgentProfileTab,
  groupAgentProfileTabOptions,
} from '@/features/AgentProfileTabs/tabOptions';
import { useAgentProfileTabOptions } from '@/features/AgentProfileTabs/useAgentProfileTabOptions';
import NavItem from '@/features/NavPanel/components/NavItem';
import SideBarLayout from '@/features/NavPanel/SideBarLayout';
import ToggleLeftPanelButton from '@/features/NavPanel/ToggleLeftPanelButton';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { useActiveRouteParams } from '@/hooks/useActiveRouteParams';
import { useAgentStore } from '@/store/agent';
import { agentByIdSelectors } from '@/store/agent/selectors';

import Agent from './Header/Agent';

const TAB_ICONS: Record<BuiltinAgentProfileTab, LucideIcon> = {
  'automations': ZapIcon,
  'channel': RadioTowerIcon,
  'character': IdCardIcon,
  'credentials': KeyRoundIcon,
  'deliveries': PackageCheckIcon,
  'engine': CpuIcon,
  'environment': MonitorSmartphoneIcon,
  'graph': GitBranchIcon,
  'inbox': InboxIcon,
  'instruction': ScrollTextIcon,
  'knowledge': LibraryBigIcon,
  'mail': MailIcon,
  'opening': MessageSquareHeartIcon,
  'permission': UsersIcon,
  'profile': UserRoundIcon,
  'self-evolving': DnaIcon,
  'share': Share2Icon,
  'skills': SkillsIcon,
  'statistics': ChartColumnBigIcon,
  'tools': WrenchIcon,
  'webhook': WebhookIcon,
};

interface ProfileNavProps {
  active: AgentProfileTab;
}

/** Replaces the topic sidebar while the agent's profile group is open. */
const ProfileNav = ({ active }: ProfileNavProps) => {
  const { t } = useTranslation('chat');
  const navigate = useWorkspaceAwareNavigate();
  const agentId = useActiveRouteParams().aid!;
  const options = useAgentProfileTabOptions(active, agentId);
  // A hosted agent has only a handful of pages, so they are listed without section headings.
  const hosted = useAgentStore(agentByIdSelectors.isAgentHostedById(agentId));

  return (
    <SideBarLayout
      body={
        <Flexbox gap={12} paddingInline={4}>
          {groupAgentProfileTabOptions(options, { flat: hosted }).map((group) => (
            <Flexbox gap={1} key={group.key}>
              {group.key !== 'general' && group.key !== 'profile' && (
                <Text
                  ellipsis
                  fontSize={12}
                  style={{ paddingBlock: 4, paddingInline: 8 }}
                  type={'secondary'}
                  weight={500}
                >
                  {t(`tab.group.${group.key}`)}
                </Text>
              )}
              {group.options.map(({ icon, label, onOpen, value }) => (
                <NavItem
                  icon={icon ?? TAB_ICONS[value as BuiltinAgentProfileTab]}
                  key={value}
                  title={label}
                  onClick={onOpen ?? (() => navigate(buildAgentProfileTabPath(agentId, value)))}
                  active={value === active}
                  // Leads out of the settings, so it says so before the click.
                  extra={
                    onOpen && (
                      <Icon
                        color={cssVar.colorTextQuaternary}
                        icon={ArrowUpRightIcon}
                        size={'small'}
                      />
                    )
                  }
                />
              ))}
            </Flexbox>
          ))}
        </Flexbox>
      }
      header={
        <>
          <Flexbox horizontal align={'center'} paddingBlock={8} paddingInline={4}>
            <NavItem
              as={'button'}
              flex={1}
              icon={ChevronLeftIcon}
              style={{ textAlign: 'start' }}
              title={t('tab.backToChat')}
              onClick={() => navigate(urlJoin('/agent', agentId))}
            />
            <ToggleLeftPanelButton drawerOnly />
          </Flexbox>
          <Flexbox horizontal paddingBlock={'0 8px'} paddingInline={6}>
            <Agent />
          </Flexbox>
        </>
      }
    />
  );
};

export default ProfileNav;
