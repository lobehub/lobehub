import { SOCIAL_URL } from '@lobechat/business-const';
import { DiscordIcon, GithubIcon } from '@lobehub/ui/icons';
import { Command } from 'cmdk';
import {
  Bot,
  FeatherIcon,
  FilePen,
  LibraryBig,
  ListTodo,
  MessageSquarePlusIcon,
  Monitor,
  Star,
} from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { openFeedbackModal } from '@/components/FeedbackModal';
import { getNavigableRoutes, getRouteById } from '@/config/routes';
import { FEEDBACK } from '@/const/url';
import { useHomeDashboardFeature } from '@/features/Dashboard/hooks/useDashboardFeature';
import { usePermission } from '@/hooks/usePermission';
import { useChatStore } from '@/store/chat';
import { topicSelectors } from '@/store/chat/selectors';

import { useCommandMenuContext } from './CommandMenuContext';
import { CommandItem } from './components';
import ContextCommands from './ContextCommands';
import { useCommandMenu } from './useCommandMenu';
import { stripWorkspacePrefix } from './utils/context';

const MainMenu = memo(() => {
  const { isCommandPrefix, pathname, menuContext, search, setPages, pages, onClose } =
    useCommandMenuContext();
  const normalizedPathname = stripWorkspacePrefix(pathname ?? '/');
  const hideAboutGroup = search.trim().length > 0 && !isCommandPrefix;
  const { t } = useTranslation('common');
  const { allowed: canCreate } = usePermission('create_content');
  const { enabled: dashboardEnabled } = useHomeDashboardFeature();
  // While the first send from the new-topic view is still creating the real
  // topic, openNewTopicOrSaveTopic is a no-op — disable the command instead of
  // letting it close the palette as a false success (same as the sidebar entry).
  const isNewTopicSendInFlight = useChatStore(topicSelectors.isNewTopicSendInFlight);

  const {
    handleCreateSession,
    handleCreateTopic,
    handleCreateLibrary,
    handleCreatePage,
    handleCreateTask,
    handleNavigate,
    handleExternalLink,
    handleCreateAgentTeam,
  } = useCommandMenu();

  return (
    <>
      <ContextCommands />

      <Command.Group>
        <CommandItem
          disabled={!canCreate}
          icon={<Bot />}
          unpinned={menuContext === 'agent' || menuContext === 'page'}
          value="create new agent assistant"
          onSelect={handleCreateSession}
        >
          {t('cmdk.newAgent')}
        </CommandItem>

        <CommandItem
          disabled={!canCreate}
          icon={<Bot />}
          keywords={[t('cmdk.newAgentTeam')]}
          unpinned={menuContext === 'agent' || menuContext === 'page'}
          value="create new agent team"
          onSelect={handleCreateAgentTeam}
        >
          {t('cmdk.newAgentTeam')}
        </CommandItem>

        {menuContext === 'agent' && (
          <CommandItem
            disabled={!canCreate || isNewTopicSendInFlight}
            icon={<MessageSquarePlusIcon />}
            unpinned={menuContext !== 'agent'}
            value="create new topic"
            onSelect={handleCreateTopic}
          >
            {t('cmdk.newTopic')}
          </CommandItem>
        )}

        <CommandItem
          disabled={!canCreate}
          icon={<FilePen />}
          value="create new page"
          onSelect={handleCreatePage}
        >
          {t('cmdk.newPage')}
        </CommandItem>

        <CommandItem
          disabled={!canCreate}
          icon={<ListTodo />}
          keywords={[t('cmdk.newTask')]}
          value="create new task"
          onSelect={handleCreateTask}
        >
          {t('cmdk.newTask')}
        </CommandItem>

        <CommandItem
          disabled={!canCreate}
          icon={<LibraryBig />}
          keywords={[t('cmdk.newLibrary')]}
          unpinned={menuContext !== 'resource'}
          value="create new library"
          onSelect={handleCreateLibrary}
        >
          {t('cmdk.newLibrary')}
        </CommandItem>

        {menuContext !== 'settings' &&
          (() => {
            const settingsRoute = getRouteById('settings');
            const SettingsIcon = settingsRoute?.icon;
            const keywords = settingsRoute?.keywordsKey
              ? t(settingsRoute.keywordsKey as any).split(' ')
              : settingsRoute?.keywords;
            return (
              <CommandItem
                icon={SettingsIcon && <SettingsIcon />}
                keywords={keywords}
                value="settings"
                onSelect={() => handleNavigate(settingsRoute?.path || '/settings')}
              >
                {t('cmdk.settings')}
              </CommandItem>
            );
          })()}

        <CommandItem
          icon={<Monitor />}
          value="theme"
          onSelect={() => setPages([...pages, 'theme'])}
        >
          {t('cmdk.theme')}
        </CommandItem>
      </Command.Group>

      <Command.Group heading={t('cmdk.navigate')}>
        {getNavigableRoutes()
          // The home dashboard is personal-only and behind the `dashboard` flag.
          .filter((route) => route.id !== 'dashboard' || dashboardEnabled)
          .map((route) => {
            const RouteIcon = route.icon;
            const keywords = route.keywordsKey
              ? t(route.keywordsKey as any).split(' ')
              : route.keywords;
            return (
              !normalizedPathname.startsWith(route.pathPrefix) && (
                <CommandItem
                  icon={<RouteIcon />}
                  key={route.id}
                  keywords={keywords}
                  value={route.id}
                  onSelect={() => handleNavigate(route.path)}
                >
                  {t(route.cmdkKey as any)}
                </CommandItem>
              )
            );
          })}
      </Command.Group>

      {!hideAboutGroup && (
        <Command.Group heading={t('cmdk.about')}>
          <CommandItem
            icon={<FeatherIcon />}
            keywords={t('cmdk.keywords.contactUs').split(' ')}
            value="contact-via-email"
            onSelect={() => {
              // Close the palette through the context handler (which runs the exit
              // animation and clears the local `isVisible` state) before opening the
              // modal. `openFeedbackModal` only flips the store flag, which alone
              // doesn't unmount the palette — so without this it stays on screen.
              onClose();
              openFeedbackModal();
            }}
          >
            {t('cmdk.contactUs')}
          </CommandItem>
          <CommandItem
            icon={<GithubIcon />}
            keywords={t('cmdk.keywords.submitIssue').split(' ')}
            value="submit-issue"
            onSelect={() => handleExternalLink(FEEDBACK)}
          >
            {t('cmdk.submitIssue')}
          </CommandItem>
          <CommandItem
            icon={<Star />}
            keywords={t('cmdk.keywords.starGitHub').split(' ')}
            value="star-github"
            onSelect={() => handleExternalLink(SOCIAL_URL.github)}
          >
            {t('cmdk.starOnGitHub')}
          </CommandItem>
          <CommandItem
            icon={<DiscordIcon />}
            keywords={t('cmdk.keywords.discord').split(' ')}
            value="discord"
            onSelect={() => handleExternalLink(SOCIAL_URL.discord)}
          >
            {t('cmdk.communitySupport')}
          </CommandItem>
        </Command.Group>
      )}
    </>
  );
});

MainMenu.displayName = 'MainMenu';

export default MainMenu;
