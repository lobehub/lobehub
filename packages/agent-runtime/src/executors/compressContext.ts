import { contextReplayMessageIds } from '@lobechat/context-engine';

import { UsageCounter } from '../core';
import type { AgentRuntimeHost } from '../transport';
import type {
  AgentEvent,
  AgentInstruction,
  AnyHookEvent,
  GeneralAgentCompressionResultPayload,
  InstructionExecutor,
} from '../types';
import { findCompressionCutIndex } from '../utils/compressionCutPoint';

const getErrorMessage = (error: unknown): string => {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === 'string' && error) return error;
  if (error && typeof error === 'object') {
    const message = (error as { message?: unknown }).message;
    if (typeof message === 'string' && message) return message;
  }
  return String(error);
};

const dispatchLifecycle = (
  host: AgentRuntimeHost,
  type: Parameters<NonNullable<AgentRuntimeHost['lifecycle']>['dispatch']>[0]['type'],
  event: AnyHookEvent,
  serializedHooks: unknown,
) => {
  host.lifecycle
    ?.dispatch({
      event,
      serializedHooks,
      type,
    })
    .catch(() => {});
};

/**
 * `compress_context` executor — creates a compressed message group, asks the
 * configured compression model to summarize it, and returns a
 * `compression_result` phase that the agent can continue from.
 */
export const compressContext =
  (host: AgentRuntimeHost): InstructionExecutor =>
  async (instruction, state) => {
    const { payload } = instruction as Extract<AgentInstruction, { type: 'compress_context' }>;
    const { messages, currentTokenCount, keepRecentTokens = 0 } = payload;
    const { operation, transports } = host;
    const { operationId, stepIndex, userId } = operation;
    const events: AgentEvent[] = [];
    const newState = structuredClone(state);
    const topicId = state.origin?.topicId ?? operation.topicId;
    const workspaceId = state.origin?.workspaceId ?? operation.workspaceId;
    const agentId = operation.agentId ?? state.origin?.agentId;
    const groupId = operation.groupId ?? state.origin?.groupId;
    const threadId = operation.threadId ?? state.origin?.threadId;
    const compression = transports.compression;
    const llm = transports.llm;
    // The latest user turn is the active contract even after assistant/tool steps have followed it.
    // Keep it verbatim and re-inject it after the summary so compression can never demote a Task's
    // Current Work instruction into historical prose or reactivate an older objective.
    const latestUserMessage =
      messages.length > 1 ? messages.findLast((message) => message.role === 'user') : undefined;
    const preservedMessages = latestUserMessage ? [latestUserMessage] : [];
    const preservedMessageIds = new Set(
      preservedMessages.map((message) => message.id).filter((id): id is string => Boolean(id)),
    );
    const messagesToCompress = latestUserMessage
      ? messages.filter((message) => message !== latestUserMessage)
      : messages;
    const createNextContext = ({
      groupId,
      parentMessageId,
      skipped,
    }: GeneralAgentCompressionResultPayload) => ({
      payload: {
        groupId,
        parentMessageId,
        skipped,
      } as GeneralAgentCompressionResultPayload,
      phase: 'compression_result' as const,
      session: {
        messageCount: newState.messages.length,
        sessionId: operationId,
        status: 'running' as const,
        stepCount: state.stepCount + 1,
      },
    });

    const skippedResult = (parentMessageId?: string) => ({
      events,
      newState,
      nextContext: createNextContext({
        groupId: '',
        parentMessageId,
        skipped: true,
      }),
    });

    if (!topicId || !agentId || !compression || !llm) {
      return skippedResult();
    }

    dispatchLifecycle(
      host,
      'beforeCompact',
      {
        messageCount: messagesToCompress.length,
        operationId,
        stepIndex,
        tokenCount: currentTokenCount,
        userId,
      } as AnyHookEvent,
      state.host?.hooks,
    );

    let createdGroupId: string | undefined;

    try {
      const visibleIds = new Set(contextReplayMessageIds(messages));
      const dbMessages = (
        await transports.messages.query(
          {
            agentId,
            groupId,
            threadId,
            topicId,
          },
          { resolveAssetUrls: true },
        )
      ).filter(
        (message) =>
          (message.role === 'compressedGroup' ||
            message.threadId === undefined ||
            (message.threadId ?? null) === (threadId ?? null)) &&
          (visibleIds.has(message.id) ||
            (message.role === 'tool' && !!message.parentId && visibleIds.has(message.parentId))),
      );

      // A thread page also shows the main-conversation rows it branched from (and
      // their summaries), read back with `threadId: null`. They belong to the main
      // conversation, so a thread compaction leaves them alone. A row without the
      // field is left to the server, which scopes the group by its stored thread.
      // Only a group whose members all sit in this conversation can be superseded: the
      // server refuses to merge any other (e.g. one an earlier thread compaction mixed
      // with main-conversation rows), so its summary must not enter the new one either.
      const sourceCompressionGroups = dbMessages.filter(
        (message) =>
          message.role === 'compressedGroup' &&
          Boolean(message.id) &&
          message.threadId !== undefined &&
          (message.threadId ?? null) === (threadId ?? null),
      );
      const sourceGroupIds = sourceCompressionGroups
        .map((message) => message.id)
        .filter((id): id is string => Boolean(id));

      // Summarize only the history before the cut; the recent steps after it stay
      // verbatim so a long run keeps the exact paths, lines and tool results it is
      // acting on (see `findCompressionCutIndex`).
      const rows = dbMessages.filter(
        (message) => message.role !== 'compressedGroup' && Boolean(message.id),
      );
      const cutIndex = findCompressionCutIndex(rows, keepRecentTokens);
      const keptTailIds = new Set(rows.slice(cutIndex).map((message) => message.id));
      const messageIds = rows
        .slice(0, cutIndex)
        .filter((message) => !preservedMessageIds.has(message.id))
        .map((message) => message.id);

      if (
        (messageIds.length === 0 && sourceGroupIds.length === 0) ||
        messagesToCompress.length === 0
      ) {
        return skippedResult();
      }

      const latestAssistantMessage = dbMessages.findLast((message) => message.role === 'assistant');
      const parentMessageId =
        latestAssistantMessage?.id ??
        (sourceCompressionGroups.at(-1) as { lastMessageId?: string } | undefined)?.lastMessageId;
      const compressionModel =
        newState.modelRuntimeConfig?.compressionModel || newState.modelRuntimeConfig;

      if (!compressionModel?.model || !compressionModel?.provider) {
        return skippedResult(parentMessageId);
      }

      const compressionResult = await compression.createGroup({
        agentId,
        groupId,
        messageIds,
        sourceGroupIds,
        threadId,
        topicId,
        workspaceId,
      });
      createdGroupId = compressionResult.messageGroupId;

      const compressionPayload = await compression.buildPrompt({
        existingSummary: compressionResult.existingSummary,
        messages: compressionResult.messagesToSummarize,
      });

      let streamedSummary = '';
      if (compressionResult.signal?.aborted)
        throw Object.assign(new Error('Context compression cancelled'), { name: 'AbortError' });
      const summaryResult = await llm.stream(
        {
          messages: compressionPayload.messages,
          model: compressionModel.model,
          provider: compressionModel.provider,
          stream: true,
        },
        {
          onText: (text) => {
            streamedSummary += text;
            compression.updateGroup?.({
              content: streamedSummary,
              messageGroupId: compressionResult.messageGroupId,
            });
          },
        },
        compressionResult.signal,
      );

      if (compressionResult.signal?.aborted) {
        const abortError = new Error('Context compression cancelled');
        abortError.name = 'AbortError';
        throw abortError;
      }
      if (!summaryResult.content.trim())
        throw new Error('Context compression returned an empty summary');

      const finalCompression = await compression.finalizeGroup({
        agentId,
        content: summaryResult.content,
        groupId,
        messageGroupId: compressionResult.messageGroupId,
        sourceGroupIds,
        threadId,
        topicId,
        workspaceId,
      });

      const sourceGroupIdSet = new Set(sourceGroupIds);
      const finalizedMessagesFallback = compressionResult.messages
        ?.filter((message) => !sourceGroupIdSet.has(message.id))
        .map((message) =>
          message.id === compressionResult.messageGroupId
            ? { ...message, content: summaryResult.content }
            : message,
        );
      const compressedMessagesBase =
        finalCompression.messages ??
        finalizedMessagesFallback ??
        compressionResult.messagesToSummarize;
      const compressedMessages = [...compressedMessagesBase];

      // Re-inject anything kept verbatim that the returned list lacks, oldest first:
      // the latest user message (unless the tail already holds it), then the tail.
      const retainedMessages = [
        ...preservedMessages.filter((message) => !keptTailIds.has(message.id)),
        ...rows
          .slice(cutIndex)
          .map((row) => preservedMessages.find((message) => message.id === row.id) ?? row),
      ];
      for (const preservedMessage of retainedMessages) {
        if (
          !compressedMessages.some(
            (message) =>
              message === preservedMessage ||
              (Boolean(message.id) &&
                Boolean(preservedMessage.id) &&
                message.id === preservedMessage.id),
          )
        ) {
          compressedMessages.push(preservedMessage);
        }
      }

      // The summary covers history older than the kept tail, so it must precede
      // the tail. The group is dated at its newest member, but a member and the
      // first kept row can share a millisecond, so do not rely on the sort alone.
      const summaryIndex = compressedMessages.findIndex(
        (message) => message.id === compressionResult.messageGroupId,
      );
      const firstTailIndex = compressedMessages.findIndex((message) => keptTailIds.has(message.id));
      if (summaryIndex > firstTailIndex && firstTailIndex !== -1) {
        const [summary] = compressedMessages.splice(summaryIndex, 1);
        compressedMessages.splice(firstTailIndex, 0, summary);
      }

      newState.messages = compressedMessages;
      // Mid-run agent files live only in the tool result that found them, and
      // the summary may have replaced it. Forget them so the next file tool in
      // those directories shows them again; the start-of-run ones are in the
      // system prompt and unaffected.
      newState.discoveredAgentFiles = undefined;

      if (summaryResult.usage) {
        const { usage, cost } = UsageCounter.accumulateLLM({
          cost: newState.cost,
          model: compressionModel.model,
          modelUsage: summaryResult.usage,
          provider: compressionModel.provider,
          usage: newState.usage,
        });

        newState.usage = usage;
        if (cost) newState.cost = cost;
      }

      events.push({
        groupId: compressionResult.messageGroupId,
        parentMessageId,
        type: 'compression_complete',
      });

      dispatchLifecycle(
        host,
        'afterCompact',
        {
          groupId: compressionResult.messageGroupId,
          keptRecentMessages: keptTailIds.size,
          messagesAfter: compressedMessages.length,
          messagesBefore: messagesToCompress.length,
          operationId,
          stepIndex,
          summary: summaryResult.content.slice(0, 500),
          userId,
        } as AnyHookEvent,
        state.host?.hooks,
      );

      return {
        events,
        newState,
        nextContext: {
          ...createNextContext({
            groupId: compressionResult.messageGroupId,
            parentMessageId,
          }),
          session: {
            messageCount: compressedMessages.length,
            sessionId: operationId,
            status: 'running' as const,
            stepCount: state.stepCount + 1,
          },
        },
      };
    } catch (error) {
      if (createdGroupId && compression.rollbackGroup) {
        try {
          await compression.rollbackGroup({
            agentId,
            error,
            groupId,
            messageGroupId: createdGroupId,
            threadId,
            topicId,
            workspaceId,
          });
        } catch (rollbackError) {
          console.error('Failed to rollback context compression', rollbackError);
        }
      }

      dispatchLifecycle(
        host,
        'onCompactError',
        {
          error: getErrorMessage(error),
          operationId,
          stepIndex,
          tokenCount: currentTokenCount,
          userId,
        } as AnyHookEvent,
        state.host?.hooks,
      );

      events.push({ error, type: 'compression_error' });

      return skippedResult();
    }
  };
