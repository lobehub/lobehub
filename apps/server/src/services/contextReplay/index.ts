import { isWithholdableContextSource, memoryPersonaRevision } from '@lobechat/context-engine';
import type { AgentShareVisitorContext, ContextReplaySnapshot } from '@lobechat/types';
import {
  agentShareDocumentAccessScope,
  agentShareFileAccessScope,
  ordinaryDocumentAccessScope,
  ordinaryFileAccessScope,
} from '@lobechat/types';
import { TRPCError } from '@trpc/server';
import pMap from 'p-map';

import { AgentDocumentModel, canReadDocument } from '@/database/models/agentDocuments';
import { FileModel } from '@/database/models/file';
import { GoalModel } from '@/database/models/goal';
import { ProjectModel } from '@/database/models/project';
import { TaskModel } from '@/database/models/task';
import { TopicModel } from '@/database/models/topic';
import { UserMemoryActivityModel } from '@/database/models/userMemory/activity';
import { UserMemoryContextModel } from '@/database/models/userMemory/context';
import { UserMemoryExperienceModel } from '@/database/models/userMemory/experience';
import { UserMemoryIdentityModel } from '@/database/models/userMemory/identity';
import { UserPersonaModel } from '@/database/models/userMemory/persona';
import { UserMemoryPreferenceModel } from '@/database/models/userMemory/preference';
import type { LobeChatDatabase } from '@/database/type';
import {
  assertCanViewMessageTargets,
  assertCanViewTopicTargets,
} from '@/server/routers/lambda/_helpers/conversationResourceGuard';
import { AgentDocumentsService } from '@/server/services/agentDocuments';
import { findRevokedDocumentReads } from '@/server/services/agentDocuments/revokedReads';
import { redisService } from '@/server/services/redis';
import { canPerformResourceAction, getResourceMeta } from '@/server/services/resourcePermission';

import { type ContextReplayInvalidation, summarizeInvalidation } from './telemetry';

interface ReplayAccessContext {
  agentId?: string;
  db: LobeChatDatabase;
  shareVisitor?: AgentShareVisitorContext;
  topicId?: string;
  userId: string;
  workspaceId?: string;
}

/** Re-check old dependencies, not merely the resources selected for this turn. */
export const revokedContextSources = async (ctx: ReplayAccessContext, sourceIds: string[]) => {
  const documentScope = ctx.shareVisitor
    ? agentShareDocumentAccessScope({ ...ctx.shareVisitor, topicId: ctx.topicId ?? '' })
    : ordinaryDocumentAccessScope;
  const documents = new AgentDocumentsService(
    ctx.db,
    ctx.userId,
    ctx.workspaceId,
    undefined,
    documentScope,
  );
  const fileScope = ctx.shareVisitor
    ? agentShareFileAccessScope(ctx.shareVisitor)
    : ordinaryFileAccessScope;
  const files = new FileModel(ctx.db, ctx.userId, ctx.workspaceId);
  const projects = new ProjectModel(ctx.db, ctx.userId, ctx.workspaceId);
  const agentDocuments = new AgentDocumentModel(ctx.db, ctx.userId, ctx.workspaceId, documentScope);
  // A conversation that moved into a workspace still references the caller's own
  // personal-space uploads. The caller never lost access to them, so they are not revoked.
  const personalFiles =
    ctx.workspaceId && !ctx.shareVisitor ? new FileModel(ctx.db, ctx.userId) : undefined;
  const findFile = async (id: string) =>
    (await files.findById(id, { accessScope: fileScope })) ??
    (personalFiles && (await personalFiles.findById(id, { accessScope: fileScope })));
  const canViewResource = async (resourceType: 'document' | 'knowledgeBase', id: string) => {
    const meta = await getResourceMeta(ctx.db, resourceType, id);
    if (!meta) return undefined;
    if (!meta.workspaceId && meta.userId === ctx.userId) return true;
    if (!ctx.workspaceId) return false;
    return canPerformResourceAction({
      ...ctx,
      workspaceId: ctx.workspaceId,
      meta,
      // Mounting and retrieving a knowledge base needs `use`; its `view` means browsing
      // the file list and requires `edit`, which ordinary members never hold.
      action: resourceType === 'knowledgeBase' ? 'use' : 'view',
      resourceType,
      resourceId: id,
    });
  };
  // A long topic repeats the same sources across many snapshots: check each once.
  const uniqueSources = [...new Set(sourceIds)];
  // Agents can carry hundreds of documents, so resolve every bound document in one query.
  const documentRefs = uniqueSources
    .filter((source) => source.startsWith('document:'))
    .map((source) => source.slice('document:'.length));
  const readableDocumentRefs = new Set<string>();
  if (ctx.agentId && documentRefs.length > 0) {
    const bindings = await agentDocuments.listBindingStatesByRefs(ctx.agentId, documentRefs);
    for (const binding of bindings) {
      // A soft-deleted binding is not a lost permission: it simply stops loading, and an
      // earlier read of it is withheld through its `document-read:` source. Treating it as
      // revoked reset the whole history, so an agent that removed its own BOOTSTRAP.md
      // mid-run lost every message of that run and repeated one tool call until stopped.
      if (!canReadDocument(binding)) continue;
      readableDocumentRefs.add(binding.id);
      readableDocumentRefs.add(binding.documentId);
    }
  }
  const checked = await pMap(
    uniqueSources,
    async (source) => {
      const separator = source.indexOf(':');
      const kind = source.slice(0, separator);
      const id = source.slice(separator + 1);
      try {
        switch (kind) {
          case 'document': {
            return readableDocumentRefs.has(id);
          }
          case 'document-read': {
            if (!ctx.agentId) return false;
            const revoked = await findRevokedDocumentReads(agentDocuments, ctx.agentId, [id]);
            if (revoked.documentIds.includes(id) || revoked.agentDocumentReadIds?.includes(id))
              return false;
            const doc = await documents.getDocumentById(id, ctx.agentId);
            if (doc) return canReadDocument(doc);
            if (ctx.shareVisitor) return !!(await files.findById(id, { accessScope: fileScope }));
            const canView = await canViewResource('document', id);
            if (canView !== undefined) return canView;
            return !!(await findFile(id));
          }
          case 'file': {
            return !!(await findFile(id));
          }
          case 'project': {
            return !!(await projects.findById(id));
          }
          case 'task': {
            return !!(await new TaskModel(ctx.db, ctx.userId, ctx.workspaceId).findById(id));
          }
          case 'goal': {
            const goal = await new GoalModel(ctx.db, ctx.userId, ctx.workspaceId).findById(id);
            return !!goal && (!goal.projectId || !!(await projects.findById(goal.projectId)));
          }
          case 'topic': {
            const topic = await new TopicModel(ctx.db, ctx.userId, ctx.workspaceId, undefined, {
              includeShareVisitor: !!ctx.shareVisitor,
            }).findById(id);
            if (!topic) return false;
            if (ctx.shareVisitor)
              return (
                topic.senderId === ctx.shareVisitor.visitorUserId &&
                topic.agentId === ctx.shareVisitor.agentId
              );
            await assertCanViewTopicTargets(ctx, [id]);
            return true;
          }
          case 'knowledgeBase': {
            return (await canViewResource('knowledgeBase', id)) ?? false;
          }
          case 'memory': {
            if (ctx.shareVisitor && !ctx.shareVisitor.allowReadMemory) return false;
            const colon = id.indexOf(':');
            const type = id.slice(0, colon);
            const memoryId = id.slice(colon + 1);
            const models = {
              activities: UserMemoryActivityModel,
              contexts: UserMemoryContextModel,
              experiences: UserMemoryExperienceModel,
              identities: UserMemoryIdentityModel,
              preferences: UserMemoryPreferenceModel,
            };
            const Model = models[type as keyof typeof models];
            return (
              colon > 0 && !!Model && !!(await new Model(ctx.db, ctx.userId).findById(memoryId))
            );
          }
          case 'memory-persona': {
            if (ctx.shareVisitor && !ctx.shareVisitor.allowReadMemory) return false;
            const persona = await new UserPersonaModel(
              ctx.db,
              ctx.userId,
            ).getLatestPersonaDocument();
            return (
              !!persona &&
              id ===
                (await memoryPersonaRevision({
                  narrative: persona.persona,
                  tagline: persona.tagline,
                }))
            );
          }
          // The engine checks these against this invocation's current eligible set.
          case 'skill':
          case 'tool': {
            return true;
          }
          default: {
            return false;
          }
        }
      } catch (error) {
        if (error instanceof TRPCError) return false;
        throw error;
      }
    },
    { concurrency: 8 },
  );
  const revoked = new Set(uniqueSources.filter((_, index) => !checked[index]));
  return sourceIds.filter((source) => revoked.has(source));
};

export const redactRevokedSnapshots = (
  snapshots: Record<string, ContextReplaySnapshot>,
  revoked: string[],
) => {
  const denied = new Set(revoked);
  return Object.fromEntries(
    Object.entries(snapshots).map(([id, snapshot]) => {
      const blocking = snapshot.sourceIds.filter((source) => denied.has(source));
      if (blocking.some((source) => !isWithholdableContextSource(source)))
        return [
          id,
          { ...snapshot, changes: [], system: undefined, sourceIds: [], invalidated: true },
        ];
      if (!blocking.length) return [id, snapshot];
      return [
        id,
        {
          ...snapshot,
          changes: snapshot.changes.filter(
            (change) => !change.sourceIds.some((source) => denied.has(source)),
          ),
        },
      ];
    }),
  );
};

/**
 * `invalidation` says which snapshots lost their context and why. Callers log it once,
 * together with what they do about it (reset the turn's history, or refuse to compress).
 */
export const loadContextReplays = async (
  ctx: ReplayAccessContext,
  ids: string[],
): Promise<{
  invalidation?: ContextReplayInvalidation;
  snapshots: Record<string, ContextReplaySnapshot>;
  storeFailed: boolean;
}> => {
  const { snapshots, storeFailed } = await redisService.contextReplay.getMany(ctx.userId, ids);
  if (!Object.keys(snapshots).length) return { snapshots, storeFailed };
  await assertCanViewMessageTargets(ctx, Object.keys(snapshots));
  const revoked = await revokedContextSources(
    ctx,
    Object.values(snapshots).flatMap((snapshot) => snapshot.sourceIds),
  );
  const redacted = redactRevokedSnapshots(snapshots, revoked);
  return {
    invalidation: summarizeInvalidation(redacted, snapshots, revoked),
    snapshots: redacted,
    storeFailed,
  };
};
