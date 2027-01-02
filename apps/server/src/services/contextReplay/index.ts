import { isWithholdableContextSource } from '@lobechat/context-engine';
import type { AgentShareVisitorContext, ContextReplaySnapshot } from '@lobechat/types';
import {
  agentShareDocumentAccessScope,
  agentShareFileAccessScope,
  ordinaryDocumentAccessScope,
  ordinaryFileAccessScope,
} from '@lobechat/types';
import { TRPCError } from '@trpc/server';
import pMap from 'p-map';

import { AgentDocumentModel } from '@/database/models/agentDocuments';
import { FileModel } from '@/database/models/file';
import { GoalModel } from '@/database/models/goal';
import { KnowledgeBaseModel } from '@/database/models/knowledgeBase';
import { ProjectModel } from '@/database/models/project';
import { TaskModel } from '@/database/models/task';
import { TopicModel } from '@/database/models/topic';
import { UserMemoryActivityModel } from '@/database/models/userMemory/activity';
import { UserMemoryContextModel } from '@/database/models/userMemory/context';
import { UserMemoryIdentityModel } from '@/database/models/userMemory/identity';
import { UserPersonaModel } from '@/database/models/userMemory/persona';
import { UserMemoryPreferenceModel } from '@/database/models/userMemory/preference';
import type { LobeChatDatabase } from '@/database/type';
import {
  assertCanViewMessageTargets,
  assertCanViewTopicTargets,
} from '@/server/routers/lambda/_helpers/conversationResourceGuard';
import { findRevokedDocumentReads } from '@/server/services/agentDocuments/revokedReads';
import { redisService } from '@/server/services/redis';
import { canPerformResourceAction, getResourceMeta } from '@/server/services/resourcePermission';

import { narrowLegacyDocumentSources } from './legacySources';

const LIBRARY_SOURCE = 'knowledgeBase:';

interface ReplayAccessContext {
  agentId?: string;
  db: LobeChatDatabase;
  shareVisitor?: AgentShareVisitorContext;
  topicId?: string;
  userId: string;
  workspaceId?: string;
}

const documentScopeOf = ({ shareVisitor, topicId }: ReplayAccessContext) =>
  shareVisitor
    ? agentShareDocumentAccessScope({ ...shareVisitor, topicId: topicId ?? '' })
    : ordinaryDocumentAccessScope;

/**
 * The id of a source as the database takes it. A model can write any text as the id of what it
 * reads, also half of a character or a NUL. PostgreSQL has neither, and a query with one would
 * fail for all the other sources too.
 */
const queryableId = (id: string) => id.toWellFormed().replaceAll('\0', '\uFFFD');

/** Re-check old dependencies, not merely the resources selected for this turn. */
export const revokedContextSources = async (ctx: ReplayAccessContext, sourceIds: string[]) => {
  const documentScope = documentScopeOf(ctx);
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
  // Resolve every bound document in one query that returns only the ones that lost access.
  const documentRefs = uniqueSources
    .filter((source) => source.startsWith('document:'))
    .map((source) => queryableId(source.slice('document:'.length)));
  // A soft-deleted binding is not a lost permission: it simply stops loading, and an
  // earlier read of it is withheld through its `document-read:` source. Treating it as
  // revoked reset the whole history, so an agent that removed its own BOOTSTRAP.md
  // mid-run lost every message of that run and repeated one tool call until stopped.
  const unreadableDocumentRefs = new Set(
    ctx.agentId && documentRefs.length > 0
      ? await agentDocuments.listUnreadableRefs(ctx.agentId, documentRefs)
      : documentRefs,
  );
  const checked = await pMap(
    uniqueSources,
    async (source) => {
      const separator = source.indexOf(':');
      const kind = source.slice(0, separator);
      const id = queryableId(source.slice(separator + 1));
      try {
        switch (kind) {
          case 'document': {
            return !unreadableDocumentRefs.has(id);
          }
          case 'document-read': {
            if (!ctx.agentId) return false;
            const revoked = await findRevokedDocumentReads(agentDocuments, ctx.agentId, [id]);
            if (revoked.documentIds.includes(id) || revoked.agentDocumentReadIds?.includes(id))
              return false;
            const readable = await agentDocuments.findReadAccess(ctx.agentId, id);
            if (readable !== undefined) return readable;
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
              identities: UserMemoryIdentityModel,
              preferences: UserMemoryPreferenceModel,
            };
            // An object also has `constructor`, which is no type of memory.
            const Model = Object.hasOwn(models, type)
              ? models[type as keyof typeof models]
              : undefined;
            return (
              colon > 0 && !!Model && !!(await new Model(ctx.db, ctx.userId).findById(memoryId))
            );
          }
          case 'memory-persona': {
            if (ctx.shareVisitor && !ctx.shareVisitor.allowReadMemory) return false;
            const personas = new UserPersonaModel(ctx.db, ctx.userId);
            // TODO: remove once no snapshot or worker names a persona by the SHA-256 of its text.
            if (/^[\da-f]{64}$/.test(id)) return !!(await personas.getLatestPersonaDocument());
            return id.length > 0 && !!(await personas.findById(id));
          }
          // The engine checks these against this invocation's current eligible set.
          case 'unverified-memory': {
            return id.length > 0 && (!ctx.shareVisitor || !!ctx.shareVisitor.allowReadMemory);
          }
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

/**
 * Which of these sources were deleted, among the libraries: their row is gone for everybody. The
 * models delete a library for good and never put it in the trash, so one that is hidden for any
 * other reason still counts as closed to the caller. A failed lookup is an error, not an answer.
 */
export const deletedContextSources = async (
  { db }: Pick<ReplayAccessContext, 'db'>,
  sourceIds: string[],
): Promise<string[]> => {
  const libraryIds = [
    ...new Set(
      sourceIds
        .filter((source) => source.startsWith(LIBRARY_SOURCE))
        .map((source) => source.slice(LIBRARY_SOURCE.length))
        .filter(Boolean),
    ),
  ];
  if (libraryIds.length === 0) return [];
  const existing = new Set(
    await KnowledgeBaseModel.findExistingIds(db, libraryIds.map(queryableId)),
  );
  return libraryIds.filter((id) => !existing.has(id)).map((id) => `${LIBRARY_SOURCE}${id}`);
};

/** Which of these ids are documents of the conversation's agent, mapped to their binding ids. */
export const heldAgentDocuments = async (
  ctx: ReplayAccessContext,
  ids: string[],
): Promise<Record<string, string[]>> =>
  ctx.agentId
    ? new AgentDocumentModel(
        ctx.db,
        ctx.userId,
        ctx.workspaceId,
        documentScopeOf(ctx),
      ).findBindingIdsByRefs(ctx.agentId, ids.map(queryableId))
    : {};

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

export type ContextSnapshotStore = Pick<typeof redisService.contextReplay, 'getMany' | 'replace'>;

/** `store` is this server's own, unless another engine keeps snapshots of the conversation too. */
export const loadContextReplays = async (
  ctx: ReplayAccessContext,
  ids: string[],
  store: ContextSnapshotStore = redisService.contextReplay,
) => {
  const { snapshots: stored, storeFailed } = await store.getMany(ctx.userId, ids);
  if (!Object.keys(stored).length)
    return {
      deletedLibraries: [] as string[],
      invalidatedBy: [] as string[],
      snapshots: stored,
      storeFailed,
    };
  await assertCanViewMessageTargets(ctx, Object.keys(stored));
  const snapshots = await narrowLegacyDocumentSources(ctx, stored, {
    // What was loaded may be older than what a store that could not be read holds.
    replace: storeFailed ? undefined : store.replace,
  });
  const revoked = await revokedContextSources(
    ctx,
    Object.values(snapshots).flatMap((snapshot) => snapshot.sourceIds),
  );
  const deletedLibraries = await deletedContextSources(ctx, revoked);
  const denied = revoked.filter((source) => !deletedLibraries.includes(source));
  return {
    // A snapshot stays whole when only a deleted library is gone. Whether the conversation can hold
    // its text decides what happens to it: the engine does that for a request.
    deletedLibraries,
    // Every source checked came from a snapshot, so each of these invalidated at least one.
    invalidatedBy: [...new Set(denied.filter((source) => !isWithholdableContextSource(source)))],
    snapshots: redactRevokedSnapshots(snapshots, denied),
    storeFailed,
  };
};

/**
 * A source's type and whether it named anything, never the id itself:
 * `file:f1` → `file:`, `file:` → `file:(empty)`.
 */
export const maskContextSource = (source: string) => {
  const separator = source.indexOf(':');
  if (separator < 0) return '(unknown)';
  return separator === source.length - 1 ? `${source}(empty)` : source.slice(0, separator + 1);
};

interface ContextLossEvent {
  agentId?: string;
  /** `history_reset`: the model lost the turns before the latest user message.
   *  `compression_blocked`: compressing the history was refused. */
  event: 'compression_blocked' | 'history_reset';
  /** Snapshots (one per message) whose sources lost access. */
  invalidatedSnapshots: number;
  keptMessages?: number;
  operationId?: string;
  requested?: boolean;
  sources: string[];
  stepIndex?: number;
  topicId?: string;
  totalMessages?: number;
  userId: string;
  workspaceId?: string;
}

/**
 * Logged once where lost source access is judged to drop or freeze a conversation's history.
 * The request often still succeeds with less context, so nothing else records it.
 */
export const logContextLoss = ({
  operationId,
  sources,
  stepIndex,
  ...fields
}: ContextLossEvent) => {
  const counts: Record<string, number> = {};
  for (const source of new Set(sources)) {
    const masked = maskContextSource(source);
    counts[masked] = (counts[masked] ?? 0) + 1;
  }
  console.warn(
    '[%s][%s] context replay invalidated: %s',
    operationId ?? '-',
    stepIndex ?? '-',
    JSON.stringify({ ...fields, sources: counts }),
  );
};
