import { DEFAULT_INBOX_TITLE } from '@lobechat/const';
import type { MessageSender } from '@lobechat/types';

import { useAgentStore } from '@/store/agent';
import { agentSelectors } from '@/store/agent/selectors';
import { useUserStore } from '@/store/user';
import { userProfileSelectors } from '@/store/user/selectors';

import { resolveSenderIdentity, type SenderIdentitySource } from '../../User/resolveSenderIdentity';

interface ReplySenderMessage extends SenderIdentitySource {
  agentId?: string | null;
  role?: string;
  sender?: MessageSender | null;
}

interface ResolveReplySenderNameOptions {
  agentTitle?: string;
  currentUserId?: string | null;
  message: ReplySenderMessage;
  selfTitle?: string;
  unknownLabel: string;
}

export const resolveReplySenderName = ({
  agentTitle,
  currentUserId,
  message,
  selfTitle,
  unknownLabel,
}: ResolveReplySenderNameOptions): string => {
  if (message.role !== 'user') return agentTitle || DEFAULT_INBOX_TITLE;

  return resolveSenderIdentity({
    currentUserId,
    message,
    selfAvatar: '',
    selfTitle,
    sender: message.sender,
    unknownLabel,
  }).title;
};

export const getReplySenderName = (
  message: ReplySenderMessage,
  contextAgentId: string | undefined,
  unknownLabel: string,
) => {
  const userState = useUserStore.getState();
  const agentId = message.agentId || contextAgentId;

  return resolveReplySenderName({
    agentTitle: agentId
      ? agentSelectors.getAgentMetaById(agentId)(useAgentStore.getState()).title
      : undefined,
    currentUserId: userProfileSelectors.userId(userState),
    message,
    selfTitle: userProfileSelectors.nickName(userState) ?? undefined,
    unknownLabel,
  });
};
