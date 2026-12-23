import { AGENT_SIGNAL_SOURCE_TYPES } from '@lobechat/agent-signal/source';
import debug from 'debug';

import { MessageModel } from '@/database/models/message';
import type { LobeChatDatabase } from '@/database/type';

import type { RuntimeProcessorContext } from '../../runtime/context';
import { defineSourceHandler } from '../../runtime/middleware';
import {
  type ActionSkillManagementHandle,
  AGENT_SIGNAL_POLICY_ACTION_TYPES,
  type AgentSignalSkillSourceRef,
} from '../types';
import type { SkillManagementActionHandlerOptions } from './actions';
import { executeSkillManagementAction } from './actions';

const log = debug('lobe-server:agent-signal:completion-skill-synthesis');

interface CompletedTurnAnchors {
  /** Thread the completed turn ran under (assistant row), null on the main line. */
  threadId?: string;
  /** Start of the turn window — the initiating user message timestamp. */
  turnStartAt: Date;
  /** Id of the user message that initiated the completed turn. */
  userMessageId: string;
}

/**
 * Resolves the user message that initiated the completed turn by walking the
 * assistant message's parent chain (mirrors the `client.runtime.complete`
 * hydration). Returns undefined when the assistant message is missing, is not an
 * assistant turn, or has no user ancestor with content.
 */
const resolveCompletedTurnAnchors = async (
  db: LobeChatDatabase,
  userId: string,
  workspaceId: string | undefined,
  assistantMessageId: string,
): Promise<CompletedTurnAnchors | undefined> => {
  const messageModel = new MessageModel(db, userId, workspaceId);
  const assistant = await messageModel.findById(assistantMessageId);
  if (!assistant || assistant.role !== 'assistant') return undefined;

  const threadId = assistant.threadId ?? undefined;
  let parentId = assistant.parentId;
  const visited = new Set<string>([assistant.id]);

  while (typeof parentId === 'string') {
    if (visited.has(parentId)) return undefined;
    visited.add(parentId);

    const parent = await messageModel.findById(parentId);
    if (!parent) return undefined;
    if (parent.role === 'user') {
      if (!parent.content) return undefined;
      return {
        ...(threadId ? { threadId } : {}),
        turnStartAt: parent.createdAt,
        userMessageId: parent.id,
      };
    }

    parentId = parent.parentId;
  }

  return undefined;
};

/**
 * Options for the deferred completion-stage skill synthesis source handler.
 * Reuses the skill-management action handler dependencies; `procedureState`
 * provides the parked-candidate store.
 */
export type CompletionSkillSynthesisOptions = SkillManagementActionHandlerOptions;

/**
 * Builds the `agent.execution.completed` source handler that performs deferred
 * skill synthesis (skill synthesis delayed to turn completion so evidence
 * carries the full trajectory instead of just the user prompt).
 *
 * For a normal, non-error, non-self-iteration server execAgent turn it:
 * 1. Hydrates the completed turn (assistant -> user parent).
 * 2. Reads the candidate the inbound `agent.user.message` detect stage parked.
 * 3. Dispatches the skill-management run in its own topic with a reference to
 *    the turn (user message → final assistant reply); the run reads the whole
 *    turn through `readTopicTrajectory`. The receipt stays anchored to the
 *    assistant message, and the parked candidate is consumed so it synthesizes
 *    exactly once.
 *
 * Self-iteration completions (the skill run's own completion) carry a
 * `selfIteration` payload and are skipped, preventing recursion.
 */
export const createCompletionSkillSynthesisSourceHandler = (
  options: CompletionSkillSynthesisOptions,
) =>
  defineSourceHandler(
    AGENT_SIGNAL_SOURCE_TYPES.agentExecutionCompleted,
    'agent.execution.completed:skill-synthesis',
    async (source, ctx: RuntimeProcessorContext): Promise<void> => {
      const payload = source.payload;
      // Self-iteration runs (including the skill-management run itself) carry a
      // marker-derived selfIteration payload — never re-synthesize from them.
      if (payload.selfIteration) return;
      // `agent.execution.completed` is reused for non-terminal pauses
      // (waiting_for_async_tool / waiting_for_human): the turn's final assistant
      // product doesn't exist yet, so synthesizing now would read a partial
      // trajectory and consume the parked candidate before the real completion.
      if (payload.reason === 'waiting_for_async_tool' || payload.reason === 'waiting_for_human') {
        return;
      }
      if (!options.selfIterationEnabled) return;

      const skillIntentRecords = options.procedureState?.skillIntentRecords;
      if (!skillIntentRecords?.read) return;

      const assistantMessageId = payload.assistantMessageId ?? payload.anchorMessageId;
      const { topicId } = payload;
      if (!assistantMessageId || !topicId) return;

      const anchors = await resolveCompletedTurnAnchors(
        options.db,
        options.userId,
        options.workspaceId,
        assistantMessageId,
      );
      if (!anchors) return;
      const { threadId, userMessageId } = anchors;

      const record = await skillIntentRecords.read({
        scopeKey: ctx.scopeKey,
        sourceId: userMessageId,
      });
      // No parked candidate (or a client-runtime record without a synthesis
      // payload) — this turn is not a deferred skill candidate; no-op.
      if (!record?.pendingSynthesis) return;

      const { pendingSynthesis } = record;

      // The run reads this turn itself, page by page, in its own topic — a turn
      // can hold hundreds of tool calls, and embedding a prefix of them (the old
      // 40-message cap) only ever showed how the workflow started.
      const sources: AgentSignalSkillSourceRef[] = [
        {
          sinceMessageId: userMessageId,
          ...(threadId ? { threadId } : {}),
          topicId,
          untilMessageId: assistantMessageId,
        },
      ];

      const idempotencyKey = `${userMessageId}:skill:${userMessageId}`;
      const action: ActionSkillManagementHandle = {
        actionId: `${assistantMessageId}:completion:${userMessageId}:skill-management`,
        actionType: AGENT_SIGNAL_POLICY_ACTION_TYPES.skillManagementHandle,
        chain: { rootSourceId: userMessageId },
        payload: {
          ...((pendingSynthesis.agentId ?? payload.agentId)
            ? { agentId: pendingSynthesis.agentId ?? payload.agentId }
            : {}),
          assistantMessageId,
          ...(pendingSynthesis.conflictPolicy
            ? { conflictPolicy: pendingSynthesis.conflictPolicy }
            : {}),
          evidence: pendingSynthesis.evidence ?? [],
          idempotencyKey,
          message: pendingSynthesis.message,
          messageId: userMessageId,
          ...(record.reason ? { reason: record.reason } : {}),
          ...(pendingSynthesis.sourceHints ? { sourceHints: pendingSynthesis.sourceHints } : {}),
          sources,
          topicId,
        },
        signal: {
          signalId: `${userMessageId}:skill-synthesis`,
          signalType: 'signal.feedback.domain.skill',
        },
        source: { sourceId: source.sourceId, sourceType: source.sourceType },
        timestamp: source.timestamp,
      };

      log(
        '[completion-skill-synthesis] dispatching deferred skill synthesis user=%s assistant=%s op=%s',
        userMessageId,
        assistantMessageId,
        payload.operationId,
      );

      const result = await executeSkillManagementAction(action, options, ctx);

      // Consume the parked candidate so a duplicate completion (retry / repair)
      // cannot re-synthesize. Only on a genuine dispatch — a skipped idempotent
      // attempt already synthesized, and a failure should stay retryable.
      if (result.status === 'applied' && skillIntentRecords.write) {
        await skillIntentRecords.write({ ...record, pendingSynthesis: undefined });
      }
    },
  );
