import { type MessageSender } from '@lobechat/types';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { memo, useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import AgentAvatar from '@/components/AgentAvatar';
import UserAvatar from '@/components/UserAvatar';
import { type SenderIdentitySource } from '@/features/Conversation/Messages/User/resolveSenderIdentity';
import { useElectronStore } from '@/store/electron';
import { electronSyncSelectors } from '@/store/electron/selectors';
import { useUserStore } from '@/store/user';
import { userProfileSelectors } from '@/store/user/selectors';

import {
  type MessageSpeakerAgent,
  type ResolvedMessageSpeaker,
  resolveMessageSpeaker,
} from '../utils/messageSpeaker';
import HighlightedText from './HighlightedText';

export {
  type MessageSpeakerAgent,
  resolveDesktopAvatarUrl,
  type ResolvedMessageSpeaker,
  resolveMessageSpeaker,
  type ResolveMessageSpeakerInput,
} from '../utils/messageSpeaker';

const styles = stylex.create({
  agentMeta: {
    opacity: 0.7,
  },
  avatar: {
    display: 'inline-flex',
    flexShrink: 0,
    marginBlockStart: 1,
  },
  row: {
    display: 'flex',
    gap: 6,
    alignItems: 'flex-start',
    minWidth: 0,
  },
  snippet: {
    overflow: 'hidden',
    display: '-webkit-box',
    flex: '1',
    minWidth: 0,
    overflowWrap: 'anywhere',
    WebkitBoxOrient: 'vertical',
    WebkitLineClamp: 2,
  },
  snippetColor: {
    color: cssVar.colorTextTertiary,
  },
});

export interface UseResolvedMessageSpeakerParams {
  agent?: MessageSpeakerAgent | null;
  content?: string | null;
  metadata?: SenderIdentitySource['metadata'];
  role: string;
  sender?: MessageSender | null;
}

export const useResolvedMessageSpeaker = ({
  agent,
  content,
  metadata,
  role,
  sender,
}: UseResolvedMessageSpeakerParams): ResolvedMessageSpeaker => {
  const { t: tChat } = useTranslation('chat');
  const currentUserId = useUserStore(userProfileSelectors.userId);
  const selfAvatar = useUserStore(userProfileSelectors.userAvatar);
  const selfTitle = useUserStore(userProfileSelectors.displayUserName);
  const remoteServerUrl = useElectronStore(electronSyncSelectors.remoteServerUrl);

  const assistantFallbackLabel = tChat('workingPanel.search.role.assistant');
  const unknownLabel = tChat('sender.unknownMember');
  const youLabel = tChat('workingPanel.search.role.user');

  return useMemo(
    () =>
      resolveMessageSpeaker({
        agent,
        assistantFallbackLabel,
        content,
        currentUserId,
        metadata,
        remoteServerUrl,
        role,
        selfAvatar,
        selfTitle,
        sender,
        unknownLabel,
        youLabel,
      }),
    [
      agent,
      assistantFallbackLabel,
      content,
      currentUserId,
      metadata,
      remoteServerUrl,
      role,
      selfAvatar,
      selfTitle,
      sender,
      unknownLabel,
      youLabel,
    ],
  );
};

interface MessageSpeakerAvatarProps {
  size?: number;
  speaker: ResolvedMessageSpeaker;
}

export const MessageSpeakerAvatar = memo<MessageSpeakerAvatarProps>(({ size = 16, speaker }) => {
  if (speaker.kind === 'agent') {
    return (
      <AgentAvatar
        agentId={speaker.agentId}
        avatar={speaker.avatar}
        background={speaker.background}
        name={speaker.label}
        shape="square"
        size={size}
        title={speaker.tooltipTitle}
      />
    );
  }

  return (
    <UserAvatar
      avatar={speaker.avatar}
      name={speaker.name}
      shape="square"
      size={size}
      title={speaker.tooltipTitle}
    />
  );
});

MessageSpeakerAvatar.displayName = 'MessageSpeakerAvatar';

interface MessageSearchSnippetProps extends UseResolvedMessageSpeakerParams {
  agentMetaLabel?: string;
  searchQuery: string;
  snippet: string;
}

/**
 * Renders a message search hit as `[16px speaker avatar] [2-line clamped snippet]`
 * without any text speaker prefix or colon. Keeping the avatar in its own flex
 * sibling prevents `@lobehub/ui`'s block-level Avatar root from breaking
 * `-webkit-line-clamp: 2`.
 */
export const MessageSearchSnippet = memo<MessageSearchSnippetProps>(
  ({ agent, agentMetaLabel, content, metadata, role, searchQuery, sender, snippet }) => {
    const speaker = useResolvedMessageSpeaker({ agent, content, metadata, role, sender });

    return (
      <div {...stylex.props(styles.row)}>
        <span {...stylex.props(styles.avatar)}>
          <MessageSpeakerAvatar size={16} speaker={speaker} />
        </span>
        <div {...stylex.props(styles.snippet, styles.snippetColor)}>
          <HighlightedText query={searchQuery} text={snippet} />
          {agentMetaLabel && <span {...stylex.props(styles.agentMeta)}> · {agentMetaLabel}</span>}
        </div>
      </div>
    );
  },
);

MessageSearchSnippet.displayName = 'MessageSearchSnippet';

export default MessageSpeakerAvatar;
