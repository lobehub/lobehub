import { isDesktop } from '@lobechat/const';
import { agentDisplayName, type MessageSender } from '@lobechat/types';

import type {
  FtsSearchMessageResult,
  FtsSearchTopicResult,
} from '@/database/repositories/ftsSearch';
import {
  getAgentSender,
  resolveSenderIdentity,
  type SenderIdentitySource,
} from '@/features/Conversation/Messages/User/resolveSenderIdentity';

import type { TopicPreviewTarget } from '../types';

export interface MessageSpeakerAgent {
  avatar?: string | null;
  backgroundColor?: string | null;
  id?: string | null;
  name?: string | null;
  title?: string | null;
}

export interface ScopedAgentSummary {
  avatar?: string;
  backgroundColor?: string;
  id: string;
  name: string;
}

export interface ResolveMessageSpeakerInput {
  agent?: MessageSpeakerAgent | null;
  assistantFallbackLabel: string;
  content?: string | null;
  currentUserId?: string | null;
  isDesktopEnv?: boolean;
  metadata?: SenderIdentitySource['metadata'];
  remoteServerUrl?: string | null;
  role: string;
  selfAvatar?: string | null;
  selfTitle?: string | null;
  sender?: MessageSender | null;
  unknownLabel: string;
  youLabel: string;
}

export type ResolvedMessageSpeaker =
  | {
      agentId?: string;
      avatar?: string;
      background?: string;
      kind: 'agent';
      label: string;
      tooltipTitle: string;
    }
  | {
      avatar?: string;
      isOwn: boolean;
      kind: 'user';
      label: string;
      name: string;
      tooltipTitle: string;
    };

/**
 * Prefixes relative avatar paths with the desktop app's remote server origin.
 */
export const resolveDesktopAvatarUrl = (
  avatar: string | null | undefined,
  isDesktopEnv: boolean,
  remoteServerUrl?: string | null,
): string | undefined => {
  if (!avatar) return undefined;
  if (isDesktopEnv && remoteServerUrl && avatar.startsWith('/')) {
    return remoteServerUrl + avatar;
  }
  return avatar;
};

/**
 * Resolves the avatar identity and label for a search-result or preview message.
 * For user messages, reuses the conversation bubble's sender resolver so
 * workspace teammates, `agentSender`, and `botSender` are never misattributed
 * to the current viewer.
 */
export const resolveMessageSpeaker = ({
  agent,
  assistantFallbackLabel,
  content,
  currentUserId,
  isDesktopEnv = isDesktop,
  metadata,
  remoteServerUrl,
  role,
  selfAvatar,
  selfTitle,
  sender,
  unknownLabel,
  youLabel,
}: ResolveMessageSpeakerInput): ResolvedMessageSpeaker => {
  if (role === 'user') {
    const normalizedSender = sender
      ? {
          ...sender,
          avatar: resolveDesktopAvatarUrl(sender.avatar, isDesktopEnv, remoteServerUrl) ?? null,
        }
      : sender;
    const normalizedSelfAvatar =
      resolveDesktopAvatarUrl(selfAvatar, isDesktopEnv, remoteServerUrl) ?? '';
    const message: SenderIdentitySource = { content, metadata };
    const agentSender = getAgentSender(message);
    const resolved = resolveSenderIdentity({
      currentUserId,
      message,
      selfAvatar: normalizedSelfAvatar,
      selfTitle: selfTitle || undefined,
      sender: normalizedSender,
      unknownLabel,
    });

    if (agentSender) {
      const label = resolved.title || assistantFallbackLabel;
      return {
        agentId: agentSender.agentId,
        avatar: resolveDesktopAvatarUrl(resolved.avatar, isDesktopEnv, remoteServerUrl),
        kind: 'agent',
        label,
        tooltipTitle: label,
      };
    }

    const label = resolved.isOwn ? youLabel : resolved.title;
    const name = resolved.title || label;
    return {
      avatar: resolveDesktopAvatarUrl(resolved.avatar, isDesktopEnv, remoteServerUrl),
      isOwn: resolved.isOwn,
      kind: 'user',
      label,
      name,
      tooltipTitle: name,
    };
  }

  const label = agentDisplayName(agent, assistantFallbackLabel);
  return {
    agentId: agent?.id || undefined,
    avatar: resolveDesktopAvatarUrl(agent?.avatar, isDesktopEnv, remoteServerUrl),
    background: agent?.backgroundColor || undefined,
    kind: 'agent',
    label,
    tooltipTitle: label,
  };
};

/**
 * Resolves the owning agent metadata for a message hit inside CommandMenu search results,
 * falling back from the message's hydrated agent to the merged topic agent and scoped store.
 */
export const resolveSearchMessageAgent = (
  message: Pick<FtsSearchMessageResult, 'agent' | 'agentId' | 'description'>,
  scopedAgentById: ReadonlyMap<string, ScopedAgentSummary>,
  fallbackTopicAgent?: FtsSearchTopicResult['agent'],
  fallbackTopicAgentId?: string | null,
): MessageSpeakerAgent | null => {
  const hydrated = message.agent ?? fallbackTopicAgent;
  const agentId = message.agentId ?? fallbackTopicAgentId ?? hydrated?.id ?? null;
  const scoped = agentId ? scopedAgentById.get(agentId) : undefined;
  const fallbackLabel =
    message.description && message.description !== 'General Chat' ? message.description : undefined;
  if (!hydrated && !scoped && !fallbackLabel) return null;

  return {
    avatar: hydrated?.avatar ?? scoped?.avatar ?? null,
    backgroundColor: hydrated?.backgroundColor ?? scoped?.backgroundColor ?? null,
    id: agentId,
    name: hydrated?.name ?? scoped?.name ?? null,
    title: hydrated?.title ?? fallbackLabel ?? null,
  };
};

/**
 * Computes the optional trailing `· <agentName>` label for user message search rows.
 * Hidden when scoped to a single agent or for non-user roles.
 */
export const resolveUserAgentMetaLabel = ({
  activeAgentId,
  message,
  messageAgent,
}: {
  activeAgentId?: string;
  message: Pick<FtsSearchMessageResult, 'description' | 'role'>;
  messageAgent: MessageSpeakerAgent | null;
}): string | undefined => {
  if (activeAgentId || message.role !== 'user') return undefined;
  return (
    agentDisplayName(messageAgent) ||
    (message.description && message.description !== 'General Chat'
      ? message.description
      : undefined)
  );
};

/**
 * Builds the fallback topic agent for `TopicPreviewPane`, preferring target hydration
 * over the scoped agent list so preview identity stays accurate before lists load.
 */
export const resolvePreviewTopicAgent = ({
  resolvedAgentId,
  scopedAgentById,
  target,
}: {
  resolvedAgentId?: string;
  scopedAgentById: ReadonlyMap<string, ScopedAgentSummary>;
  target?: Pick<TopicPreviewTarget, 'agentAvatar' | 'agentBackground' | 'agentName'>;
}): MessageSpeakerAgent | null => {
  const topicScopedAgent = resolvedAgentId ? scopedAgentById.get(resolvedAgentId) : undefined;
  if (!resolvedAgentId && !target?.agentAvatar && !target?.agentName) return null;

  return {
    avatar: target?.agentAvatar ?? topicScopedAgent?.avatar ?? null,
    backgroundColor: target?.agentBackground ?? topicScopedAgent?.backgroundColor ?? null,
    id: resolvedAgentId ?? null,
    name: target?.agentName ?? topicScopedAgent?.name ?? null,
  };
};

/**
 * Resolves the owning agent for an individual message inside `TopicPreviewPane`.
 * Keeps hydrated `topicAgent` for matching `item.agentId`, avoids misattributing
 * other agents to `topicAgent`, and falls back to `topicAgent` when `item.agentId` is null.
 */
export const resolvePreviewMessageAgent = ({
  itemAgentId,
  resolvedAgentId,
  scopedAgentById,
  topicAgent,
}: {
  itemAgentId?: string | null;
  resolvedAgentId?: string;
  scopedAgentById: ReadonlyMap<string, ScopedAgentSummary>;
  topicAgent: MessageSpeakerAgent | null;
}): MessageSpeakerAgent | null => {
  if (itemAgentId && itemAgentId === resolvedAgentId) return topicAgent;

  const itemScopedAgent = itemAgentId ? scopedAgentById.get(itemAgentId) : undefined;
  if (itemScopedAgent) {
    return {
      avatar: itemScopedAgent.avatar ?? null,
      backgroundColor: itemScopedAgent.backgroundColor ?? null,
      id: itemScopedAgent.id,
      name: itemScopedAgent.name,
    };
  }

  return itemAgentId ? { id: itemAgentId } : topicAgent;
};
