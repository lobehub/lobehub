import type { AgentSignalSource, BaseAction, ExecutorResult } from '@lobechat/agent-signal';
import { REALTIME_USER_TOPICS } from '@lobechat/const';
import { LayersEnum } from '@lobechat/types';

import { emitChange } from '@/server/services/realtime';

import { AGENT_SIGNAL_DEFAULTS } from '../constants';
import { redisReceiptStore } from '../store/adapters/redis/receiptStore';
import type {
  ActionPlan,
  ActionResult,
  ActionType,
  EvidenceRef,
  Idea,
  IterationMode,
  Plan,
  RunResult,
  SelfFeedbackIntent,
} from './selfIteration/types';
import { ActionStatus, ReviewRunStatus, Scope } from './selfIteration/types';

/** Metadata envelope used by self-iteration receipts. */
export interface AgentSignalReceiptMetadata {
  /** Number of action results summarized by a review receipt. */
  actionCount?: number;
  /** Agent Signal action status for action receipts. */
  actionStatus?: ActionStatus;
  /** Agent Signal action type for action receipts. */
  actionType?: ActionType;
  /** Agent document binding id used when reopening or auditing a rolled-back skill refinement. */
  agentDocumentId?: string;
  /** Backing document id used by the rollback endpoint. */
  documentId?: string;
  /** Evidence refs used by the reviewer/planner. */
  evidenceRefs?: EvidenceRef[];
  /** Current-document timestamp the rollback expects to still be present before restoring history. */
  expectedCurrentDocumentUpdatedAt?: string;
  /** Document history id captured immediately before the skill refinement. */
  historyId?: string;
  /** User-local date for nightly receipts. */
  localDate?: string;
  /** SelfIteration review scope that produced the receipt. */
  reviewScope?: Scope;
  /** Rollback availability/status for the linked mutation. */
  rollbackStatus?:
    'available' | 'conflict' | 'failed' | 'not_found' | 'rolled_back' | 'unsupported';
  /** Scoped self-reflection id for non-nightly review receipts. */
  scopeId?: string;
  /** Scoped self-reflection namespace for non-nightly review receipts. */
  scopeType?: string;
  /** Self-iteration output metadata persisted for reflection and declared-intent review receipts. */
  selfIteration?: {
    /** Non-actionable ideas captured by the shared self-iteration runtime. */
    ideas?: Idea[];
    /** Immediate intents captured by reflection or declared-intent runs. */
    intents?: SelfFeedbackIntent[];
    /** Runtime mode that produced the metadata. */
    mode: IterationMode;
    /** Reflection trigger reason when available. */
    reason?: string;
    /** Scope that bounded the runtime source. */
    scope?: { id: string; type: string };
    /** Source id that produced this metadata. */
    sourceId: string;
    /** Tool call that declared the intent when available. */
    toolCallId?: string;
    /** Evidence window used by the run when available. */
    window?: { end: string; start: string };
  };
  /** Registry skill a refine published a version of; undo republishes the version before it. */
  skillId?: string;
  /** Registry version the refine published; undo requires it to still be the latest. */
  skillVersion?: number;
  /** Source type that produced the receipt. */
  sourceType?: string;
  /** IANA timezone used for nightly receipt projection. */
  timezone?: string;
}

/**
 * User-visible Agent Signal receipt persisted for recent topic activity.
 */
export interface AgentSignalReceipt {
  /** Agent that owns the topic. */
  agentId: string;
  /** Assistant message this receipt should render under when known. */
  anchorMessageId?: string;
  /** Millisecond timestamp used for newest-first receipt indexes. */
  createdAt: number;
  /** Fallback detail copy for clients without locale keys. */
  detail: string;
  /** Stable receipt id used as Redis member and payload key suffix. */
  id: string;
  /** User-facing durable outcome domain. */
  kind: 'memory' | 'review' | 'skill';
  /** Structured metadata for audit, brief linking, and eval assertions. */
  metadata?: AgentSignalReceiptMetadata;
  /** Agent runtime operation that produced the receipt, when known. */
  operationId?: string;
  /** Source event id that triggered the receipt. */
  sourceId: string;
  /** Source event type that triggered the receipt. */
  sourceType: string;
  /** User-facing terminal status. */
  status: 'applied' | 'completed' | 'failed' | 'proposed' | 'skipped' | 'updated';
  /** Snapshot of the resource affected when the receipt was produced. */
  target?: {
    /** Agent-document binding id for the concrete resource that should be opened. */
    agentDocumentId?: string;
    /** Backing document id for the concrete resource that should be opened in document UIs. */
    documentId?: string;
    /** Backing resource id for future navigation when still available. Skill ids use `documents.id`. */
    id?: string;
    /** User memory base id for audit and fallback lookup. */
    memoryId?: string;
    /** User memory layer used to route memory receipts to their detail page. */
    memoryLayer?: LayersEnum;
    /** Memory write kind; only `create` memory receipts can be undone. */
    operation?: 'create' | 'remove' | 'update';
    /** Short summary captured at write time. */
    summary?: string;
    /**
     * Human-readable resource title captured at write time. Absent when the write had no
     * attributable title; clients then render a localized fallback by receipt kind.
     */
    title?: string;
    /** User-facing resource domain. */
    type: 'memory' | 'skill';
  };
  /** Fallback title copy for clients without locale keys. */
  title: string;
  /** Topic where the receipt should be listed. */
  topicId: string;
  /** Message that triggered the Agent Signal source, when known. */
  triggerMessageId?: string;
  /** Owner used to enforce topic index isolation. */
  userId: string;
}

/** Query input for one scoped receipt page. */
export interface AgentSignalReceiptListInput {
  /** Agent whose topic receipts should be listed. */
  agentId: string;
  /** Zero-based sorted-set offset for the next page. */
  cursor?: number;
  /** Maximum receipt count to return. */
  limit: number;
  /** Exclusive lower createdAt boundary for polling only newer receipts. */
  sinceCreatedAt?: number;
  /** Topic whose receipts should be listed. */
  topicId: string;
  /** Current authenticated user. */
  userId: string;
}

/** Newest-first receipt page. */
export interface AgentSignalReceiptListResult {
  /** Next zero-based sorted-set offset, when another page exists. */
  cursor?: number;
  /** Receipts newest first. */
  receipts: AgentSignalReceipt[];
}

/** Storage contract for user-visible Agent Signal receipt history. */
export interface AgentSignalReceiptStore {
  /** Persists a new receipt payload into the recent-history store. */
  appendReceipt: (receipt: AgentSignalReceipt, ttlSeconds: number) => Promise<boolean>;
  /** Reads one persisted receipt payload by id when the store supports direct lookup. */
  getReceipt?: (receiptId: string) => Promise<AgentSignalReceipt | undefined>;
  /** Lists recent receipts for one scoped topic surface. */
  listReceipts: (input: AgentSignalReceiptListInput) => Promise<AgentSignalReceiptListResult>;
  /** Rewrites the persisted metadata envelope for one receipt when the store supports in-place updates. */
  updateReceiptMetadata?: (
    receiptId: string,
    metadata: AgentSignalReceiptMetadata,
  ) => Promise<AgentSignalReceipt | undefined>;
}

interface ProjectAgentSignalReceiptsInput {
  actions: BaseAction[];
  results: ExecutorResult[];
  source: AgentSignalSource;
  userId: string;
}

interface PersistAgentSignalReceiptsOptions {
  store?: AgentSignalReceiptStore;
}

/** Input used to create one self-iteration review summary receipt. */
export interface CreateReviewSummaryReceiptInput {
  /** Agent that owns the reviewed scope. */
  agentId: string;
  /** Millisecond timestamp for receipt ordering. */
  createdAt?: number;
  /** User-local date for nightly reviews. */
  localDate?: string;
  /** Normalized self-iteration plan that was executed. */
  plan: Plan;
  /** Aggregated executor result for the review. */
  result: RunResult;
  /** Scoped review id for self-reflection and intent runs. */
  scopeId?: string;
  /** Scoped review namespace for self-reflection and intent runs. */
  scopeType?: string;
  /** Optional self-iteration metadata persisted only on the source-level summary receipt. */
  selfIteration?: AgentSignalReceiptMetadata['selfIteration'];
  /** Source id that triggered the review. */
  sourceId: string;
  /** Source type that triggered the review. */
  sourceType: string;
  /** IANA timezone for nightly reviews. */
  timezone?: string;
  /** Topic index id for topic-local receipts. Falls back to source id for day-level receipts. */
  topicId?: string;
  /** User that owns the reviewed agent. */
  userId: string;
}

/** Input used to create one self-review action receipt. */
export interface CreateSelfReviewActionReceiptInput {
  /** Planner-normalized action. */
  action: ActionPlan;
  /** Agent that owns the reviewed scope. */
  agentId: string;
  /** Millisecond timestamp for receipt ordering. */
  createdAt?: number;
  /** User-local date for nightly reviews. */
  localDate?: string;
  /** Executor result for the action. */
  result: ActionResult;
  /** Review scope that produced this action. */
  reviewScope: Scope;
  /** Scoped review id for self-reflection and intent runs. */
  scopeId?: string;
  /** Scoped review namespace for self-reflection and intent runs. */
  scopeType?: string;
  /** Source id that triggered the review. */
  sourceId: string;
  /** Source type that triggered the review. */
  sourceType: string;
  /** IANA timezone for nightly reviews. */
  timezone?: string;
  /** Topic index id for topic-local receipts. Falls back to source id for day-level receipts. */
  topicId?: string;
  /** User that owns the reviewed agent. */
  userId: string;
}

/** Input used to create all receipts for one self-review run. */
export interface CreateSelfReviewReceiptsInput extends Omit<
  CreateReviewSummaryReceiptInput,
  'plan'
> {
  /** Normalized self-iteration plan that was executed. */
  plan: Plan;
}

/** Input used to create all receipts for one self-feedback or self-reflection run. */
export interface CreateSelfFeedbackReceiptsInput extends Omit<
  CreateReviewSummaryReceiptInput,
  'plan'
> {
  /** Normalized self-iteration plan that was executed. */
  plan: Plan;
}

const getPayloadString = (payload: Record<string, unknown>, key: string) => {
  const value = payload[key];

  return typeof value === 'string' && value.length > 0 ? value : undefined;
};

const getClampedString = (value: string, maxLength = 96) =>
  value.length > maxLength ? `${value.slice(0, maxLength - 1)}...` : value;

const isMemoryLayer = (value: unknown): value is LayersEnum => {
  return Object.values(LayersEnum).includes(value as LayersEnum);
};

const getReceiptTarget = (
  action: BaseAction,
  result: ExecutorResult,
  kind: AgentSignalReceipt['kind'],
): AgentSignalReceipt['target'] | undefined => {
  const target = result.output?.target;

  if (target && typeof target === 'object') {
    const payload = target as Record<string, unknown>;
    const title = typeof payload.title === 'string' ? payload.title.trim() : undefined;
    const type =
      payload.type === 'memory' || payload.type === 'skill'
        ? payload.type
        : kind === 'skill'
          ? 'skill'
          : 'memory';

    if (title) {
      return {
        ...(typeof payload.agentDocumentId === 'string' && payload.agentDocumentId.length > 0
          ? { agentDocumentId: payload.agentDocumentId }
          : {}),
        ...(typeof payload.documentId === 'string' && payload.documentId.length > 0
          ? { documentId: payload.documentId }
          : {}),
        ...(typeof payload.id === 'string' && payload.id.length > 0 ? { id: payload.id } : {}),
        ...(type === 'memory' && typeof payload.memoryId === 'string' && payload.memoryId.length > 0
          ? { memoryId: payload.memoryId }
          : {}),
        ...(type === 'memory' && isMemoryLayer(payload.memoryLayer)
          ? { memoryLayer: payload.memoryLayer }
          : {}),
        ...(typeof payload.summary === 'string' && payload.summary.length > 0
          ? { summary: payload.summary }
          : {}),
        title,
        type,
      };
    }
  }

  if (kind !== 'memory') return;
};

const toReceiptKind = (
  _action: BaseAction,
): Pick<AgentSignalReceipt, 'detail' | 'kind' | 'status' | 'title'> | undefined => {
  // Memory and skill receipts are no longer projected synchronously here: both
  // the memory writer and the skill-management action now run as async execAgent
  // runs, so their receipts are projected on the completion path from the run's
  // finalState (see selfIteration/completion). Projecting one here too would
  // duplicate it — and with a premature, empty target, since at this point the
  // write has only been enqueued.
  return;
};

const getReceiptTopicId = (input: { sourceId: string; topicId?: string }) =>
  input.topicId ?? input.sourceId;

const getActionReceiptKind = (action: ActionPlan): AgentSignalReceipt['kind'] =>
  action.operation?.domain === 'memory' || action.operation?.domain === 'skill'
    ? action.operation.domain
    : 'review';

const getActionReceiptStatus = (status: ActionStatus): AgentSignalReceipt['status'] | undefined => {
  if (status === ActionStatus.Applied) return 'applied';
  if (status === ActionStatus.Proposed) return 'proposed';

  return;
};

const getActionReceiptTitle = (action: ActionPlan, result: ActionResult) => {
  if (result.summary) return getClampedString(result.summary);
  if (action.actionType === 'write_memory') return 'Memory self-review action';
  if (action.actionType === 'create_skill') return 'Skill creation proposal';
  if (action.actionType === 'refine_skill') return 'Skill refinement proposal';
  if (action.actionType === 'consolidate_skill') return 'Skill consolidation proposal';

  return 'Agent Signal review action';
};

/**
 * Creates one source-level receipt summarizing a self-iteration review run.
 *
 * Use when:
 * - Nightly or scoped self-reflection handlers finish a self-iteration review
 * - Receipts need one audit anchor before action-level receipts are linked to briefs
 *
 * Expects:
 * - `plan.reviewScope` is the authoritative review scope
 * - Topic-scoped reviews pass `topicId`; day-level reviews can omit it
 *
 * Returns:
 * - One stable summary receipt indexed by topic id or source id
 */
export const createReviewSummaryReceipt = (
  input: CreateReviewSummaryReceiptInput,
): AgentSignalReceipt => ({
  agentId: input.agentId,
  createdAt: input.createdAt ?? Date.now(),
  detail: input.plan.summary,
  id: `${input.sourceId}:review-summary`,
  kind: 'review',
  metadata: {
    actionCount: input.result.actions.length,
    evidenceRefs: input.plan.actions.flatMap((action) => action.evidenceRefs),
    ...(input.localDate ? { localDate: input.localDate } : {}),
    reviewScope: input.plan.reviewScope,
    ...(input.selfIteration ? { selfIteration: input.selfIteration } : {}),
    ...(input.scopeId ? { scopeId: input.scopeId } : {}),
    ...(input.scopeType ? { scopeType: input.scopeType } : {}),
    sourceType: input.sourceType,
    ...(input.timezone ? { timezone: input.timezone } : {}),
  },
  sourceId: input.sourceId,
  sourceType: input.sourceType,
  status: input.result.status === ReviewRunStatus.Failed ? 'failed' : 'completed',
  title:
    input.plan.reviewScope === Scope.Nightly
      ? 'Nightly self-review completed'
      : 'Self-review completed',
  topicId: getReceiptTopicId(input),
  userId: input.userId,
});

/**
 * Creates one action-level self-iteration receipt for applied or proposed actions.
 *
 * Use when:
 * - A self-review action mutated a resource or produced a user-visible proposal
 * - Brief metadata needs durable receipt ids linked to individual outcomes
 *
 * Expects:
 * - The action/result pair share the same idempotency key
 * - Skipped, deduped, and failed actions are represented by the summary receipt only
 *
 * Returns:
 * - A stable action receipt, or `undefined` when no user-visible action receipt is needed
 */
export const createSelfReviewActionReceipt = (
  input: CreateSelfReviewActionReceiptInput,
): AgentSignalReceipt | undefined => {
  if (input.action.actionType === 'noop') return;

  const status = getActionReceiptStatus(input.result.status);
  if (!status) return;

  const kind = getActionReceiptKind(input.action);
  const title = getActionReceiptTitle(input.action, input.result);

  return {
    agentId: input.agentId,
    createdAt: input.createdAt ?? Date.now(),
    detail: input.action.rationale,
    id: `${input.action.idempotencyKey}:action`,
    kind,
    metadata: {
      actionStatus: input.result.status,
      actionType: input.action.actionType,
      evidenceRefs: input.action.evidenceRefs,
      ...(input.localDate ? { localDate: input.localDate } : {}),
      reviewScope: input.reviewScope,
      ...(input.scopeId ? { scopeId: input.scopeId } : {}),
      ...(input.scopeType ? { scopeType: input.scopeType } : {}),
      sourceType: input.sourceType,
      ...(input.timezone ? { timezone: input.timezone } : {}),
    },
    sourceId: input.sourceId,
    sourceType: input.sourceType,
    status,
    target: {
      ...(input.result.resourceId ? { id: input.result.resourceId } : {}),
      ...(input.result.summary ? { summary: input.result.summary } : {}),
      title,
      type: kind === 'skill' ? 'skill' : 'memory',
    },
    title,
    topicId: getReceiptTopicId(input),
    userId: input.userId,
  };
};

/**
 * Projects one review summary receipt plus applied/proposed action receipts.
 *
 * Use when:
 * - Source handlers need receipts before Daily Brief creation
 * - Tests need a single deterministic projection boundary
 *
 * Expects:
 * - `plan.actions` and `result.actions` share action idempotency keys
 *
 * Returns:
 * - Receipts ordered as summary first, then action results in executor order
 */
const createReceipts = (input: CreateReviewSummaryReceiptInput): AgentSignalReceipt[] => {
  const actionByKey = new Map(input.plan.actions.map((action) => [action.idempotencyKey, action]));
  const actionReceipts = input.result.actions.flatMap((result) => {
    const action = actionByKey.get(result.idempotencyKey);
    if (!action) return [];

    const receipt = createSelfReviewActionReceipt({
      action,
      agentId: input.agentId,
      createdAt: input.createdAt,
      ...(input.localDate ? { localDate: input.localDate } : {}),
      result,
      reviewScope: input.plan.reviewScope,
      ...(input.scopeId ? { scopeId: input.scopeId } : {}),
      ...(input.scopeType ? { scopeType: input.scopeType } : {}),
      sourceId: input.sourceId,
      sourceType: input.sourceType,
      ...(input.topicId ? { topicId: input.topicId } : {}),
      ...(input.timezone ? { timezone: input.timezone } : {}),
      userId: input.userId,
    });

    return receipt ? [receipt] : [];
  });

  return [createReviewSummaryReceipt(input), ...actionReceipts];
};

/**
 * Projects one nightly self-review summary receipt plus applied/proposed action receipts.
 *
 * Use when:
 * - Nightly self-review handlers need receipts before Daily Brief creation
 * - Review action receipts should stay named as self-review output
 *
 * Expects:
 * - `plan.actions` and `result.actions` share action idempotency keys
 *
 * Returns:
 * - Receipts ordered as summary first, then action results in executor order
 */
export const createSelfReviewReceipts = (
  input: CreateSelfReviewReceiptsInput,
): AgentSignalReceipt[] => createReceipts(input);

/**
 * Projects one self-feedback summary receipt plus applied/proposed action receipts.
 *
 * Use when:
 * - Immediate self-feedback or self-reflection handlers finish a scoped run
 * - Receipt metadata carries self-feedback ideas or intents
 *
 * Expects:
 * - `plan.actions` and `result.actions` share action idempotency keys
 *
 * Returns:
 * - Receipts ordered as summary first, then action results in executor order
 */
export const createSelfFeedbackReceipts = (
  input: CreateSelfFeedbackReceiptsInput,
): AgentSignalReceipt[] => createReceipts(input);

/**
 * Projects terminal Agent Signal runtime results into user-visible receipts.
 *
 * Use when:
 * - Runtime orchestration has completed and action executor results are available
 * - Only durable, applied memory/skill outcomes should be shown to users
 *
 * Expects:
 * - `results` reference `actions` by `actionId`
 * - `source.payload.agentId` and `source.payload.topicId` identify the chat context
 *
 * Returns:
 * - Zero or more receipt payloads safe to persist in the recent receipt store
 */
export const projectAgentSignalReceipts = ({
  actions,
  results,
  source,
  userId,
}: ProjectAgentSignalReceiptsInput): AgentSignalReceipt[] => {
  const payload = source.payload as Record<string, unknown>;
  const agentId = getPayloadString(payload, 'agentId');
  const topicId = getPayloadString(payload, 'topicId');

  if (!agentId || !topicId) return [];

  const actionById = new Map(actions.map((action) => [action.actionId, action]));
  const anchorMessageId =
    getPayloadString(payload, 'anchorMessageId') ??
    // TODO: Remove after producers stop emitting only assistantMessageId.
    getPayloadString(payload, 'assistantMessageId');
  const triggerMessageId =
    getPayloadString(payload, 'triggerMessageId') ??
    // TODO: Remove after producers stop emitting only messageId.
    getPayloadString(payload, 'messageId');

  return results.flatMap((result) => {
    if (result.status !== 'applied') return [];

    const action = actionById.get(result.actionId);
    if (!action) return [];

    const visibleOutcome = toReceiptKind(action);
    if (!visibleOutcome) return [];

    const target = getReceiptTarget(action, result, visibleOutcome.kind);

    return [
      {
        ...visibleOutcome,
        agentId,
        ...(anchorMessageId ? { anchorMessageId } : {}),
        createdAt: source.timestamp,
        id: `${source.sourceId}:${result.actionId}:${visibleOutcome.kind}`,
        operationId: getPayloadString(payload, 'operationId'),
        sourceId: source.sourceId,
        sourceType: source.sourceType,
        topicId,
        ...(target ? { target } : {}),
        ...(triggerMessageId ? { triggerMessageId } : {}),
        userId,
      },
    ];
  });
};

/**
 * Persists user-visible Agent Signal receipts into recent Redis history.
 *
 * Use when:
 * - Agent Signal orchestration has projected terminal receipt outcomes
 * - The caller wants deduped, TTL-bound product feedback
 *
 * Expects:
 * - Receipts already passed product filtering
 *
 * Returns:
 * - Nothing; individual duplicate receipts are ignored by the store
 */
export const persistAgentSignalReceipts = async (
  receipts: AgentSignalReceipt[],
  options: PersistAgentSignalReceiptsOptions = {},
): Promise<void> => {
  const store = options.store ?? redisReceiptStore;

  const results = await Promise.allSettled(
    receipts.map((receipt) =>
      store.appendReceipt(receipt, AGENT_SIGNAL_DEFAULTS.receiptTtlSeconds),
    ),
  );

  const owners = new Set<string>();
  for (const [index, result] of results.entries()) {
    if (result.status === 'fulfilled') {
      owners.add(receipts[index].userId);
      continue;
    }

    const receipt = receipts[index];
    console.error('[AgentSignal] Failed to persist receipt:', {
      error: result.reason,
      id: receipt?.id,
      kind: receipt?.kind,
      sourceId: receipt?.sourceId,
      topicId: receipt?.topicId,
    });
  }

  // Receipts land after the turn that caused them, often minutes later: tell the owners' open
  // topics to re-read instead of having them poll for it.
  if (owners.size > 0) emitChange(REALTIME_USER_TOPICS.agentSignal, { userIds: [...owners] });
};

/**
 * Lists recent Agent Signal receipts for one user-owned topic.
 */
export const listAgentSignalReceipts = async (
  input: AgentSignalReceiptListInput,
  options: { store?: AgentSignalReceiptStore } = {},
) => {
  return (options.store ?? redisReceiptStore).listReceipts(input);
};

/**
 * Reads one persisted Agent Signal receipt by id.
 *
 * Use when:
 * - A server-side flow needs receipt metadata for a follow-up mutation
 * - A rollback path must validate the original target before restoring history
 *
 * Expects:
 * - The configured receipt store supports direct receipt lookup
 *
 * Returns:
 * - The persisted receipt payload, or `undefined` when unavailable
 */
export const getAgentSignalReceipt = async (
  receiptId: string,
  options: { store?: AgentSignalReceiptStore } = {},
) => {
  return (options.store ?? redisReceiptStore).getReceipt?.(receiptId);
};

/**
 * Rewrites one persisted Agent Signal receipt metadata envelope.
 *
 * Use when:
 * - A follow-up operation reaches a terminal state that should survive refresh
 * - The UI should stop offering stale actions like rollback/undo
 *
 * Expects:
 * - The configured receipt store supports metadata updates
 *
 * Returns:
 * - The updated receipt payload, or `undefined` when the store cannot update it
 */
export const updateAgentSignalReceiptMetadata = async (
  receiptId: string,
  metadata: AgentSignalReceiptMetadata,
  options: { store?: AgentSignalReceiptStore } = {},
) => {
  return (options.store ?? redisReceiptStore).updateReceiptMetadata?.(receiptId, metadata);
};
