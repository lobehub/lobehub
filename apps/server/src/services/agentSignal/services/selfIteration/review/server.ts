import { createHash } from 'node:crypto';

import type { AgentSignalRuntimeService } from '@lobechat/builtin-tool-agent-signal';
import { SpanStatusCode } from '@lobechat/observability-otel/api';
import { tracer } from '@lobechat/observability-otel/modules/agent-signal';
import { pickTrimmedString, toRecord } from '@lobechat/utils';
import pMap from 'p-map';

import { AgentModel } from '@/database/models/agent';
import { AgentSignalNightlyReviewModel } from '@/database/models/agentSignal/nightlyReview';
import { AgentSignalReviewContextModel } from '@/database/models/agentSignal/reviewContext';
import { BriefModel } from '@/database/models/brief';
import type { BriefItem } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { AGENT_SIGNAL_DEFAULTS } from '@/server/services/agentSignal/constants';
import {
  hasUserTurnedSelfLearningOff,
  isNightlyReviewEnabledForUser,
} from '@/server/services/agentSignal/featureGate';
import { runMemoryActionAgent } from '@/server/services/agentSignal/policies/analyzeIntent/actions/userMemory';
import { listAgentSignalReceipts } from '@/server/services/agentSignal/services/receiptService';
import { SkillCaptureService } from '@/server/services/agentSignal/services/skillCapture';
import { redisSourceEventStore } from '@/server/services/agentSignal/store/adapters/redis/sourceEventStore';
import { SkillManagementService } from '@/server/services/skillManagement';

import { projectRun } from '../projection';
import type { CreateServerSelfIterationPolicyOptions } from '../server';
import { listServerSelfReviewProposalActivity } from '../server';
import type {
  CloseSelfReviewProposalInput,
  CreateSelfReviewProposalInput,
  RefreshSelfReviewProposalInput,
  SupersedeSelfReviewProposalInput,
  WriteMemoryInput,
} from '../tools/shared';
import { createMemoryService } from '../tools/shared';
import type { EvidenceRef } from '../types';
import { buildNightlyReviewSourceId, Scope } from '../types';
import type { createServerSelfReviewBriefWriter } from './brief';
import { createBriefSelfReviewService } from './brief';
import type {
  FeedbackActivityDigest,
  NightlyReviewManagedSkillSummary,
  NightlyReviewRelevantMemorySummary,
  NightlyReviewTopicActivityRow,
  ReceiptActivityDigest,
  ToolActivityDigest,
} from './collect';
import { createSelfReviewContextService, mapNightlyDocumentActivityRows } from './collect';
import { collectCorrectionIds, toFeedbackActivityDigest } from './feedbackActivity';
import type { CreateNightlyReviewSourceHandlerDependencies } from './handler';
import type { SelfReviewProposalMetadata } from './proposal';
import {
  getSelfReviewProposalFromBriefMetadata,
  refreshSelfReviewProposal,
  supersedeSelfReviewProposal,
} from './proposal';
import {
  normalizeSelfReviewProposalInput,
  SELF_REVIEW_PROPOSAL_ACTION_TYPES,
} from './proposalInput';
import { createSelfReviewProposalSnapshotService } from './proposalSnapshot';
import {
  groupRecurringReviewIdeas,
  listNightlyReceiptLocalDates,
  resolveReviewedLocalDate,
} from './receiptActivity';
import { requestSkillCuration } from './requestSkillCuration';
import { claimNightlyReviewTopics } from './topicQuota';

interface ProposalBriefReader {
  listUnresolvedByAgentAndTrigger: (options: {
    agentId: string;
    limit?: number;
    trigger: string;
  }) => Promise<Awaited<ReturnType<BriefModel['listUnresolvedByAgentAndTrigger']>>>;
}

const toRecordOrEmpty = (value: unknown): Record<string, unknown> =>
  (toRecord(value) as Record<string, unknown> | undefined) ?? {};

const getStringArray = (value: unknown) =>
  Array.isArray(value)
    ? value.flatMap((item) => {
        const text = pickTrimmedString(item);
        return text ? [text] : [];
      })
    : [];

const getBriefMetadataWithProposal = (
  brief: BriefItem,
  proposal: SelfReviewProposalMetadata,
): BriefItem['metadata'] => {
  const metadata = toRecordOrEmpty(brief.metadata);
  const agentSignal = toRecordOrEmpty(metadata.agentSignal);
  const nightlySelfReview = toRecordOrEmpty(agentSignal.nightlySelfReview);

  return {
    ...metadata,
    agentSignal: {
      ...agentSignal,
      nightlySelfReview: {
        ...nightlySelfReview,
        selfReviewProposal: proposal,
      },
    },
  };
};

const getProposalToolCallPayload = (
  toolName: string,
  input:
    | CreateSelfReviewProposalInput
    | RefreshSelfReviewProposalInput
    | SupersedeSelfReviewProposalInput,
) => ({
  apiName: toolName,
  arguments: JSON.stringify(input),
  id: `${input.idempotencyKey}:tool-call`,
  identifier: 'agent-signal-self-iteration',
  type: 'builtin' as const,
});

const collectPlanEvidenceRefs = (plan: ReturnType<typeof projectRun>['projectionPlan']) => {
  const evidenceRefs = new Map<string, EvidenceRef>();

  for (const action of plan.actions) {
    for (const evidenceRef of action.evidenceRefs) {
      evidenceRefs.set(`${evidenceRef.type}:${evidenceRef.id}`, evidenceRef);
    }
  }

  return [...evidenceRefs.values()];
};

const getProposalActionSnapshotInput = (action: Record<string, unknown>) => {
  const operation = toRecordOrEmpty(action.operation);
  const operationInput = toRecordOrEmpty(operation.input);
  const target = toRecordOrEmpty(action.target);

  return {
    ...operationInput,
    agentId: pickTrimmedString(operationInput.agentId) ?? pickTrimmedString(target.agentId),
    name: pickTrimmedString(operationInput.name) ?? pickTrimmedString(target.skillName),
    skillDocumentId:
      pickTrimmedString(operationInput.skillDocumentId) ??
      pickTrimmedString(target.skillDocumentId),
    title: pickTrimmedString(operationInput.title) ?? pickTrimmedString(target.skillName),
  };
};

const withCompleteProposalSnapshots = async ({
  agentId,
  input,
  snapshotService,
  userId,
}: {
  agentId: string;
  input: CreateSelfReviewProposalInput;
  snapshotService: ReturnType<typeof createSelfReviewProposalSnapshotService>;
  userId: string;
}): Promise<CreateSelfReviewProposalInput> => {
  if (!input.actions || input.actions.length === 0) {
    throw new Error('Self-review proposal requires at least one action.');
  }

  const actions = await Promise.all(
    input.actions.map(async (rawAction) => {
      const action = toRecordOrEmpty(rawAction);
      const actionType = action.actionType;

      if (actionType === 'consolidate_skill') {
        const operation = toRecordOrEmpty(action.operation);
        const operationInput = toRecordOrEmpty(operation.input);
        const canonicalSkillDocumentId = pickTrimmedString(operationInput.canonicalSkillDocumentId);
        const sourceSkillIds = getStringArray(operationInput.sourceSkillIds);
        const sourceSnapshots = await Promise.all(
          sourceSkillIds.map((skillDocumentId) =>
            snapshotService.captureActionSnapshot({
              actionType: 'refine_skill',
              agentId,
              input: { skillDocumentId },
              userId,
            }),
          ),
        );

        return {
          ...action,
          ...(canonicalSkillDocumentId
            ? {
                baseSnapshot: await snapshotService.captureActionSnapshot({
                  actionType: 'refine_skill',
                  agentId,
                  input: { skillDocumentId: canonicalSkillDocumentId },
                  userId,
                }),
              }
            : {}),
          operation: {
            ...operation,
            input: {
              ...operationInput,
              sourceSnapshots,
            },
          },
        };
      }

      if (
        actionType !== 'create_skill' &&
        actionType !== 'refine_skill' &&
        actionType !== 'refine_prompt'
      ) {
        return rawAction;
      }

      return {
        ...action,
        baseSnapshot: await snapshotService.captureActionSnapshot({
          actionType,
          agentId,
          input: getProposalActionSnapshotInput(action),
          userId,
        }),
      };
    }),
  );

  return { ...input, actions };
};

const createProposalProjectionFromToolInput = ({
  input,
  localDate,
  sourceId,
  toolName,
  userId,
}: {
  input: CreateSelfReviewProposalInput;
  localDate: string;
  sourceId: string;
  toolName: 'createSelfReviewProposal';
  userId: string;
}) =>
  projectRun({
    content: input.summary,
    includeProposalLifecycleActions: true,
    localDate,
    outcomes: [
      {
        receiptId: input.idempotencyKey,
        status: 'proposed',
        summary: input.summary,
        toolName,
      },
    ],
    reviewScope: Scope.Nightly,
    sourceId,
    toolCalls: [getProposalToolCallPayload(toolName, input)],
    userId,
  });

const findSelfReviewProposalBrief = async ({
  agentId,
  briefModel,
  proposalId,
  proposalKey,
}: {
  agentId: string;
  briefModel: ProposalBriefReader;
  proposalId?: string;
  proposalKey?: string;
}) => {
  const rows = await briefModel.listUnresolvedByAgentAndTrigger({
    agentId,
    limit: 20,
    trigger: 'agent-signal:nightly-review',
  });

  return rows.find((row) => {
    if (proposalId && row.id === proposalId) return true;

    const proposal = getSelfReviewProposalFromBriefMetadata(row.metadata);

    return proposalKey ? proposal?.proposalKey === proposalKey : false;
  });
};

const updateSelfReviewProposalBrief = async ({
  agentId,
  briefModel,
  proposalId,
  proposalKey,
  updateProposal,
}: {
  agentId: string;
  briefModel: BriefModel;
  proposalId?: string;
  proposalKey?: string;
  updateProposal: (proposal: SelfReviewProposalMetadata) => SelfReviewProposalMetadata;
}) => {
  const brief = await findSelfReviewProposalBrief({
    agentId,
    briefModel,
    proposalId,
    proposalKey,
  });

  if (!brief) throw new Error('Self-review proposal not found');

  const existingProposal = getSelfReviewProposalFromBriefMetadata(brief.metadata);
  if (!existingProposal) throw new Error('Self-review proposal metadata not found');

  const updatedProposal = updateProposal(existingProposal);
  const updatedBrief = await briefModel.updateMetadata(
    brief.id,
    getBriefMetadataWithProposal(brief, updatedProposal),
  );

  return {
    resourceId: updatedBrief?.id ?? brief.id,
    summary: `Updated self-review proposal ${updatedProposal.proposalKey}.`,
  };
};

export interface ReviewRuntimePrimitiveDeps {
  agentId: string;
  briefModel: BriefModel;
  db: LobeChatDatabase;
  localDate: string;
  proposalBriefWriter: ReturnType<typeof createServerSelfReviewBriefWriter>;
  reviewWindowEnd: string;
  reviewWindowStart: string;
  skillDocumentService: SkillManagementService;
  sourceId: string;
  userId: string;
  workspaceId?: string;
}

/**
 * Builds the nightly-review tool primitives for the execAgent path — pure live
 * DB reads + durable writes, keyed to match the advertised api names.
 *
 * Unlike {@link createServerToolSet}, these carry no `reserveOperation` /
 * receipt / `completeOperation` side channel: idempotency and receipt
 * projection live on the execAgent completion path, so a tool call only reads
 * or mutates. The evidence corpus is embedded in the agent's prompt, so there
 * is deliberately no `getEvidenceDigest` primitive — the agent reads evidence
 * from its own context, and these tools only touch live state.
 */
export const createReviewRuntimePrimitives = (
  deps: ReviewRuntimePrimitiveDeps,
): AgentSignalRuntimeService => {
  const {
    agentId,
    briefModel,
    db,
    localDate,
    proposalBriefWriter,
    reviewWindowEnd,
    reviewWindowStart,
    skillDocumentService,
    sourceId,
    userId,
    workspaceId,
  } = deps;
  const isSkillNameAvailable = async ({
    agentId: targetAgentId,
    name,
  }: {
    agentId?: string;
    name: string;
  }) => {
    const skills = await skillDocumentService.listSkills({ agentId: targetAgentId ?? agentId });

    return !skills.some((skill) => skill.name === name);
  };
  const readSkillTargetSnapshot = (skillDocumentId: string) =>
    skillDocumentService.readSkillTargetSnapshot({ agentDocumentId: skillDocumentId, agentId });
  const agentModel = new AgentModel(db, userId, workspaceId);
  const readAgentPromptSnapshot = async (targetAgentId: string) => {
    if (targetAgentId !== agentId) return;
    const agent = await agentModel.getAgentConfigById(targetAgentId);
    if (!agent) return;
    return {
      promptHash: createHash('sha256')
        .update(agent.systemRole ?? '')
        .digest('hex'),
    };
  };

  const proposalSnapshot = createSelfReviewProposalSnapshotService({
    isSkillNameAvailable,
    readAgentPromptSnapshot,
    readSkillTargetSnapshot,
  });

  return {
    closeSelfReviewProposal: async (rawInput) => {
      const input = rawInput as unknown as CloseSelfReviewProposalInput;

      return updateSelfReviewProposalBrief({
        agentId,
        briefModel,
        proposalId: input.proposalId,
        proposalKey: input.proposalKey,
        updateProposal: (proposal) => ({
          ...proposal,
          status: 'dismissed',
          updatedAt: new Date().toISOString(),
        }),
      });
    },
    createSelfReviewProposal: async (rawInput) => {
      const input = normalizeSelfReviewProposalInput(
        rawInput as unknown as CreateSelfReviewProposalInput,
      );
      const projectionInput = await withCompleteProposalSnapshots({
        agentId,
        input,
        snapshotService: proposalSnapshot,
        userId,
      });
      const projection = createProposalProjectionFromToolInput({
        input: projectionInput,
        localDate,
        sourceId,
        toolName: 'createSelfReviewProposal',
        userId,
      });
      const brief = createBriefSelfReviewService().projectNightlyReviewBrief({
        agentId,
        evidenceRefs: collectPlanEvidenceRefs(projection.projectionPlan),
        ideas: projection.ideas,
        localDate,
        plan: projection.projectionPlan,
        result: projection.execution,
        reviewWindowEnd,
        reviewWindowStart,
        timezone: 'UTC',
        userId,
      });

      if (!brief) {
        throw new Error(
          `Self-review proposal has no applicable action. Each action needs actionType set to one of: ${SELF_REVIEW_PROPOSAL_ACTION_TYPES.join(', ')}.`,
        );
      }

      const result = await proposalBriefWriter.writeDailyBrief(brief);

      return {
        proposalId: result?.id,
        resourceId: result?.id,
        summary: input.summary ?? 'Created self-review proposal.',
      };
    },
    getManagedSkill: async (rawInput) => {
      const { agentId: targetAgentId, skillDocumentId } = rawInput as {
        agentId?: string;
        skillDocumentId: string;
      };

      return skillDocumentService.getSkill({
        agentDocumentId: skillDocumentId,
        agentId: targetAgentId ?? agentId,
        includeContent: true,
      });
    },
    listManagedSkills: async (rawInput) => {
      const { agentId: targetAgentId } = rawInput as { agentId?: string };

      return skillDocumentService.listSkills({ agentId: targetAgentId ?? agentId });
    },
    listSelfReviewProposals: async (rawInput) => {
      const { agentId: targetAgentId } = rawInput as { agentId?: string };
      const digest = await listServerSelfReviewProposalActivity({
        agentId: targetAgentId ?? agentId,
        briefModel,
        userId,
      });

      return [digest];
    },
    readSelfReviewProposal: async (rawInput) => {
      const { proposalId, proposalKey } = rawInput as {
        proposalId?: string;
        proposalKey?: string;
      };
      const digest = await listServerSelfReviewProposalActivity({ agentId, briefModel, userId });

      return digest.active.find(
        (proposal) =>
          (proposalId && proposal.proposalId === proposalId) ||
          (proposalKey && proposal.proposalKey === proposalKey),
      );
    },
    refreshSelfReviewProposal: async (rawInput) => {
      const input = rawInput as unknown as RefreshSelfReviewProposalInput;

      return updateSelfReviewProposalBrief({
        agentId,
        briefModel,
        proposalId: input.proposalId,
        proposalKey: input.proposalKey,
        updateProposal: (proposal) =>
          refreshSelfReviewProposal({
            existing: proposal,
            incoming: proposal,
            now: new Date().toISOString(),
          }),
      });
    },
    requestSkillCuration: (rawInput) =>
      requestSkillCuration(
        { agentId, db, sourceId, userId, workspaceId },
        rawInput as unknown as Record<string, unknown>,
      ),
    supersedeSelfReviewProposal: async (rawInput) => {
      const input = rawInput as unknown as SupersedeSelfReviewProposalInput;

      return updateSelfReviewProposalBrief({
        agentId,
        briefModel,
        proposalId: input.proposalId,
        proposalKey: input.proposalKey,
        updateProposal: (proposal) =>
          supersedeSelfReviewProposal({
            existing: proposal,
            now: new Date().toISOString(),
            supersededBy: input.supersededBy,
          }),
      });
    },
    writeMemory: async (rawInput) => {
      const input = rawInput as unknown as WriteMemoryInput;
      const memoryService = createMemoryService({
        writeMemory: async ({ content, evidenceRefs, idempotencyKey }) => {
          const result = await runMemoryActionAgent(
            {
              agentId,
              message: content,
              reason: `Agent Signal self-review memory candidate from ${evidenceRefs.length} evidence refs.`,
            },
            { db, userId, workspaceId },
          );

          if (result.status !== 'applied') {
            throw new Error(
              result.detail ?? 'Memory action agent did not apply a durable memory write.',
            );
          }

          return {
            memoryId: idempotencyKey,
            summary: result.detail ?? content,
          };
        },
      });
      const result = await memoryService.writeMemory({
        evidenceRefs: input.evidenceRefs,
        idempotencyKey: input.idempotencyKey,
        input: {
          content: input.content,
          userId: input.userId,
        },
      });

      return {
        resourceId: result.memoryId,
        summary: result.summary,
      };
    },
  };
};

/**
 * Creates server runtime handlers for periodic self-review sources.
 *
 * Call stack:
 *
 * runAgentSignalWorkflow
 *   -> {@link createServerSelfReviewPolicyOptions}
 *     -> review source handler dependencies
 *       -> tool-first self-review executor
 *
 * Use when:
 * - The Agent Signal workflow consumes `agent.nightly_review.requested`
 * - Runtime policy composition needs collection, review, receipts, and Daily Brief writing
 *
 * Expects:
 * - The scheduler has already emitted a stable nightly source id
 * - The handler will re-check feature gates and idempotency before reviewer work
 *
 * Returns:
 * - Nightly review handler options ready for `createDefaultAgentSignalPolicies`
 */
export const createServerSelfReviewPolicyOptions = ({
  agentId,
  db,
  selfIterationEnabled = false,
  userId,
  workspaceId,
}: CreateServerSelfIterationPolicyOptions): CreateNightlyReviewSourceHandlerDependencies => {
  const nightlyReviewModel = new AgentSignalNightlyReviewModel(db);
  const reviewContextModel = new AgentSignalReviewContextModel(db, userId, workspaceId);
  const briefModel = new BriefModel(db, userId, workspaceId);
  const skillDocumentService = new SkillManagementService(db, userId, workspaceId);
  const listFeedbackRows = (input: {
    agentId: string;
    reviewWindowEnd: string;
    reviewWindowStart: string;
  }) =>
    reviewContextModel.listFeedbackActivity({
      agentId: input.agentId,
      windowEnd: new Date(input.reviewWindowEnd),
      windowStart: new Date(input.reviewWindowStart),
    });
  const collector = createSelfReviewContextService({
    // One Redis set per user and local review date bounds the topics every agent's review
    // (and the nightly expertise pass) may process that night.
    claimTopics: claimNightlyReviewTopics,
    listDocumentActivity: async ({ agentId: targetAgentId, reviewWindowEnd, reviewWindowStart }) =>
      tracer.startActiveSpan(
        'agent_signal.nightly_review.collector.list_document_activity',
        {
          attributes: {
            'agent.signal.agent_id': targetAgentId,
            'agent.signal.user_id': userId,
          },
        },
        async (span) => {
          try {
            const rows = await reviewContextModel.listDocumentActivity({
              agentId: targetAgentId,
              windowEnd: new Date(reviewWindowEnd),
              windowStart: new Date(reviewWindowStart),
            });
            const digest = mapNightlyDocumentActivityRows(rows);

            span.setAttribute('agent.signal.nightly.document_activity_row_count', rows.length);
            span.setAttribute(
              'agent.signal.nightly.document_skill_event_count',
              digest.skillBucket.length,
            );
            span.setStatus({ code: SpanStatusCode.OK });

            return digest;
          } catch (error) {
            span.setStatus({
              code: SpanStatusCode.ERROR,
              message:
                error instanceof Error
                  ? error.message
                  : 'AgentSignal nightly document activity read failed',
            });
            span.recordException(error as Error);

            throw error;
          } finally {
            span.end();
          }
        },
      ),
    listFeedbackActivity: async (input) =>
      tracer.startActiveSpan(
        'agent_signal.nightly_review.collector.list_feedback_activity',
        {
          attributes: {
            'agent.signal.agent_id': input.agentId,
            'agent.signal.user_id': userId,
          },
        },
        async (span): Promise<FeedbackActivityDigest> => {
          try {
            const digest = toFeedbackActivityDigest(await listFeedbackRows(input));

            span.setAttribute(
              'agent.signal.nightly.feedback_satisfied_count',
              digest.satisfied.length,
            );
            span.setAttribute(
              'agent.signal.nightly.feedback_not_satisfied_count',
              digest.notSatisfied.length,
            );
            span.setStatus({ code: SpanStatusCode.OK });

            return digest;
          } finally {
            span.end();
          }
        },
      ),
    listManagedSkills: async ({ agentId: targetAgentId, limit = 20 }) => {
      const skills = await skillDocumentService.listSkills({ agentId: targetAgentId });

      return skills.slice(0, limit).map<NightlyReviewManagedSkillSummary>((skill) => ({
        description: skill.description,
        documentId: skill.bundle.agentDocumentId,
        name: skill.name,
        readonly: false,
      }));
    },
    listProposalActivity: ({ agentId: targetAgentId }) =>
      listServerSelfReviewProposalActivity({
        agentId: targetAgentId,
        briefModel,
        userId,
      }),
    listRelevantMemories: async ({ limit = 20 }) => {
      const rows = await reviewContextModel.listRelevantMemories({ limit });

      return rows.map<NightlyReviewRelevantMemorySummary>((row) => ({
        content: row.content,
        id: row.id,
        updatedAt: row.updatedAt.toISOString(),
      }));
    },
    listReceiptActivity: async ({
      agentId: targetAgentId,
      localDate: reviewedLocalDate,
      reviewWindowEnd,
    }) =>
      tracer.startActiveSpan(
        'agent_signal.nightly_review.collector.list_receipt_activity',
        {
          attributes: {
            'agent.signal.agent_id': targetAgentId,
            'agent.signal.user_id': userId,
          },
        },
        async (span): Promise<ReceiptActivityDigest> => {
          try {
            const localDates = listNightlyReceiptLocalDates({
              localDate: resolveReviewedLocalDate({
                localDate: reviewedLocalDate,
                reviewWindowEnd,
              }),
            });
            const pages = await pMap(
              localDates,
              async (localDate) => ({
                localDate,
                receipts: (
                  await listAgentSignalReceipts({
                    agentId: targetAgentId,
                    limit: 50,
                    topicId: buildNightlyReviewSourceId({
                      agentId: targetAgentId,
                      localDate,
                      userId,
                    }),
                    userId,
                  })
                ).receipts,
              }),
              { concurrency: 4 },
            );
            const receipts = pages.flatMap((page) => page.receipts);
            const digest: ReceiptActivityDigest = {
              appliedCount: receipts.filter(
                (item) => item.status === 'applied' || item.status === 'updated',
              ).length,
              duplicateGroups: groupRecurringReviewIdeas(pages),
              failedCount: receipts.filter((item) => item.status === 'failed').length,
              pendingProposalCount: receipts.filter((item) => item.status === 'proposed').length,
              recentReceipts: receipts.slice(0, 50).map((item) => ({
                id: item.id,
                kind: item.kind,
                metadata: item.metadata as Record<string, unknown> | undefined,
                status: item.status,
                summary: item.detail,
                targetId: item.target?.id,
              })),
              reviewCount: receipts.filter((item) => item.kind === 'review').length,
            };

            span.setAttribute(
              'agent.signal.nightly.receipt_pending_proposal_count',
              digest.pendingProposalCount,
            );
            span.setAttribute('agent.signal.nightly.receipt_recent_count', receipts.length);
            span.setStatus({ code: SpanStatusCode.OK });

            return digest;
          } finally {
            span.end();
          }
        },
      ),
    listToolActivity: async ({ agentId: targetAgentId, reviewWindowEnd, reviewWindowStart }) =>
      tracer.startActiveSpan(
        'agent_signal.nightly_review.collector.list_tool_activity',
        {
          attributes: {
            'agent.signal.agent_id': targetAgentId,
            'agent.signal.user_id': userId,
          },
        },
        async (span) => {
          try {
            const rows = await reviewContextModel.listToolActivity({
              agentId: targetAgentId,
              windowEnd: new Date(reviewWindowEnd),
              windowStart: new Date(reviewWindowStart),
            });
            const digest = rows.map<ToolActivityDigest>((row) => ({
              apiName: row.apiName,
              failedCount: row.failedCount,
              firstUsedAt: row.firstUsedAt?.toISOString(),
              identifier: row.identifier,
              lastUsedAt: row.lastUsedAt?.toISOString(),
              messageIds: row.messageIds.slice(0, 10),
              sampleArgs: row.sampleArgs.slice(0, 3),
              sampleErrors: row.sampleErrors.slice(0, 3),
              topicIds: row.topicIds.slice(0, 10),
              totalCount: row.totalCount,
            }));

            span.setAttribute('agent.signal.nightly.tool_activity_count', digest.length);
            span.setStatus({ code: SpanStatusCode.OK });

            return digest;
          } catch (error) {
            span.setStatus({
              code: SpanStatusCode.ERROR,
              message:
                error instanceof Error
                  ? error.message
                  : 'AgentSignal nightly tool activity read failed',
            });
            span.recordException(error as Error);

            throw error;
          } finally {
            span.end();
          }
        },
      ),
    listTopicActivity: async ({
      agentId: targetAgentId,
      limit = 90,
      reviewWindowEnd,
      reviewWindowStart,
    }) => {
      const [rows, feedbackRows] = await Promise.all([
        reviewContextModel.listTopicActivity({
          agentId: targetAgentId,
          limit,
          windowEnd: new Date(reviewWindowEnd),
          windowStart: new Date(reviewWindowStart),
        }),
        listFeedbackRows({ agentId: targetAgentId, reviewWindowEnd, reviewWindowStart }),
      ]);
      const corrections = collectCorrectionIds(feedbackRows);

      return rows.map<NightlyReviewTopicActivityRow>((row) => ({
        correctionCount: corrections.get(row.topicId ?? '')?.length ?? 0,
        correctionIds: corrections.get(row.topicId ?? '') ?? [],
        evidenceRefs: [
          ...(row.topicId ? [{ id: row.topicId, type: 'topic' as const }] : []),
          ...(corrections.get(row.topicId ?? '') ?? [])
            .slice(0, 3)
            .map((id) => ({ id, type: 'message' as const })),
        ],
        failedMessages: row.failedMessages,
        failedToolCount: row.failedToolCount,
        failedToolCalls: row.failedToolCalls,
        failureCount: row.failureCount,
        lastActivityAt: row.lastActivityAt.toISOString(),
        messageCount: row.messageCount,
        summary: row.summary,
        title: row.title ?? undefined,
        topicId: row.topicId ?? undefined,
      }));
    },
  });

  return {
    acquireReviewGuard: (input) =>
      redisSourceEventStore.tryDedupe(
        `nightly-review-guard:${input.guardKey}`,
        AGENT_SIGNAL_DEFAULTS.receiptTtlSeconds,
      ),
    canRunReview: async (input) => {
      if (!selfIterationEnabled) return false;
      if (input.userId !== userId) return false;
      if (agentId && input.agentId !== agentId) return false;
      if (!(await isNightlyReviewEnabledForUser(db, userId))) return false;
      if (!(await reviewContextModel.canAgentRunSelfIteration(input.agentId))) return false;

      const targets = await nightlyReviewModel.listActiveAgentTargets(userId, {
        agentId: input.agentId,
        limit: 1,
        windowEnd: new Date(input.reviewWindowEnd),
        windowStart: new Date(input.reviewWindowStart),
      });

      return targets.length > 0;
    },
    collectContext: (input) => collector.collect(input),
    curateRepeatedJob: (input) =>
      new SkillCaptureService(db, userId, workspaceId).captureNightly(input.agentId, {
        since: new Date(input.reviewWindowStart),
      }),
    db,
    hasTurnedSelfLearningOff: (targetUserId) => hasUserTurnedSelfLearningOff(db, targetUserId),
    workspaceId,
  };
};
