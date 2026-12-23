import type {
  AgenticAttempt,
  BaseAction,
  ExecutorResult,
  SignalAttempt,
} from '@lobechat/agent-signal';
import { BUILTIN_AGENT_SLUGS } from '@lobechat/builtin-agents';
import { DEFAULT_PROVIDER } from '@lobechat/business-const';
import { DEFAULT_MODEL } from '@lobechat/const';

import type { LobeChatDatabase } from '@/database/type';
import type { AgentSignalOperationMarker } from '@/server/services/agentSignal/operationMarker';

import type { RuntimeProcessorContext } from '../../../runtime/context';
import { defineActionHandler } from '../../../runtime/middleware';
import { enqueueSelfIterationRun } from '../../../services/selfIteration/dispatch/enqueueSelfIterationRun';
import type { ProcedureStateService } from '../../../services/types';
import { hasAppliedActionIdempotency, markAppliedActionIdempotency } from '../../actionIdempotency';
import type { ActionSkillManagementHandle, AgentSignalSkillSourceRef } from '../../types';
import { AGENT_SIGNAL_POLICY_ACTION_TYPES } from '../../types';

export interface SkillManagementActionHandlerOptions {
  db: LobeChatDatabase;
  /**
   * Test seam: dispatch the async skill-management run. Defaults to the shared
   * `enqueueSelfIterationRun` (execAgent queue under the skill-management slug).
   */
  dispatch?: typeof enqueueSelfIterationRun;
  /** Optional procedure state (unused by the async path; kept for wiring parity). */
  procedureState?: Pick<ProcedureStateService, 'skillIntentRecords'>;
  /** User-visible response language; reserved for prompt localisation. */
  responseLanguage?: string;
  selfIterationEnabled: boolean;
  userId: string;
  /** Workspace id when the run belongs to a team workspace; scopes the skill write. */
  workspaceId?: string;
}

const finalizeAttempt = (
  startedAt: number,
  status: SignalAttempt['status'],
): SignalAttempt | AgenticAttempt => ({
  completedAt: Date.now(),
  current: 1,
  startedAt,
  status,
});

const toExecutorError = (actionId: string, error: unknown, startedAt: number): ExecutorResult => ({
  actionId,
  attempt: finalizeAttempt(startedAt, 'failed'),
  error: {
    cause: error,
    code: 'SKILL_MANAGEMENT_EXECUTION_FAILED',
    message: error instanceof Error ? error.message : String(error),
  },
  status: 'failed',
});

const toSkippedResult = (actionId: string, detail: string, startedAt: number): ExecutorResult => ({
  actionId,
  attempt: finalizeAttempt(startedAt, 'skipped'),
  detail,
  status: 'skipped',
});

const isSkillManagementAction = (action: BaseAction): action is ActionSkillManagementHandle =>
  action.actionType === AGENT_SIGNAL_POLICY_ACTION_TYPES.skillManagementHandle;

interface BuildSkillManagementAgentSignalMarkerInput {
  agentId: string;
  assistantMessageId?: string;
  sourceId: string;
  topicId?: string;
  triggerMessageId?: string;
}

export const buildSkillManagementAgentSignalMarker = ({
  agentId,
  assistantMessageId,
  sourceId,
  topicId,
  triggerMessageId,
}: BuildSkillManagementAgentSignalMarkerInput): AgentSignalOperationMarker => ({
  agentId,
  // Preserve the split: user feedback is the trigger; only a known assistant
  // reply is a durable receipt anchor. UI fallback happens in the chat list.
  ...(assistantMessageId ? { anchorMessageId: assistantMessageId } : {}),
  kind: 'skill',
  sourceId,
  ...(topicId ? { topicId } : {}),
  ...(triggerMessageId ? { triggerMessageId } : {}),
});

/**
 * Step budget for a Skill Curator run: room to page through long sources with
 * `lh topic view` and still write the skill.
 */
export const SKILL_CURATOR_MAX_STEPS = 40;

const renderSourceRef = (source: AgentSignalSkillSourceRef, index: number) =>
  [
    `- source ${index + 1}${index === 0 ? ' (primary)' : ''}: \`lh topic view ${source.topicId}\``,
    source.sinceMessageId ? `starting at message ${source.sinceMessageId}` : undefined,
    source.untilMessageId ? `ending at message ${source.untilMessageId}` : undefined,
    source.threadId ? `(in thread ${source.threadId})` : undefined,
  ]
    .filter(Boolean)
    .join(' ');

/**
 * Renders the skill-management evidence into the agent prompt. The builtin
 * skill-management agent's systemRole carries the behavioural instructions; this
 * only embeds the request (feedback message + routing reason) and either the
 * source conversations to read with `lh topic view` or, for legacy inbound
 * dispatches, an inline turn context.
 */
export const buildSkillFeedbackPrompt = (input: {
  agentId: string;
  evidence?: ActionSkillManagementHandle['payload']['evidence'];
  message: string;
  reason?: string;
  serializedContext?: string;
  /** Existing skills the request is about: refine it, or merge them when several are named. */
  skillDocumentIds?: string[];
  sourceId: string;
  sources?: AgentSignalSkillSourceRef[];
  userId: string;
}): string =>
  [
    `Agent id: ${input.agentId}`,
    `User id: ${input.userId}`,
    `Source id: ${input.sourceId}`,
    input.sources?.length || input.skillDocumentIds?.length
      ? 'Request (a reusable procedure to capture as a managed skill):'
      : 'User feedback (already routed to the skill domain — a reusable procedure to capture as a managed skill):',
    input.message,
    input.reason ? `Routing reason: ${input.reason}` : undefined,
    input.sources?.length
      ? [
          'Source conversations — read each in full with `lh topic view <topicId>` (page with --from / --limit until no messages are left):',
          ...input.sources.map(renderSourceRef),
        ].join('\n')
      : undefined,
    input.skillDocumentIds?.length
      ? `Existing skills this is about — read each with getManagedSkill before writing${
          input.skillDocumentIds.length > 1 ? ', and merge them into the first one' : ''
        }: ${input.skillDocumentIds.join(', ')}`
      : undefined,
    input.serializedContext ? `Turn context: ${input.serializedContext}` : undefined,
    input.evidence?.length ? `Evidence: ${JSON.stringify(input.evidence)}` : undefined,
  ]
    .filter(Boolean)
    .join('\n');

export interface DispatchSkillManagementRunInput {
  agentId: string;
  /** Receipt anchor: the assistant message the skill came from, when known. */
  assistantMessageId?: string;
  db: LobeChatDatabase;
  dispatch?: typeof enqueueSelfIterationRun;
  evidence?: ActionSkillManagementHandle['payload']['evidence'];
  message: string;
  reason?: string;
  serializedContext?: string;
  /** Existing skills the run should refine or merge, read before it writes. */
  skillDocumentIds?: string[];
  sourceId: string;
  sources?: AgentSignalSkillSourceRef[];
  /** Title of the thread a visible run works in. */
  threadTitle?: string;
  /** The user's topic the skill came from; receipts attach to it. */
  topicId?: string;
  /**
   * `'user'` when the user asked for this run explicitly (Save as skill), `'nightly-review'`
   * when the nightly review started it. Either lets its completion through without Labs.
   */
  trigger?: AgentSignalOperationMarker['trigger'];
  triggerMessageId?: string;
  userId: string;
  /**
   * Run in a thread under `assistantMessageId` in the user's topic, where the user can open it
   * and watch it work (the "Save as skill" entry), instead of a hidden topic of its own.
   */
  visible?: boolean;
  workspaceId?: string;
}

/**
 * Starts one background skill run: the Skill Curator or skill-management.
 *
 * With `sources` the run reads the source conversations itself with
 * `lh topic view` instead of receiving a transcript, so it is not capped to a
 * prefix of the turn. A `visible` run works in a thread of the user's topic,
 * which the user opens to follow it; a background one (deferred synthesis behind
 * Labs) gets a topic of its own and stays out of the user's chat. Receipts attach
 * to the user's topic through the marker either way. Without `sources` (legacy
 * inbound dispatch) the run stays in an isolation thread under the triggering
 * message, as before.
 *
 * A run with `sources` (or `skillDocumentIds`) executes under the Skill Curator (`skill-curator`: its own
 * prompt, the skill-curation skill, `lh` through the cloud sandbox, DeepSeek flash);
 * one without stays with `skill-management`.
 */
export const dispatchSkillManagementRun = async (input: DispatchSkillManagementRunInput) => {
  const prompt = buildSkillFeedbackPrompt({
    agentId: input.agentId,
    evidence: input.evidence,
    message: input.message,
    reason: input.reason,
    serializedContext: input.serializedContext,
    skillDocumentIds: input.skillDocumentIds,
    sourceId: input.sourceId,
    sources: input.sources,
    userId: input.userId,
  });

  // The run executes under a builtin slug, so attribute the
  // receipt to the reviewed user agent via `marker.agentId` (the operation's
  // own agentId is the builtin agent).
  const marker: AgentSignalOperationMarker = {
    ...buildSkillManagementAgentSignalMarker({
      agentId: input.agentId,
      ...(input.assistantMessageId ? { assistantMessageId: input.assistantMessageId } : {}),
      sourceId: input.sourceId,
      ...(input.topicId ? { topicId: input.topicId } : {}),
      ...(input.triggerMessageId ? { triggerMessageId: input.triggerMessageId } : {}),
    }),
    ...(input.trigger ? { trigger: input.trigger } : {}),
  };

  // Runs that read their sources themselves belong to the Skill Curator; same-turn feedback
  // with an embedded transcript stays with skill-management and its stored model.
  const curated = Boolean(input.sources?.length || input.skillDocumentIds?.length);
  const ownTopic = curated && !input.visible;
  // Keep child-thread isolation separate from receipt anchoring. The fallback
  // here prevents legacy inbound skill-management messages from flattening into
  // the main topic when there is no completed assistant boundary yet.
  const sourceMessageId = input.assistantMessageId ?? input.triggerMessageId;

  const dispatch = input.dispatch ?? enqueueSelfIterationRun;

  return dispatch({
    agentId: input.agentId,
    db: input.db,
    marker,
    ...(curated
      ? {
          maxSteps: SKILL_CURATOR_MAX_STEPS,
          // Passed explicitly so a curator row can never fall back to another stored model.
          model: DEFAULT_MODEL,
          provider: DEFAULT_PROVIDER,
          slug: BUILTIN_AGENT_SLUGS.skillCurator,
        }
      : { slug: BUILTIN_AGENT_SLUGS.skillManagement }),
    prompt,
    ...(!ownTopic && sourceMessageId ? { sourceMessageId } : {}),
    threadTitle: input.threadTitle ?? 'Agent Signal Skill',
    // No topic: execAgent opens a fresh builtin topic for the run.
    ...(!ownTopic && input.topicId ? { topicId: input.topicId } : {}),
    userId: input.userId,
    ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
  });
};

/**
 * Executes one skill-management action by enqueueing an async `execAgent` run
 * under the builtin `skill-management` slug. The run inspects existing managed
 * skills and applies one safe skill create/refine; its durable skill receipt is
 * projected on the `agent.execution.completed` completion path from finalState.
 *
 * Returns immediately with an `applied` (enqueued) status — no synchronous
 * decision/apply, no blocking executeSync, no Vercel timeout risk. Mirrors the
 * memory-writer async path (`handleUserMemoryAction`).
 */
export const executeSkillManagementAction = async (
  action: BaseAction,
  options: SkillManagementActionHandlerOptions,
  context: RuntimeProcessorContext,
): Promise<ExecutorResult> => {
  const startedAt = Date.now();
  const idempotencyKey =
    'idempotencyKey' in action.payload && typeof action.payload.idempotencyKey === 'string'
      ? action.payload.idempotencyKey
      : undefined;

  try {
    if (await hasAppliedActionIdempotency(context, idempotencyKey)) {
      return toSkippedResult(
        action.actionId,
        'Skill-management action already applied.',
        startedAt,
      );
    }

    if (!isSkillManagementAction(action)) {
      return toSkippedResult(
        action.actionId,
        'Unsupported skill-management action type.',
        startedAt,
      );
    }

    if (!options.selfIterationEnabled) {
      return toSkippedResult(action.actionId, 'Self iteration is disabled.', startedAt);
    }

    const message = action.payload.message?.trim();
    if (!message) {
      return toSkippedResult(
        action.actionId,
        'Missing skill-management action message.',
        startedAt,
      );
    }

    const agentId = action.payload.agentId;
    if (!agentId) {
      return toSkippedResult(
        action.actionId,
        'Missing agentId for skill-management action.',
        startedAt,
      );
    }

    const sourceId = idempotencyKey ?? action.actionId;
    const { assistantMessageId, messageId, topicId } = action.payload;
    const triggerMessageId = action.payload.triggerMessageId ?? messageId;

    await dispatchSkillManagementRun({
      agentId,
      ...(assistantMessageId ? { assistantMessageId } : {}),
      db: options.db,
      ...(options.dispatch ? { dispatch: options.dispatch } : {}),
      evidence: action.payload.evidence,
      message,
      reason: action.payload.reason,
      serializedContext: action.payload.serializedContext,
      sourceId,
      ...(action.payload.sources?.length ? { sources: action.payload.sources } : {}),
      ...(topicId ? { topicId } : {}),
      ...(triggerMessageId ? { triggerMessageId } : {}),
      userId: options.userId,
      ...(options.workspaceId ? { workspaceId: options.workspaceId } : {}),
    });

    await markAppliedActionIdempotency(context, idempotencyKey);

    return {
      actionId: action.actionId,
      attempt: finalizeAttempt(startedAt, 'succeeded'),
      detail: 'Skill write enqueued.',
      status: 'applied',
    };
  } catch (error) {
    return toExecutorError(action.actionId, error, startedAt);
  }
};

/**
 * Creates the action handler that enqueues async skill writes for skill-domain
 * feedback.
 *
 * Triggering workflow:
 *
 * {@link createFeedbackActionPlannerSignalHandler}
 *   -> `action.skill-management.handle`
 *     -> {@link defineSkillManagementActionHandler}
 *       -> {@link executeSkillManagementAction}
 */
export const defineSkillManagementActionHandler = (
  options: SkillManagementActionHandlerOptions,
) => {
  return defineActionHandler(
    AGENT_SIGNAL_POLICY_ACTION_TYPES.skillManagementHandle,
    'handler.skill-management.handle',
    async (action, context: RuntimeProcessorContext) => {
      return executeSkillManagementAction(action, options, context);
    },
  );
};
