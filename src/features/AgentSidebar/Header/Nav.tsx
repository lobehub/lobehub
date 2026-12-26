'use client';

import { Flexbox } from '@lobehub/ui';
import { BotPromptIcon, SkillsIcon } from '@lobehub/ui/icons';
import {
  CalendarClockIcon,
  DnaIcon,
  ListTodoIcon,
  MessageSquarePlusIcon,
  SearchIcon,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import urlJoin from 'url-join';

import { buildAgentSkillPath } from '@/features/AgentDocumentPage/navigation';
import { buildAgentProfileTabPath } from '@/features/AgentProfileTabs/tabOptions';
import NavItem from '@/features/NavPanel/components/NavItem';
import { isMacDesktop } from '@/features/NavPanel/ToggleLeftPanelButton';
import { useSelfLearningSurface } from '@/features/SelfLearning/SurfaceGate/useSelfLearningSurface';
import { useActiveLocation } from '@/hooks/useActiveLocation';
import { useActiveRouteParams } from '@/hooks/useActiveRouteParams';
import { usePermission } from '@/hooks/usePermission';
import { useQueryRoute } from '@/hooks/useQueryRoute';
import { useActionSWR } from '@/libs/swr';
import { topicActionKeys } from '@/libs/swr/keys';
import { preloadAgentResourceRoutes } from '@/spa/router/agentResourcePreload';
import {
  agentOwnedSkillActions,
  agentOwnedSkillSelectors,
  useAgentOwnedSkillStore,
} from '@/store/agentOwnedSkill';
import { useChatStore } from '@/store/chat';
import { topicSelectors } from '@/store/chat/selectors';
import { useGlobalStore } from '@/store/global';
import { isMobileSurface } from '@/utils/mobileSurface';

import { resolveAgentTaskNavEntry } from './agentTaskNavEntry';
import { isAgentProfileRoute } from './isAgentProfileRoute';
import { isAgentSkillPageRoute } from './isAgentSkillPageRoute';

interface NavProps {
  onOpenProfile: () => void;
  showProfile: boolean;
}

const Nav = ({ onOpenProfile, showProfile }: NavProps) => {
  const { t } = useTranslation('chat');
  const { t: tTopic } = useTranslation('topic');
  const { t: tSelfLearning } = useTranslation('selfLearning');
  const params = useActiveRouteParams();
  const agentId = params.aid;
  const { pathname, search } = useActiveLocation();
  // The profile entry owns a group of sub-views — profile / channels /
  // statistics / share. On mobile they stay switched by a Segmented while this
  // list remains in the drawer, so every one of them keeps this entry lit.
  // 下钻页 /self-evolving/:domainId 也算在这个入口下，否则点进去侧边栏就失焦了
  const isSelfLearningActive = pathname.includes('/self-evolving');
  const isProfileActive = isAgentProfileRoute(pathname) && !isSelfLearningActive;
  const taskNavEntry = resolveAgentTaskNavEntry({ pathname, search });
  const router = useQueryRoute();
  const { allowed: canCreateTopic } = usePermission('create_content');
  const toggleCommandMenu = useGlobalStore((s) => s.toggleCommandMenu);
  const switchTopic = useChatStore((s) => s.switchTopic);
  const [openNewTopicOrSaveTopic] = useChatStore((s) => [s.openNewTopicOrSaveTopic]);
  const isNewTopicSendInFlight = useChatStore(topicSelectors.isNewTopicSendInFlight);
  const { enabled: enableSelfLearning } = useSelfLearningSurface();
  // Self-evolving lives in the profile group; it stays here only where that group
  // cannot reach it: members with no profile entry, and the mobile Segmented.
  const showSelfLearningEntry = enableSelfLearning && (!showProfile || isMobileSurface());

  // The Skills entry opens the agent's first own skill; with none yet, the profile
  // Skills tab where skills are added.
  agentOwnedSkillActions.useFetchSkillList(agentId);
  const firstSkillId = useAgentOwnedSkillStore(
    (s) => agentOwnedSkillSelectors.getSkillList(agentId)(s)?.[0]?.id,
  );
  const isSkillPageActive = isAgentSkillPageRoute(pathname);

  const { mutate } = useActionSWR(topicActionKeys.openNewOrSave(), openNewTopicOrSaveTopic);
  const handleNewTopic = () => {
    if (!canCreateTopic || isNewTopicSendInFlight) return;
    // Always navigate to the bare agent chat URL — drops any sub-route
    // (/profile, /channel, /page, /cron/:cronId, …) and any `:topicId`
    // segment so the new topic isn't conflated with the previous URL.
    if (agentId) {
      router.push(urlJoin('/agent', agentId));
    }
    mutate();
  };

  return (
    <Flexbox gap={1} paddingInline={4}>
      <NavItem
        disabled={!canCreateTopic || isNewTopicSendInFlight}
        icon={MessageSquarePlusIcon}
        title={tTopic('actions.addNewTopic')}
        onClick={handleNewTopic}
      />
      {/* The macOS app opens search from the header instead. */}
      {!isMacDesktop && (
        <NavItem
          icon={SearchIcon}
          title={t('tab.search')}
          onClick={() => toggleCommandMenu(true, { mode: 'search', typeFilter: 'topic' })}
        />
      )}
      {showProfile && isMobileSurface() && (
        <NavItem
          active={isProfileActive}
          icon={BotPromptIcon}
          title={t('tab.profile')}
          onClick={onOpenProfile}
        />
      )}
      {showSelfLearningEntry && (
        <NavItem
          active={isSelfLearningActive}
          icon={DnaIcon}
          title={tSelfLearning('title')}
          onClick={() => {
            switchTopic(null, { skipRefreshMessage: true });
            router.push(urlJoin('/agent', agentId!, 'self-evolving'));
          }}
        />
      )}
      <NavItem
        active={taskNavEntry === 'goalsAndTasks'}
        icon={ListTodoIcon}
        title={t('tab.goalsAndTasks')}
        onClick={() => {
          switchTopic(null, { skipRefreshMessage: true });
          // push() carries the current query over; drop the scheduled collection
          // so leaving the scheduled entry for this one lands on the task list.
          router.push(urlJoin('/agent', agentId!, 'tasks'), { query: { collection: null } });
        }}
      />
      <NavItem
        active={taskNavEntry === 'scheduled'}
        icon={CalendarClockIcon}
        title={t('taskList.scheduled.title')}
        onClick={() => {
          switchTopic(null, { skipRefreshMessage: true });
          router.push(urlJoin('/agent', agentId!, 'tasks'), {
            query: { collection: 'scheduled' },
          });
        }}
      />
      <NavItem
        active={isSkillPageActive}
        icon={SkillsIcon}
        title={t('tab.skills')}
        onClick={() => {
          if (!agentId) return;
          switchTopic(null, { skipRefreshMessage: true });
          router.push(
            firstSkillId
              ? buildAgentSkillPath(agentId, firstSkillId)
              : buildAgentProfileTabPath(agentId, 'skills'),
            { query: { collection: null } },
          );
        }}
        onMouseEnter={() => {
          if (!agentId || !firstSkillId) return;
          void preloadAgentResourceRoutes().catch(() => {});
          void agentOwnedSkillActions.prefetchSkillDetail({ agentId, skillId: firstSkillId });
        }}
      />
    </Flexbox>
  );
};

export default Nav;
