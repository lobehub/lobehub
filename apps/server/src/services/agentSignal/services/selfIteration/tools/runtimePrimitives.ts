import type { AgentSignalRuntimeService } from '@lobechat/builtin-tool-agent-signal';

import type { LobeChatDatabase } from '@/database/type';
import { runMemoryActionAgent } from '@/server/services/agentSignal/policies/analyzeIntent/actions/userMemory';
import type { SkillManagementService } from '@/server/services/skillManagement';
import { getSkillWriteForbiddenReason } from '@/server/services/skillManagement/SkillManagementService';

import { createSelfReviewProposalPreflightService } from '../review/proposalPreflight';
import { createSelfReviewProposalSnapshotService } from '../review/proposalSnapshot';
import { Risk } from '../types';
import type {
  CreateSkillIfAbsentInput,
  ReplaceSkillContentCASInput,
  WriteMemoryInput,
} from './shared';
import { createMemoryService, createSkillManagementService } from './shared';

export interface ResourceRuntimePrimitiveDeps {
  agentId: string;
  db: LobeChatDatabase;
  /** Builds the memory-candidate reason; lets each mode tag its origin. */
  memoryReason: (evidenceCount: number) => string;
  /** Agent runtime operation id, when the tool context exposes it. */
  operationId?: string;
  skillDocumentService: SkillManagementService;
  /** Agent Signal source id that started the self-iteration run. */
  sourceId?: string;
  /** Topic id associated with the tool execution, when available. */
  topicId?: string;
  userId: string;
  /** Workspace id, so memory-write operations target the correct workspace. */
  workspaceId?: string;
}

/**
 * Builds the resource tool primitives shared by the reflection and
 * self-feedback-intent execAgent runtimes — safe live-DB skill reads / writes
 * plus user-memory writes, keyed to match the advertised resource api names.
 *
 * Pure like the review primitives: no `reserveOperation` / receipt /
 * `completeOperation` side channel (idempotency + receipt projection live on
 * the completion path), and no `getEvidenceDigest` — evidence is embedded in
 * the agent's prompt, so these tools only touch live state.
 */
export const createResourceRuntimePrimitives = ({
  agentId,
  db,
  memoryReason,
  operationId,
  skillDocumentService,
  userId,
  workspaceId,
}: ResourceRuntimePrimitiveDeps): AgentSignalRuntimeService => {
  const origin = {
    agentId,
    kind: 'system' as const,
    ...(operationId ? { operationId } : {}),
  };
  /**
   * A run's user without edit access to the agent may not write its registry
   * skills: skip the write instead of failing the run.
   */
  const skipForbiddenSkillWrite = (error: unknown, resourceId?: string) => {
    const reason = getSkillWriteForbiddenReason(error);
    if (!reason) throw error;

    console.warn('[AgentSignal] Skipped skill write for agent %s: %s', agentId, reason);

    return {
      ...(resourceId ? { resourceId } : {}),
      status: 'skipped_unsupported',
      summary: `Skipped skill write: ${reason}`,
    };
  };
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

  const proposalPreflight = createSelfReviewProposalPreflightService({
    isSkillNameAvailable,
    readSkillTargetSnapshot,
  });
  const proposalSnapshot = createSelfReviewProposalSnapshotService({
    isSkillNameAvailable,
    readSkillTargetSnapshot,
  });

  const skillService = createSkillManagementService({
    createSkill: async ({ input }) => {
      const result = await skillDocumentService.createSkill({
        agentId,
        bodyMarkdown: input.bodyMarkdown ?? '',
        description: input.description ?? 'Agent Signal managed skill.',
        name: input.name ?? input.title ?? 'agent-signal-skill',
        note: 'Created by Agent Signal self-iteration.',
        origin,
        summary: input.summary,
        title: input.title ?? input.name ?? 'Agent Signal skill',
      });

      return {
        skillDocumentId: result.bundle.agentDocumentId,
        summary: `Created managed skill ${result.name}.`,
        target: {
          agentDocumentId: result.bundle.agentDocumentId,
          documentId: result.bundle.documentId,
          id: result.bundle.agentDocumentId,
          title: result.title,
          type: 'skill',
        },
      };
    },
    refineSkill: async ({ input }) => {
      const result = await skillDocumentService.replaceSkillIndex({
        agentDocumentId: input.skillDocumentId,
        agentId,
        bodyMarkdown: input.bodyMarkdown ?? '',
        origin,
        summary: input.summary,
        updateReason: 'Refined by Agent Signal self-iteration.',
      });

      if (!result) throw new Error('Skill target not found');

      return {
        agentDocumentId: result.bundle.agentDocumentId,
        documentId: result.index.documentId,
        expectedCurrentDocumentUpdatedAt: result.expectedCurrentDocumentUpdatedAt,
        historyId: result.preMutationHistoryId,
        skillDocumentId: result.bundle.agentDocumentId,
        ...(result.store === 'registry' && result.version
          ? { skillId: result.bundle.agentDocumentId, skillVersion: result.version }
          : {}),
        summary: `Refined managed skill ${result.name}.`,
        target: {
          agentDocumentId: result.bundle.agentDocumentId,
          documentId: result.bundle.documentId,
          id: result.bundle.agentDocumentId,
          title: result.title,
          type: 'skill',
        },
      };
    },
  });

  return {
    createSkillIfAbsent: async (rawInput) => {
      const input = rawInput as unknown as CreateSkillIfAbsentInput;
      let result: Awaited<ReturnType<typeof skillService.createSkill>>;
      try {
        result = await skillService.createSkill({
          evidenceRefs: [],
          idempotencyKey: input.idempotencyKey,
          input,
        });
      } catch (error) {
        return skipForbiddenSkillWrite(error);
      }

      return {
        resourceId: result.skillDocumentId,
        summary: result.summary,
        target: result.target,
        ...(result.agentDocumentId ? { agentDocumentId: result.agentDocumentId } : {}),
        ...(result.documentId ? { documentId: result.documentId } : {}),
        ...(result.expectedCurrentDocumentUpdatedAt
          ? { expectedCurrentDocumentUpdatedAt: result.expectedCurrentDocumentUpdatedAt }
          : {}),
        ...(result.historyId ? { historyId: result.historyId } : {}),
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
    replaceSkillContentCAS: async (rawInput) => {
      const input = rawInput as unknown as ReplaceSkillContentCASInput;
      const baseSnapshot = await proposalSnapshot.captureActionSnapshot({
        actionType: 'refine_skill',
        agentId,
        input: { skillDocumentId: input.skillDocumentId },
        userId,
      });
      const enriched = {
        ...input,
        baseSnapshot,
        skillDocumentId: baseSnapshot.agentDocumentId ?? input.skillDocumentId,
      };

      const preflight = await proposalPreflight.checkAction({
        actionType: 'refine_skill',
        baseSnapshot: enriched.baseSnapshot,
        evidenceRefs: [],
        idempotencyKey: enriched.idempotencyKey,
        operation: {
          domain: 'skill',
          input: {
            bodyMarkdown: enriched.bodyMarkdown,
            patch: enriched.summary,
            skillDocumentId: enriched.skillDocumentId,
            userId: enriched.userId,
          },
          operation: 'refine',
        },
        rationale: enriched.summary ?? `Refine managed skill ${enriched.skillDocumentId}.`,
        risk: Risk.Low,
        target: { skillDocumentId: enriched.skillDocumentId },
      });

      if (!preflight.allowed) {
        return {
          resourceId: enriched.skillDocumentId,
          status: 'skipped_stale',
          summary: preflight.reason || enriched.summary,
        };
      }

      let result: Awaited<ReturnType<typeof skillService.refineSkill>>;
      try {
        result = await skillService.refineSkill({
          evidenceRefs: [],
          idempotencyKey: enriched.idempotencyKey,
          input: enriched,
        });
      } catch (error) {
        return skipForbiddenSkillWrite(error, enriched.skillDocumentId);
      }

      return {
        resourceId: result.skillDocumentId,
        summary: result.summary,
        target: result.target,
        ...(result.agentDocumentId ? { agentDocumentId: result.agentDocumentId } : {}),
        ...(result.documentId ? { documentId: result.documentId } : {}),
        ...(result.expectedCurrentDocumentUpdatedAt
          ? { expectedCurrentDocumentUpdatedAt: result.expectedCurrentDocumentUpdatedAt }
          : {}),
        ...(result.historyId ? { historyId: result.historyId } : {}),
        ...(result.skillId ? { skillId: result.skillId, skillVersion: result.skillVersion } : {}),
      };
    },
    writeMemory: async (rawInput) => {
      const input = rawInput as unknown as WriteMemoryInput;
      const memoryService = createMemoryService({
        writeMemory: async ({ content, evidenceRefs }) => {
          const result = await runMemoryActionAgent(
            { agentId, message: content, reason: memoryReason(evidenceRefs.length) },
            { db, userId, workspaceId },
          );

          if (result.status !== 'applied') {
            throw new Error(
              result.detail ?? 'Memory action agent did not apply a durable memory write.',
            );
          }

          return {
            memoryId: result.target?.memoryId ?? result.target?.id,
            summary: result.detail ?? result.target?.summary ?? content,
            target: result.target
              ? {
                  id: result.target.id,
                  memoryId: result.target.memoryId,
                  memoryLayer: result.target.memoryLayer,
                  summary: result.target.summary ?? result.detail,
                  title: result.target.title,
                  type: 'memory',
                }
              : undefined,
          };
        },
      });
      const result = await memoryService.writeMemory({
        evidenceRefs: input.evidenceRefs,
        idempotencyKey: input.idempotencyKey,
        input: { content: input.content, userId: input.userId },
      });

      return {
        resourceId: result.target?.id ?? result.memoryId,
        summary: result.summary,
        target: result.target,
      };
    },
  };
};
