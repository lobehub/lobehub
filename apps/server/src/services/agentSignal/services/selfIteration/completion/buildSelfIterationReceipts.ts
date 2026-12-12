import { LayersEnum } from '@lobechat/types';

import type { AgentSignalOperationMarker } from '@/server/services/agentSignal/operationMarker';

import type { AgentSignalReceipt } from '../../receiptService';
import type { ToolResultWithKind } from '../finalStateExtractor';
import type { Idea } from '../types';

/**
 * Maps a durable mutation tool's api name to the user-facing receipt domain.
 * Proposal lifecycle tools surface as `review`; skill / memory writes surface as
 * their resource domain. Any unmapped mutation is treated as a `review` outcome.
 */
const RECEIPT_KIND_BY_API: Record<string, AgentSignalReceipt['kind']> = {
  closeSelfReviewProposal: 'review',
  createSelfReviewProposal: 'review',
  createSkillIfAbsent: 'skill',
  refreshSelfReviewProposal: 'review',
  replaceSkillContentCAS: 'skill',
  supersedeSelfReviewProposal: 'review',
  writeMemory: 'memory',
};

/**
 * Default terminal status per api name, mirroring the legacy `createToolSet`
 * `successStatus` so receipts read the same on the execAgent path. A tool result
 * carrying an explicit `skipped_*` status overrides this to `skipped`.
 */
const SUCCESS_STATUS_BY_API: Record<string, AgentSignalReceipt['status']> = {
  closeSelfReviewProposal: 'applied',
  createSelfReviewProposal: 'proposed',
  createSkillIfAbsent: 'applied',
  refreshSelfReviewProposal: 'proposed',
  replaceSkillContentCAS: 'applied',
  supersedeSelfReviewProposal: 'applied',
  writeMemory: 'applied',
};

/**
 * English fallback copy for the receipt's top-level `title` (API / CLI consumers). The web
 * client never renders it for known kinds: it localizes by `kind` and shows the resource's own
 * `target.title` when one was captured, so none of these strings leak into `target`.
 */
const DEFAULT_TITLE_BY_API: Record<string, string> = {
  closeSelfReviewProposal: 'Self-review proposal closed',
  createSelfReviewProposal: 'Self-review proposal created',
  createSkillIfAbsent: 'Skill created',
  refreshSelfReviewProposal: 'Self-review proposal refreshed',
  replaceSkillContentCAS: 'Skill updated',
  supersedeSelfReviewProposal: 'Self-review proposal superseded',
  writeMemory: 'Memory saved',
};

const ROLLBACK_CAPABLE_APIS = new Set(['replaceSkillContentCAS']);

const MEMORY_OPERATIONS = new Set(['create', 'remove', 'update']);

const isMemoryOperation = (value: unknown): value is 'create' | 'remove' | 'update' =>
  typeof value === 'string' && MEMORY_OPERATIONS.has(value);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const str = (value: unknown): string | undefined =>
  typeof value === 'string' && value.length > 0 ? value : undefined;

/** Reads the valid `recordSelfReviewIdea` ideas echoed into a run's artifact outputs. */
export const getIdeas = (artifacts: ToolResultWithKind[]): Idea[] =>
  artifacts.flatMap((artifact) => {
    if (artifact.apiName !== 'recordSelfReviewIdea' || !isRecord(artifact.data)) return [];
    const value = isRecord(artifact.data.idea) ? artifact.data.idea : artifact.data;
    return typeof value.idempotencyKey === 'string' && typeof value.rationale === 'string'
      ? [value as unknown as Idea]
      : [];
  });

/** A `skipped_unsupported` / `skipped_stale` tool status collapses to `skipped`. */
export const isSkippedStatus = (status: unknown): boolean =>
  typeof status === 'string' && status.startsWith('skipped');

const isMemoryLayer = (value: unknown): value is LayersEnum =>
  Object.values(LayersEnum).includes(value as LayersEnum);

export interface BuildSelfIterationReceiptsInput {
  agentId: string;
  /** Non-actionable idea / intent recorder outputs (kind: artifact). */
  artifacts: ToolResultWithKind[];
  /** Receipt creation timestamp (ms). */
  createdAt: number;
  /** The run's agent-signal marker, read from the operation. */
  marker: AgentSignalOperationMarker;
  /** Durable write tool outputs (kind: mutation). */
  mutations: ToolResultWithKind[];
  operationId: string;
  sourceId: string;
  sourceType: string;
  topicId: string;
  userId: string;
}

const SUMMARY_TITLE_BY_KIND: Record<AgentSignalOperationMarker['kind'], string> = {
  'memory': 'Memory write completed',
  'nightly-review': 'Nightly self-review completed',
  'self-feedback-intent': 'Self-feedback intent completed',
  'self-reflection': 'Self-reflection completed',
  'skill': 'Skill write completed',
};

/**
 * Projects the durable outcomes of a completed self-iteration run into
 * user-visible Agent Signal receipts, driven entirely by the run's finalState
 * (no side-channel accumulator). Produces one summary receipt per run plus one
 * action receipt per durable mutation. Receipt ids are deterministic
 * (`sourceId` + tool call id), so re-projecting the same run is idempotent — the
 * receipt store dedupes by id.
 *
 * Mirrors the legacy `createReceipts` mapping (kind / status / target) so
 * receipts read identically whether produced by the old runtime accumulator or
 * the execAgent completion path.
 */
export const buildSelfIterationReceipts = (
  input: BuildSelfIterationReceiptsInput,
): AgentSignalReceipt[] => {
  const {
    agentId,
    artifacts,
    createdAt,
    marker,
    mutations,
    operationId,
    sourceId,
    sourceType,
    topicId,
    userId,
  } = input;

  const base = {
    // A self-iteration run executes under a builtin slug, so the operation's
    // agentId is the builtin agent; attribute the receipt to the reviewed user
    // agent carried on the marker. Memory runs (run as the user's own agent)
    // leave marker.agentId unset and fall back to the run agentId.
    agentId: marker.agentId ?? agentId,
    ...(marker.anchorMessageId ? { anchorMessageId: marker.anchorMessageId } : {}),
    createdAt,
    operationId,
    sourceId,
    sourceType,
    topicId,
    ...(marker.triggerMessageId ? { triggerMessageId: marker.triggerMessageId } : {}),
    userId,
  } satisfies Partial<AgentSignalReceipt>;

  // A single same-turn memory / skill write surfaces as just its action receipt
  // — no aggregate "review summary" (that is for nightly-review / reflection runs
  // that capture ideas across multiple actions).
  const includeSummary = marker.kind !== 'memory' && marker.kind !== 'skill';

  const summary: AgentSignalReceipt = {
    ...base,
    // An ideas-only run (no durable writes) must not read as "0 actions": surface
    // what it did capture instead.
    detail:
      mutations.length === 0 && artifacts.length > 0
        ? `Captured ${artifacts.length} idea(s).`
        : `Captured ${artifacts.length} idea(s) and applied ${mutations.length} write(s).`,
    id: `${sourceId}:self-iteration-summary`,
    kind: 'review',
    metadata: {
      actionCount: mutations.length,
      ...(artifacts.length > 0
        ? {
            selfIteration: {
              ideas: getIdeas(artifacts),
              mode: 'review' as const,
              sourceId,
            },
          }
        : {}),
      ...(marker.localDate ? { localDate: marker.localDate } : {}),
      sourceType,
    },
    status: 'completed',
    title: SUMMARY_TITLE_BY_KIND[marker.kind],
  };

  const actionReceipts = mutations.flatMap((mutation, index): AgentSignalReceipt[] => {
    const apiName = mutation.apiName;
    if (!apiName) return [];

    const data = isRecord(mutation.data) ? mutation.data : {};
    const kind = RECEIPT_KIND_BY_API[apiName] ?? 'review';
    const status = isSkippedStatus(data.status)
      ? 'skipped'
      : (SUCCESS_STATUS_BY_API[apiName] ?? 'applied');

    const target = isRecord(data.target) ? data.target : undefined;
    const targetId = str(target?.id) ?? str(data.resourceId);
    const agentDocumentId = kind === 'skill' ? str(target?.agentDocumentId) : undefined;
    const documentId = kind === 'skill' ? str(target?.documentId) : undefined;
    const memoryId = kind === 'memory' ? str(target?.memoryId) : undefined;
    const memoryLayer =
      kind === 'memory' && isMemoryLayer(target?.memoryLayer) ? target.memoryLayer : undefined;
    const memoryOperation =
      kind === 'memory' && isMemoryOperation(target?.operation) ? target.operation : undefined;
    const rollbackAgentDocumentId = str(data.agentDocumentId);
    const rollbackDocumentId = str(data.documentId);
    const rollbackExpectedCurrentDocumentUpdatedAt = str(data.expectedCurrentDocumentUpdatedAt);
    const rollbackHistoryId = str(data.historyId);
    const rollbackSkillId = kind === 'skill' ? str(data.skillId) : undefined;
    const rollbackSkillVersion =
      typeof data.skillVersion === 'number' && Number.isInteger(data.skillVersion)
        ? data.skillVersion
        : undefined;
    const summaryText = str(data.summary);
    const targetTitle = str(target?.title);
    const title =
      targetTitle ?? summaryText ?? DEFAULT_TITLE_BY_API[apiName] ?? 'Agent Signal action';
    const documentRollbackAvailable = Boolean(
      rollbackDocumentId && rollbackExpectedCurrentDocumentUpdatedAt && rollbackHistoryId,
    );
    // A registry refine is undone by republishing the version before it (needs one).
    const registryRollbackAvailable = Boolean(
      rollbackSkillId && rollbackSkillVersion && rollbackSkillVersion > 1,
    );
    const skillRollbackAvailable =
      (documentRollbackAvailable || registryRollbackAvailable) &&
      status === 'applied' &&
      ROLLBACK_CAPABLE_APIS.has(apiName);
    // Undo deletes the memory the run created. Updates / removals have no prior snapshot to
    // restore, so they stay non-undoable.
    const memoryRollbackAvailable =
      kind === 'memory' &&
      status === 'applied' &&
      memoryOperation === 'create' &&
      Boolean(targetId) &&
      Boolean(memoryLayer);
    const rollbackAvailable = skillRollbackAvailable || memoryRollbackAvailable;

    return [
      {
        ...base,
        detail: summaryText ?? title,
        // Deterministic + idempotent: same run re-projects to the same id.
        id: `${sourceId}:${mutation.toolCallId ?? `${apiName}:${index}`}:${kind}`,
        kind,
        metadata: {
          ...(rollbackAgentDocumentId ? { agentDocumentId: rollbackAgentDocumentId } : {}),
          ...(rollbackDocumentId ? { documentId: rollbackDocumentId } : {}),
          ...(rollbackExpectedCurrentDocumentUpdatedAt
            ? { expectedCurrentDocumentUpdatedAt: rollbackExpectedCurrentDocumentUpdatedAt }
            : {}),
          ...(rollbackHistoryId ? { historyId: rollbackHistoryId } : {}),
          ...(rollbackSkillId && rollbackSkillVersion
            ? { skillId: rollbackSkillId, skillVersion: rollbackSkillVersion }
            : {}),
          ...(marker.localDate ? { localDate: marker.localDate } : {}),
          ...(rollbackAvailable ? { rollbackStatus: 'available' as const } : {}),
          sourceType,
        },
        status,
        // Proposal (`review`) outcomes have no openable resource target.
        ...(kind === 'review'
          ? {}
          : {
              target: {
                ...(agentDocumentId ? { agentDocumentId } : {}),
                ...(documentId ? { documentId } : {}),
                ...(targetId ? { id: targetId } : {}),
                ...(memoryId ? { memoryId } : {}),
                ...(memoryLayer ? { memoryLayer } : {}),
                ...(memoryOperation ? { operation: memoryOperation } : {}),
                ...(summaryText ? { summary: summaryText } : {}),
                // Only the resource's own title: a missing one is localized by the client.
                ...(targetTitle ? { title: targetTitle } : {}),
                type: kind,
              },
            }),
        title,
      },
    ];
  });

  return includeSummary ? [summary, ...actionReceipts] : actionReceipts;
};
