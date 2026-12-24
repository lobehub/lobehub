import {
  AGENT_SIGNAL_SOURCE_TYPES,
  type AgentSignalSourceType,
  createSourceEvent,
  getSourceEventScopeKey,
} from '@lobechat/agent-signal/source';
import debug from 'debug';

import { getServerDB } from '@/database/server';
import { assertAgentUsableBy } from '@/database/utils/agent-access';
import { normalizeWorkspaceId } from '@/database/utils/workspace';
import { AgentSignalWorkflow } from '@/server/workflows/agentSignal';

import type { AgentSignalExecutionContext, AgentSignalSourceEventInput } from './emitter';
import {
  isNightlyReviewEnabledForUser,
  isNightlyReviewEnabledInPreference,
  isSelfLearningEnabledInPreference,
  primeAgentSignalUserGateCache,
} from './featureGate';
import { isAgentSignalScenarioEnabled } from './scenarios/meta';

const log = debug('lobe-server:agent-signal:service');

/** One AgentSignal async handoff result. */
export interface QueuedAgentSignalEmissionResult {
  accepted: boolean;
  scopeKey: string;
  workflowRunId: string;
}

/** Delivery options for one queued AgentSignal source event. */
export interface EnqueueAgentSignalSourceEventOptions {
  /**
   * Seconds the queue should hold the event before delivering it.
   *
   * @default 0
   */
  delaySeconds?: number;
  /**
   * The agent row the caller already loaded this turn through its scoped
   * model. When it satisfies the same usable predicate
   * {@link assertAgentUsableBy} checks, that read is skipped; otherwise the
   * assertion runs as usual.
   */
  knownAgent?: {
    id: string;
    userId: string;
    visibility?: string | null;
    workspaceId?: string | null;
  };
  /**
   * The context user's preference as the caller already read it this turn.
   * When given, the self-iteration gate reads the switch from it (a failed
   * read gates closed, like the live read) instead of reading the row again.
   */
  userPreference?: Promise<
    { lab?: { enableNightlyReview?: boolean; enableSelfLearning?: boolean } } | undefined
  >;
}

/**
 * Whether a known agent row satisfies the usable predicate the assertion
 * checks: in personal scope its owner's own row with no workspace, in a
 * workspace a public row of that workspace or the caller's own private row.
 * Anything else falls through to the assertion's own read.
 */
const isKnownAgentUsable = (
  agent: NonNullable<EnqueueAgentSignalSourceEventOptions['knownAgent']>,
  ctx: { userId: string; workspaceId?: string },
): boolean => {
  const workspaceId = normalizeWorkspaceId(ctx.workspaceId);
  if (!workspaceId) return agent.userId === ctx.userId && !normalizeWorkspaceId(agent.workspaceId);
  if (normalizeWorkspaceId(agent.workspaceId) !== workspaceId) return false;
  if (!agent.visibility || agent.visibility === 'public') return true;
  return agent.userId === ctx.userId;
};

/**
 * Enqueues one source event for async AgentSignal execution through Upstash Workflow.
 *
 * Use when:
 * - The caller should return quickly and let async policy execution happen out-of-band
 * - The source event should still reuse the normal AgentSignal normalization boundary
 *
 * Expects:
 * - Payload contains enough routing context to derive a stable scope key
 *
 * Returns:
 * - The accepted workflow run identifier and normalized scope key
 *
 * Kept in its own module on purpose: `procedure/*` needs this handoff, and importing
 * it from `emitter` would drag `orchestrator` into that low-level graph and close a
 * circular dependency (`procedure` → `emitter` → `orchestrator` → `policies` → `procedure`).
 */
export const enqueueAgentSignalSourceEvent = async <TSourceType extends AgentSignalSourceType>(
  input: AgentSignalSourceEventInput<TSourceType>,
  context: Pick<AgentSignalExecutionContext, 'agentId' | 'userId' | 'workspaceId'>,
  options: EnqueueAgentSignalSourceEventOptions = {},
): Promise<QueuedAgentSignalEmissionResult> => {
  const db = await getServerDB();

  // Reject signals targeting an agent the caller can't use. Source events from
  // user-facing TRPC routes (`emitSourceEvent` / `triggerSourceEvent`) accept a
  // free-form `agentId`; without this gate a workspace member could enqueue
  // events against another user's private agent. Server-internal callers always
  // pass an agentId the user owns, so the check is a no-op for them.
  if (context.agentId) {
    const known = options.knownAgent;
    const usable =
      known?.id === context.agentId &&
      isKnownAgentUsable(known, { userId: context.userId, workspaceId: context.workspaceId });
    if (!usable) {
      await assertAgentUsableBy(db, context.agentId, {
        userId: context.userId,
        workspaceId: context.workspaceId,
      });
    }
  }

  // With the caller's preference already in hand the gate is the same switch
  // the scenario gate reads; a failed read gates closed either way. Seeding
  // the gate cache keeps later checks from reading the row again.
  const knownPreference = options.userPreference
    ? await options.userPreference.catch(() => undefined)
    : undefined;
  if (options.userPreference) primeAgentSignalUserGateCache(context.userId, knownPreference);
  // Nightly review has its own switch, on by default; every other source follows Labs.
  const isNightlyReview =
    input.sourceType === AGENT_SIGNAL_SOURCE_TYPES.agentNightlyReviewRequested;
  const selfIterationEnabled = isNightlyReview
    ? options.userPreference
      ? isNightlyReviewEnabledInPreference(knownPreference)
      : await isNightlyReviewEnabledForUser(db, context.userId)
    : options.userPreference
      ? isSelfLearningEnabledInPreference(knownPreference)
      : await isAgentSignalScenarioEnabled('self-iteration', { db, userId: context.userId });
  if (!selfIterationEnabled) {
    return {
      accepted: false,
      scopeKey: input.scopeKey ?? getSourceEventScopeKey(input.payload),
      workflowRunId: '',
    };
  }

  const sourceEvent = createSourceEvent(input);

  log('Enqueueing source event payload=%O', {
    agentId: context.agentId,
    payload: sourceEvent.payload,
    scopeKey: sourceEvent.scopeKey,
    sourceId: sourceEvent.sourceId,
    sourceType: sourceEvent.sourceType,
    timestamp: sourceEvent.timestamp,
    userId: context.userId,
  });

  const trigger = await AgentSignalWorkflow.triggerRun(
    {
      agentId: context.agentId,
      sourceEvent,
      userId: context.userId,
      workspaceId: context.workspaceId,
    },
    { delaySeconds: options.delaySeconds },
  );

  return {
    accepted: true,
    scopeKey: sourceEvent.scopeKey,
    workflowRunId: trigger.workflowRunId,
  };
};
