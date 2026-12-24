import type { BUILTIN_AGENT_SLUGS } from '@lobechat/builtin-agents';
import { type AgentSignalOperationMarker, RequestTrigger, ThreadType } from '@lobechat/types';

import { ThreadModel } from '@/database/models/thread';
import type { LobeChatDatabase } from '@/database/type';

/** The builtin self-iteration agent slugs an execAgent run can dispatch to. */
export type SelfIterationSlug =
  | typeof BUILTIN_AGENT_SLUGS.nightlyReview
  | typeof BUILTIN_AGENT_SLUGS.selfFeedbackIntent
  | typeof BUILTIN_AGENT_SLUGS.selfReflection
  | typeof BUILTIN_AGENT_SLUGS.skillCurator
  | typeof BUILTIN_AGENT_SLUGS.skillManagement;

export interface EnqueueSelfIterationRunInput {
  /** The user agent being reviewed — owns the run, marker, and isolated thread. */
  agentId: string;
  db: LobeChatDatabase;
  /**
   * Run-scoped marker (kind / sourceId / review window / anchors). Stamped onto
   * the operation so the S2 completion path can project receipts/briefs from
   * finalState. `marker.sourceId` MUST be the originating source id (not the new
   * operation id) so receipt ids stay stable / idempotent across replays.
   */
  marker: AgentSignalOperationMarker;
  /** Step budget for the run; falls back to the builtin agent's own default. */
  maxSteps?: number;
  /**
   * Model for the run, overriding the builtin agent row's stored one (a row keeps the model
   * it was created with, so a changed builtin default only reaches new rows otherwise).
   */
  model?: string;
  /** The evidence digest rendered as the user prompt (createAgentSignalSelfIterationPrompt). */
  prompt: string;
  /** Provider of {@link EnqueueSelfIterationRunInput.model}. */
  provider?: string;
  slug: SelfIterationSlug;
  /** Assistant message to anchor the isolated thread under, when one exists. */
  sourceMessageId?: string;
  /** Isolated-thread title (defaults to a generic self-iteration label). */
  threadTitle?: string;
  /** Topic the run is scoped to; a new topic is created when absent. */
  topicId?: string;
  userId: string;
  /** Workspace id when the run belongs to a team workspace; scopes the operation. */
  workspaceId?: string;
}

export interface EnqueueSelfIterationRunResult {
  operationId: string;
  threadId?: string;
  topicId: string;
}

/**
 * Dispatches a background self-iteration run (nightly-review / self-reflection /
 * self-feedback-intent) onto the unified async `execAgent` queue — the
 * replacement for the hand-rolled in-memory `AgentRuntime` + `executeSelfIteration`.
 *
 * - The builtin `slug` resolves the self-iteration tools server-side via the S1
 *   serverRuntime bridge (`agent-signal-{review,reflection,feedback-intent}`).
 * - `appContext.agentSignal` stamps the marker so the S2 completion handler
 *   projects receipts (and, for nightly-review, the brief is written in-run by
 *   the review tool primitive) from finalState.
 * - `suppressSignal: true` (and the slug being in `SELF_ITERATION_AGENT_SLUGS`)
 *   stop the synthesised user message from recursing into analyzeIntent.
 *
 * Fire-and-forget: returns as soon as the operation is enqueued (`autoStart`).
 * The run completes over later invocations; side effects land on completion.
 */
export const enqueueSelfIterationRun = async (
  input: EnqueueSelfIterationRunInput,
): Promise<EnqueueSelfIterationRunResult> => {
  // Isolate the run under the triggering assistant message (when present) so its
  // messages don't flatten into the main topic — mirrors the memory-writer path.
  let threadId: string | undefined;
  if (input.topicId && input.sourceMessageId) {
    try {
      const thread = await new ThreadModel(input.db, input.userId, input.workspaceId).create({
        agentId: input.agentId,
        sourceMessageId: input.sourceMessageId,
        title: input.threadTitle ?? 'Agent Signal Self-Iteration',
        topicId: input.topicId,
        type: ThreadType.Isolation,
      });
      threadId = thread?.id;
    } catch {
      // Non-fatal: omit topicId below so execAgent creates a separate builtin
      // topic instead of leaking the synthesized prompt into the user's topic.
    }
  }

  // Only attach the run to the user's topic when an isolation thread exists.
  // Passing `topicId` without `threadId` (e.g. self-feedback-intent /
  // self-reflection without `sourceMessageId`, or when thread creation fails)
  // writes the internal self-iteration prompt directly into the user's visible
  // chat history as a `role: 'user'` message.
  const scopedTopicId = threadId ? input.topicId : undefined;

  // Lazy-loaded on purpose: `AiAgentService` is the heavy agent-execution core
  // (eagerly touches server-only model-runtime env at module init). This dispatch
  // helper is reachable from the light agentSignal path, so a static import would
  // couple that whole subsystem into every importer.
  const { AiAgentService } = await import('@/server/services/aiAgent');
  const result = await new AiAgentService(input.db, input.userId, {
    workspaceId: input.workspaceId,
  }).execAgent({
    appContext: {
      // No agentId here — the run executes under the builtin `slug` (which
      // supplies its tools / systemRole / model). The reviewed user agent
      // travels on `marker.agentId`; execAgent prefers it for the operation +
      // tool-execution context so resource writes (skills) and receipts both
      // attribute to the reviewed agent, not the builtin one.
      agentSignal: input.marker,
      scope: 'chat',
      ...(scopedTopicId && input.sourceMessageId ? { sourceMessageId: input.sourceMessageId } : {}),
      suppressSignal: true,
      ...(threadId ? { threadId } : {}),
      ...(scopedTopicId ? { topicId: scopedTopicId } : {}),
    },
    autoStart: true,
    ...(input.maxSteps ? { maxSteps: input.maxSteps } : {}),
    ...(input.model ? { model: input.model } : {}),
    prompt: input.prompt,
    ...(input.provider ? { provider: input.provider } : {}),
    slug: input.slug,
    trigger: RequestTrigger.AgentSignal,
    userInterventionConfig: { approvalMode: 'headless' },
  });

  return {
    operationId: result.operationId,
    ...(threadId ? { threadId } : {}),
    topicId: result.topicId,
  };
};
