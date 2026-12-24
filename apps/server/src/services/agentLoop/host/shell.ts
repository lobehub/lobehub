import type { ToolRunResult } from '@lobechat/agent-runtime';
import { LocalSystemIdentifier } from '@lobechat/builtin-tool-local-system';
import { eq } from 'drizzle-orm';

import { MessageModel } from '@/database/models/message';
import { agentOperations, messages } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import type { ExecuteToolRequest } from '@/server/modules/AgentLoop/proto/host_pb';
import { SignalStatus } from '@/server/modules/AgentLoop/proto/signal_pb';
import {
  type AsyncShellResultDeps,
  completeDeferredShell,
  type CompleteDeferredShellOutcome,
  type DeferredShellResult,
} from '@/server/services/agentRuntime/AgentRuntimeService/asyncShellResult';
import {
  DEFERRED_SHELL_MISS_GRACE_MS,
  DEFERRED_SHELL_MISS_TTL_SECONDS,
} from '@/server/services/agentRuntime/AgentRuntimeService/constants';
import { archiveToolResultIfNeeded } from '@/server/services/toolExecution/archiveToolResult';

import type { TurnServices } from '../turn/services';
import type { ShellWait } from './continuation';
import { updateCard } from './lateResult';
import { type HostOperation, isEnded } from './operation';
import { resultEvent } from './reply';
import { controlResult } from './resultControl';

/** A visitor's turn keeps its rows out of what the owner reads by default. */
const messageModelOf = (db: LobeChatDatabase, operation: HostOperation) =>
  new MessageModel(db, operation.userId, operation.workspaceId ?? undefined, undefined, {
    includeShareVisitor: true,
  });

/** What the previous engine writes when the device never reported back. */
export async function shellExpired(
  db: LobeChatDatabase,
  operation: HostOperation,
  { toolCallId, toolMessageId }: Pick<ExecuteToolRequest, 'toolCallId' | 'toolMessageId'>,
  state: ShellWait,
): Promise<ToolRunResult> {
  const model = messageModelOf(db, operation);
  let result: ToolRunResult | undefined;
  const messageModel: Partial<AsyncShellResultDeps['messageModel']> = {
    findMessagePlugin: (async () => ({
      id: toolMessageId,
      state,
    })) as unknown as MessageModel['findMessagePlugin'],
    updateToolMessage: (async (_id, { content, pluginError, pluginState }) => {
      result = {
        content: content ?? '',
        error: pluginError ?? undefined,
        state: pluginState,
        success: false,
      };
      return { applied: true, success: true };
    }) as MessageModel['updateToolMessage'],
  };
  await completeDeferredShell(
    {
      controlCompletedToolResult: (input) => controlResult(model, operation, input),
      findParkedToolMessageId: async () => toolMessageId,
      messageModel: messageModel as AsyncShellResultDeps['messageModel'],
      tryResumeParentFromAsyncTool: async () => true,
    },
    {
      operationId: operation.id,
      reason: 'timeout',
      result: { content: null, success: false, toolCallId },
    },
  );
  if (!result) throw new Error('The command cannot be ended');
  return result;
}

/**
 * Hands the turn what a command reported after its call was over. The answer is
 * put together as the previous engine does it, but Go stores it. Throws when Go
 * cannot be reached, so that the report is sent again.
 */
export async function reportShell(
  { db, signal, store }: Pick<TurnServices, 'db' | 'signal' | 'store'>,
  turnId: string,
  result: DeferredShellResult,
): Promise<CompleteDeferredShellOutcome> {
  const loadTurn = async () => {
    const [row] = await db.select().from(agentOperations).where(eq(agentOperations.id, turnId));
    return row as HostOperation | undefined;
  };
  const operation = await loadTurn();
  if (!operation) return { handled: false, reason: 'not_awaiting', wait: 'operation_gone' };

  const model = messageModelOf(db, operation);
  let waiting = false;
  let answer: ToolRunResult | undefined;
  return completeDeferredShell(
    {
      archiveResult: async ({ maxLength, ...input }) =>
        (
          await archiveToolResultIfNeeded({
            ...input,
            identifier: LocalSystemIdentifier,
            limit: maxLength,
            serverDB: db,
            userId: operation.userId,
          })
        ).content,
      checkDeferredShellWait: async (_turnId, toolCallId) => {
        const current = await loadTurn();
        if (!current) return 'operation_gone';
        if (isEnded(current)) return 'operation_ended';
        const key = `shell-miss:${turnId}:${toolCallId}`;
        const now = Date.now();
        if (await store.setNew(key, String(now), DEFERRED_SHELL_MISS_TTL_SECONDS * 1000))
          return 'awaiting';
        const since = Number((await store.get(key)) ?? now);
        return now - since > DEFERRED_SHELL_MISS_GRACE_MS ? 'wait_expired' : 'awaiting';
      },
      controlCompletedToolResult: async (input) => {
        const controlled = await controlResult(model, operation, input);
        answer = controlled.result;
        return controlled;
      },
      // Go keeps the rows a turn waits for to itself. The row names its turn.
      findParkedToolMessageId: async () => undefined,
      messageModel: {
        findMessagePlugin: async () => undefined,
        findMessagePluginByToolCallId: async (...args) => {
          const plugin = await model.findMessagePluginByToolCallId(...args);
          waiting = (plugin?.state as { status?: string } | undefined)?.status === 'pending';
          return plugin;
        },
        updateToolMessage: async (id, { content, pluginError, pluginState }) => {
          // Go looks after its commands too, and may have been first.
          if (!waiting) return { applied: false, success: true };
          const [row] = await db
            .select({ metadata: messages.metadata })
            .from(messages)
            .where(eq(messages.id, id));
          const action = (row?.metadata as { loopAction?: { dispatchId?: string } } | null)
            ?.loopAction;
          if (!action?.dispatchId) return { applied: false, notFound: true, success: false };

          const { dispatchId } = action;
          const event = resultEvent(dispatchId, Date.now() - (result.executionTimeMs ?? 0), {
            attempts: 1,
            result: {
              ...answer!,
              content: content ?? '',
              error: pluginError ?? undefined,
              state: pluginState,
            },
          });
          if (event.kind.case !== 'result') throw new Error('Not a result');
          const { value } = event.kind;
          const response = await signal({
            actorId: '',
            kind: { case: 'toolResult', value },
            signalId: `tool_result:shell:${dispatchId}`,
            turnId,
          });
          switch (response?.status) {
            case SignalStatus.ACCEPTED:
            case SignalStatus.CONFLICT:
            case SignalStatus.DUPLICATE: {
              return { applied: response.status === SignalStatus.ACCEPTED, success: true };
            }
            case undefined:
            case SignalStatus.TURN_ENDED: {
              const card = { dispatchId, toolMessageId: id };
              await updateCard(db, operation, card, value, response?.currentJson);
              return { applied: true, success: true };
            }
            default: {
              throw new Error('The turn cannot take the result of a command yet');
            }
          }
        },
      },
      tryResumeParentFromAsyncTool: async () => waiting,
    },
    { operationId: turnId, result },
  );
}
