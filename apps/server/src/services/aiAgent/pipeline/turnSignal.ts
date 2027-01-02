import type { LobeChatDatabase } from '@lobechat/database';

import type { AgentConfigWithId } from '@/server/services/agent';
import { enqueueAgentSignalSourceEvent } from '@/server/services/agentSignal';
import { isDirectUserTurn } from '@/server/services/agentSignal/directUserTurn';
import { shouldSuppressSignal } from '@/server/services/agentSignal/suppressSignal';

import type { RunFacts } from '../runFacts';
import type { AgentShareGate } from '../shareGate/types';
import type { InternalExecAgentParams } from '../types';

export interface EnqueueUserTurnSignalDeps {
  afterCommit?: (work: () => void) => void;
  db: LobeChatDatabase;
  runFacts?: RunFacts;
  userId: string;
  workspaceId?: string;
}

export interface EnqueueUserTurnSignalInput {
  agentConfig: AgentConfigWithId;
  agentSender?: InternalExecAgentParams['agentSender'];
  agentSlug?: string | null;
  appContext?: InternalExecAgentParams['appContext'];
  botContext?: InternalExecAgentParams['botContext'];
  isHeteroAgent: boolean;
  isolatedVisitorUserId?: string;
  prompt: string;
  resolvedAgentId: string;
  shareGate?: AgentShareGate;
  topicId: string;
  trigger?: string;
  userMessageRecord?: { id: string; parentId?: string | null };
}

/**
 * Governance side-channel (feedback / self-iteration) for direct user turns on
 * the server-side LLM pipeline. Skips hetero runs, share visitors, and any
 * prompt not authored directly by the user.
 */
export const enqueueUserTurnSignal = (
  deps: EnqueueUserTurnSignalDeps,
  input: EnqueueUserTurnSignalInput,
): void => {
  const {
    agentConfig,
    agentSender,
    agentSlug,
    appContext,
    botContext,
    isHeteroAgent,
    isolatedVisitorUserId,
    prompt,
    resolvedAgentId,
    shareGate,
    topicId,
    trigger,
    userMessageRecord,
  } = input;

  if (
    !userMessageRecord ||
    isHeteroAgent ||
    shareGate ||
    isolatedVisitorUserId ||
    !isDirectUserTurn({ agentSender, appContext, botContext, trigger }) ||
    shouldSuppressSignal({ appContext, slug: agentSlug ?? undefined })
  ) {
    return;
  }

  const enqueue = () => {
    void enqueueAgentSignalSourceEvent(
      {
        payload: {
          agentId: resolvedAgentId,
          ...(!userMessageRecord.parentId && !appContext?.threadId
            ? { isConversationRoot: true }
            : {}),
          message: prompt,
          messageId: userMessageRecord.id,
          threadId: appContext?.threadId ?? undefined,
          topicId,
          trigger,
        },
        sourceId: userMessageRecord.id,
        sourceType: 'agent.user.message',
      },
      {
        agentId: resolvedAgentId,
        userId: deps.userId,
        workspaceId: deps.workspaceId,
      },
      {
        knownAgent: {
          id: resolvedAgentId,
          userId: agentConfig.userId,
          visibility: agentConfig.visibility,
          workspaceId: agentConfig.workspaceId,
        },
        userPreference: deps.runFacts?.userPreference(),
      },
    ).catch((error) => {
      console.error('[AgentSignal] Failed to enqueue the user message source event:', error);
    });
  };
  if (deps.afterCommit) deps.afterCommit(enqueue);
  else enqueue();
};
