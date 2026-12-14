import { INBOX_SESSION_ID } from '@lobechat/const';
import { agentDisplayName } from '@lobechat/types';
import { GroupBotSquareIcon } from '@lobehub/ui/icons';
import { Command } from 'cmdk';
import { Bot, Image } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import AgentAvatar from '@/components/AgentAvatar';
import Avatar from '@/components/Avatar';
import { buildSendMessagePath } from '@/features/Conversation/utils/urlMessageSend';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { useAgentStore } from '@/store/agent';
import { agentSelectors } from '@/store/agent/selectors';
import { useHomeStore } from '@/store/home';
import { homeAgentListSelectors } from '@/store/home/selectors';

import { useCommandMenuContext } from './CommandMenuContext';
import { CommandItem } from './components';
import { styles } from './styles';
import { useCommandMenu } from './useCommandMenu';

const AskAIMenu = memo(() => {
  const { t } = useTranslation(['common', 'chat', 'home']);
  const navigate = useWorkspaceAwareNavigate();
  const { handleAskLobeAI, handleAIPainting, closeCommandMenu } = useCommandMenu();
  const { search } = useCommandMenuContext();
  const inboxTitle = useAgentStore(agentSelectors.inboxAgentDisplayName);
  const inboxAvatar = useAgentStore(agentSelectors.inboxAgentAvatar);

  // Get agent list (limit to first 20 items for simplicity)
  const allAgents = useHomeStore(homeAgentListSelectors.allAgents);
  // Lobe AI has its own fixed row above, so its list item is left out.
  const agents = allAgents
    .filter((item) => item.type === 'agent' && item.slug !== INBOX_SESSION_ID)
    .slice(0, 20);

  const heading = search.trim()
    ? t('cmdk.askAIHeading', { query: `"${search.trim()}"` })
    : t('cmdk.askAIHeadingEmpty');

  const handleAgentBuilder = () => {
    const trimmedSearch = search.trim();
    closeCommandMenu(); // Close immediately
    if (trimmedSearch) {
      // Use sendAsAgent to create a blank agent and open agent builder
      useHomeStore.getState().sendAsAgent({ message: trimmedSearch });
    }
  };

  const handleGroupBuilder = () => {
    const trimmedSearch = search.trim();
    closeCommandMenu(); // Close immediately
    if (trimmedSearch) {
      // Use sendAsGroup to create a blank group and open group builder
      useHomeStore.getState().sendAsGroup({ message: trimmedSearch });
    }
  };

  const handleAgentSelect = (agentId: string) => {
    if (search.trim()) {
      navigate(buildSendMessagePath(`/agent/${agentId}`, search.trim()));
    } else {
      navigate(`/agent/${agentId}`);
    }
    closeCommandMenu();
  };

  return (
    <Command.Group heading={heading}>
      <Command.Item value="lobe-ai" onSelect={handleAskLobeAI}>
        <Avatar emojiScaleWithBackground avatar={inboxAvatar} shape="square" size={18} />
        <div className={styles.itemContent}>
          <div className={styles.itemLabel}>{inboxTitle}</div>
        </div>
      </Command.Item>
      <Command.Item value="agent-builder" onSelect={handleAgentBuilder}>
        <Bot className={styles.icon} />
        <div className={styles.itemContent}>
          <div className={styles.itemLabel}>{t('agentBuilder.title', { ns: 'chat' })}</div>
        </div>
      </Command.Item>
      <Command.Item value="group-builder" onSelect={handleGroupBuilder}>
        <GroupBotSquareIcon className={styles.icon} />
        <div className={styles.itemContent}>
          <div className={styles.itemLabel}>{t('starter.createGroup', { ns: 'home' })}</div>
        </div>
      </Command.Item>
      <Command.Item value="ai-painting" onSelect={handleAIPainting}>
        <Image className={styles.icon} />
        <div className={styles.itemContent}>
          <div className={styles.itemLabel}>{t('cmdk.aiPainting')}</div>
        </div>
      </Command.Item>

      {agents.map((agent) => (
        <CommandItem
          key={agent.id}
          title={agentDisplayName(agent, t('defaultAgent'))}
          trailingLabel={t('cmdk.search.agent')}
          value={`agent-${agent.id}`}
          variant="detailed"
          icon={
            <AgentAvatar
              agentId={agent.id}
              avatar={typeof agent.avatar === 'string' ? agent.avatar : undefined}
              name={agentDisplayName(agent, t('defaultAgent'))}
              shape="square"
              size={18}
            />
          }
          onSelect={() => handleAgentSelect(agent.id)}
        />
      ))}
    </Command.Group>
  );
});

AskAIMenu.displayName = 'AskAIMenu';

export default AskAIMenu;
