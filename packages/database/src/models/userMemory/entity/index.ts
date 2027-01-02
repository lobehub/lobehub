import type {
  CreateUserMemoryEntityParams,
  ListUserMemoryEntitiesParams,
  ListUserMemoryEntitiesResult,
  MergeUserMemoryEntitiesParams,
  ResolvedUserMemoryEntityMatch,
  ResolveUserMemoryEntityNamesParams,
  SuggestUserMemoryEntitiesParams,
  UpdateUserMemoryEntityParams,
  UserMemoryEdgeRelation,
  UserMemoryEntityDetail,
  UserMemoryEntityEdgeItem,
  UserMemoryEntityNameItem,
  UserMemoryEntityNameKind,
  UserMemoryEntityOperationItem,
  UserMemoryEntityRef,
  UserMemoryEntitySuggestion,
  UserMemoryEntitySummary,
  UserMemoryEntityType,
  UserMemoryOperationActor,
  UserMemoryState,
  UserMemoryVisibility,
} from '@lobechat/types';
import { and, desc, eq, inArray, or, sql } from 'drizzle-orm';

import {
  userMemories,
  userMemoriesEdges,
  userMemoriesEntities,
  userMemoriesEntityNames,
  userMemoriesOperations,
} from '../../../schemas';
import type { LobeChatDatabase } from '../../../type';
import {
  assertNoParentCycle,
  buildLiveParentWhere,
  buildReadScopeWhere,
  buildStateWhere,
  ENTITY_SELECT,
  type EntityScopeContext,
  hydrateEntitySummaries,
  loadWritableEntity,
  logEntityOperation,
  normalizeEntityName,
  readGlossaryMeta,
  UserMemoryEntityError,
  withGlossaryMeta,
} from './helpers';
import { listEntities, resolveEntityNames, suggestEntities } from './lookup';
import { linkEntityEdge, mergeEntitiesTx, unlinkEntityEdge } from './relations';

export {
  normalizeEntityName,
  UserMemoryEntityError,
  type UserMemoryEntityErrorCode,
} from './helpers';

const RECENT_OPERATIONS_LIMIT = 30;

/**
 * Manages structured memory entities and Glossary terms across personal and workspace scopes.
 * Every mutation atomically keeps the parent `user_memories` lifecycle row, `user_memories_entity_names`
 * alias index, `user_memories_edges` graph, and `user_memories_operations` audit log in sync.
 */
export class UserMemoryEntityModel {
  private readonly ctx: EntityScopeContext;

  constructor(db: LobeChatDatabase, userId: string, workspaceId?: string) {
    this.ctx = { db, userId, workspaceId };
  }

  /** Create a new entity/term with its backing memory row, initial aliases, and audit log. */
  create = async (params: CreateUserMemoryEntityParams): Promise<UserMemoryEntitySummary> => {
    const canonicalName = params.name.trim();
    if (!canonicalName) {
      throw new UserMemoryEntityError('INVALID_INPUT', 'Entity name cannot be empty');
    }

    const actor = params.actor ?? 'user';
    const type: UserMemoryEntityType = params.type ?? 'other';
    const state: UserMemoryState = params.state ?? 'active';
    const targetWorkspaceId = params.scope === 'personal' ? null : (this.ctx.workspaceId ?? null);

    let visibility: UserMemoryVisibility;
    if (params.visibility) {
      if (params.visibility === 'public' && !targetWorkspaceId) {
        throw new UserMemoryEntityError(
          'INVALID_INPUT',
          'Public visibility requires an active workspace',
        );
      }
      visibility = params.visibility;
    } else {
      visibility = targetWorkspaceId && params.glossary?.enabled ? 'public' : 'private';
    }

    const createdId = await this.ctx.db.transaction(async (tx) => {
      if (params.parentEntityId) {
        await assertNoParentCycle(tx, this.ctx, null, params.parentEntityId);
      }

      const now = new Date();
      const [parentMemory] = await tx
        .insert(userMemories)
        .values({
          capturedAt: now,
          details: params.description ?? null,
          lastAccessedAt: now,
          memoryLayer: 'entity',
          memoryType: type,
          state,
          summary: params.glossary?.shortDefinition ?? params.description ?? null,
          title: canonicalName,
          userId: this.ctx.userId,
          userLocked: actor === 'user',
        })
        .returning({ id: userMemories.id });

      const [entity] = await tx
        .insert(userMemoriesEntities)
        .values({
          agentId: params.agentId ?? null,
          description: params.description ?? null,
          isSelf: params.isSelf ?? false,
          metadata: withGlossaryMeta(null, params.glossary),
          name: canonicalName,
          parentEntityId: params.parentEntityId ?? null,
          projectId: params.projectId ?? null,
          relationship: params.relationship ?? null,
          role: params.role ?? null,
          type,
          userId: this.ctx.userId,
          userMemoryId: parentMemory.id,
          visibility,
          workspaceId: targetWorkspaceId,
        })
        .returning({ id: userMemoriesEntities.id });

      if (params.names && params.names.length > 0) {
        const seen = new Set<string>([normalizeEntityName(canonicalName)]);
        const nameRows = [];

        for (const item of params.names) {
          const trimmed = item.name.trim();
          if (!trimmed) continue;
          const normalized = normalizeEntityName(trimmed);
          if (seen.has(normalized)) continue;
          seen.add(normalized);
          nameRows.push({
            entityId: entity.id,
            kind: item.kind ?? 'alias',
            name: trimmed,
            normalized,
            sourceMemoryId: parentMemory.id,
            userId: this.ctx.userId,
            workspaceId: targetWorkspaceId,
          });
        }

        if (nameRows.length > 0) {
          await tx.insert(userMemoriesEntityNames).values(nameRows).onConflictDoNothing();
        }
      }

      await logEntityOperation(tx, this.ctx.userId, {
        actor,
        after: { glossary: params.glossary ?? null, name: canonicalName, state, type, visibility },
        op: 'create',
        reason: params.reason,
        targets: { entity: entity.id, memory: parentMemory.id },
        workspaceId: targetWorkspaceId,
      });

      return entity.id;
    });

    const summary = await this.findById(createdId);
    if (!summary) {
      throw new UserMemoryEntityError('NOT_FOUND', 'Created entity could not be loaded');
    }
    return summary;
  };

  /** Load a single entity summary if visible in the current scope. */
  findById = async (
    id: string,
    includeSuperseded = false,
  ): Promise<UserMemoryEntitySummary | null> => {
    const [row] = await this.ctx.db
      .select(ENTITY_SELECT)
      .from(userMemoriesEntities)
      .leftJoin(userMemories, eq(userMemories.id, userMemoriesEntities.userMemoryId))
      .where(
        and(
          eq(userMemoriesEntities.id, id),
          buildReadScopeWhere(this.ctx, { scope: 'all' }),
          buildLiveParentWhere(),
          buildStateWhere(undefined, includeSuperseded),
        ),
      )
      .limit(1);

    if (!row) return null;
    const [hydrated] = await hydrateEntitySummaries(this.ctx.db, [row]);
    return hydrated ?? null;
  };

  /** Load full entity detail including aliases, hierarchy, graph edges, and recent audit log. */
  getDetail = async (id: string): Promise<UserMemoryEntityDetail | null> => {
    const summary = await this.findById(id, true);
    if (!summary) return null;

    const [parentRow, childRows, rawEdges, opRows] = await Promise.all([
      summary.parentEntityId
        ? this.ctx.db
            .select({
              id: userMemoriesEntities.id,
              name: userMemoriesEntities.name,
              type: userMemoriesEntities.type,
            })
            .from(userMemoriesEntities)
            .leftJoin(userMemories, eq(userMemories.id, userMemoriesEntities.userMemoryId))
            .where(
              and(
                eq(userMemoriesEntities.id, summary.parentEntityId),
                buildReadScopeWhere(this.ctx, { scope: 'all' }),
                buildLiveParentWhere(),
              ),
            )
            .limit(1)
        : Promise.resolve([]),
      this.ctx.db
        .select({
          id: userMemoriesEntities.id,
          name: userMemoriesEntities.name,
          type: userMemoriesEntities.type,
        })
        .from(userMemoriesEntities)
        .leftJoin(userMemories, eq(userMemories.id, userMemoriesEntities.userMemoryId))
        .where(
          and(
            eq(userMemoriesEntities.parentEntityId, summary.id),
            buildReadScopeWhere(this.ctx, { scope: 'all' }),
            buildLiveParentWhere(),
            buildStateWhere(undefined, false),
          ),
        )
        .orderBy(userMemoriesEntities.name),
      summary.userMemoryId
        ? this.ctx.db
            .select({
              evidenceCount: userMemoriesEdges.evidenceCount,
              id: userMemoriesEdges.id,
              relation: userMemoriesEdges.relation,
              sourceMemoryId: userMemoriesEdges.sourceMemoryId,
              targetMemoryId: userMemoriesEdges.targetMemoryId,
            })
            .from(userMemoriesEdges)
            .where(
              or(
                eq(userMemoriesEdges.sourceMemoryId, summary.userMemoryId),
                eq(userMemoriesEdges.targetMemoryId, summary.userMemoryId),
              ),
            )
        : Promise.resolve([]),
      this.ctx.db
        .select({
          actor: userMemoriesOperations.actor,
          createdAt: userMemoriesOperations.createdAt,
          gate: userMemoriesOperations.gate,
          id: userMemoriesOperations.id,
          op: userMemoriesOperations.op,
          reason: userMemoriesOperations.reason,
          state: userMemoriesOperations.state,
        })
        .from(userMemoriesOperations)
        .where(
          and(
            summary.workspaceId
              ? eq(userMemoriesOperations.workspaceId, summary.workspaceId)
              : eq(userMemoriesOperations.userId, this.ctx.userId),
            or(
              sql`${userMemoriesOperations.targets}->>'entity' = ${summary.id}`,
              sql`${userMemoriesOperations.targets}->>'source' = ${summary.id}`,
              sql`${userMemoriesOperations.targets}->>'target' = ${summary.id}`,
            ),
          ),
        )
        .orderBy(desc(userMemoriesOperations.createdAt))
        .limit(RECENT_OPERATIONS_LIMIT),
    ]);

    const otherMemoryIds = [
      ...new Set(
        rawEdges.map((edge) =>
          edge.sourceMemoryId === summary.userMemoryId ? edge.targetMemoryId : edge.sourceMemoryId,
        ),
      ),
    ];

    const otherEntities =
      otherMemoryIds.length > 0
        ? await this.ctx.db
            .select({
              id: userMemoriesEntities.id,
              name: userMemoriesEntities.name,
              type: userMemoriesEntities.type,
              userMemoryId: userMemoriesEntities.userMemoryId,
            })
            .from(userMemoriesEntities)
            .leftJoin(userMemories, eq(userMemories.id, userMemoriesEntities.userMemoryId))
            .where(
              and(
                inArray(userMemoriesEntities.userMemoryId, otherMemoryIds),
                buildReadScopeWhere(this.ctx, { scope: 'all' }),
                buildLiveParentWhere(),
              ),
            )
        : [];

    const entityByMemoryId = new Map<string, UserMemoryEntityRef>();
    for (const item of otherEntities) {
      if (item.userMemoryId) {
        entityByMemoryId.set(item.userMemoryId, {
          id: item.id,
          name: item.name,
          type: item.type,
        });
      }
    }

    const edges: UserMemoryEntityEdgeItem[] = rawEdges.map((edge) => {
      const outgoing = edge.sourceMemoryId === summary.userMemoryId;
      const otherMemoryId = outgoing ? edge.targetMemoryId : edge.sourceMemoryId;
      return {
        direction: outgoing ? 'outgoing' : 'incoming',
        evidenceCount: edge.evidenceCount,
        id: edge.id,
        otherEntity: entityByMemoryId.get(otherMemoryId) ?? null,
        otherMemoryId,
        relation: edge.relation,
      };
    });

    const operations: UserMemoryEntityOperationItem[] = opRows.map((row) => ({
      actor: row.actor,
      createdAt: row.createdAt,
      gate: row.gate,
      id: row.id,
      op: row.op,
      reason: row.reason,
      state: row.state,
    }));

    return {
      ...summary,
      children: childRows,
      edges,
      operations,
      parent: parentRow[0] ?? null,
    };
  };

  /** Filterable entity/glossary listing for management consoles and glossary views. */
  list = (params: ListUserMemoryEntitiesParams = {}): Promise<ListUserMemoryEntitiesResult> =>
    listEntities(this.ctx, params);

  /** Update entity fields, glossary settings, or rename (archiving the old name as `former`). */
  update = async (
    id: string,
    params: UpdateUserMemoryEntityParams,
  ): Promise<UserMemoryEntitySummary> => {
    const actor = params.actor ?? 'user';

    await this.ctx.db.transaction(async (tx) => {
      const existing = await loadWritableEntity(tx, this.ctx, id);
      const now = new Date();
      const nextName = params.name !== undefined ? params.name.trim() : existing.name;
      if (!nextName) {
        throw new UserMemoryEntityError('INVALID_INPUT', 'Entity name cannot be empty');
      }
      if (params.visibility === 'public' && !existing.workspaceId) {
        throw new UserMemoryEntityError(
          'INVALID_INPUT',
          'Personal entities cannot be made public without a workspace',
        );
      }
      if (params.parentEntityId) {
        await assertNoParentCycle(tx, this.ctx, id, params.parentEntityId);
      }

      const nextMetadata =
        params.glossary !== undefined
          ? withGlossaryMeta(existing.metadata, params.glossary)
          : existing.metadata;
      const nextGlossary = readGlossaryMeta(nextMetadata);
      const nextDescription =
        params.description !== undefined ? params.description : existing.description;
      const nextType = params.type ?? existing.type;

      await tx
        .update(userMemoriesEntities)
        .set({
          description: nextDescription,
          metadata: nextMetadata,
          name: nextName,
          parentEntityId:
            params.parentEntityId !== undefined ? params.parentEntityId : existing.parentEntityId,
          relationship:
            params.relationship !== undefined ? params.relationship : existing.relationship,
          role: params.role !== undefined ? params.role : existing.role,
          type: nextType,
          updatedAt: now,
          visibility: params.visibility ?? existing.visibility,
        })
        .where(eq(userMemoriesEntities.id, id));

      if (existing.userMemoryId) {
        await tx
          .update(userMemories)
          .set({
            details: nextDescription,
            memoryType: nextType,
            ...(params.state !== undefined ? { state: params.state } : {}),
            summary: nextGlossary?.shortDefinition ?? nextDescription ?? null,
            title: nextName,
            updatedAt: now,
            userLocked:
              params.userLocked !== undefined
                ? params.userLocked
                : actor === 'user'
                  ? true
                  : Boolean(existing.userLocked),
          })
          .where(eq(userMemories.id, existing.userMemoryId));
      }

      const prevNorm = normalizeEntityName(existing.name);
      const nextNorm = normalizeEntityName(nextName);
      if (prevNorm !== nextNorm) {
        await tx
          .delete(userMemoriesEntityNames)
          .where(
            and(
              eq(userMemoriesEntityNames.entityId, id),
              eq(userMemoriesEntityNames.normalized, nextNorm),
            ),
          );
        await tx
          .insert(userMemoriesEntityNames)
          .values({
            entityId: id,
            kind: 'former',
            name: existing.name,
            normalized: prevNorm,
            sourceMemoryId: existing.userMemoryId,
            userId: this.ctx.userId,
            workspaceId: existing.workspaceId,
          })
          .onConflictDoNothing();
      }

      await logEntityOperation(tx, this.ctx.userId, {
        actor,
        after: {
          glossary: nextGlossary,
          name: nextName,
          state: params.state ?? existing.state ?? 'active',
          type: nextType,
          visibility: params.visibility ?? existing.visibility,
        },
        before: {
          glossary: readGlossaryMeta(existing.metadata),
          name: existing.name,
          state: existing.state ?? 'active',
          type: existing.type,
          visibility: existing.visibility,
        },
        op: params.state && params.state !== existing.state ? 'status' : 'attach',
        reason: params.reason,
        targets: {
          entity: id,
          ...(existing.userMemoryId ? { memory: existing.userMemoryId } : {}),
        },
        workspaceId: existing.workspaceId,
      });
    });

    const updated = await this.findById(id, true);
    if (!updated) {
      throw new UserMemoryEntityError('NOT_FOUND', `Entity "${id}" was not found after update`);
    }
    return updated;
  };

  /** Mark an AI-generated entity as human-verified (`userLocked = true`, `state = 'active'`). */
  verify = async (
    id: string,
    options?: { enableGlossary?: boolean; reason?: string },
  ): Promise<UserMemoryEntitySummary> => {
    const existing = await this.findById(id, true);
    if (!existing) {
      throw new UserMemoryEntityError('NOT_FOUND', `Entity "${id}" was not found`);
    }

    const nextGlossary =
      options?.enableGlossary !== undefined
        ? { ...(existing.glossary ?? { enabled: false }), enabled: options.enableGlossary }
        : undefined;

    return this.update(id, {
      actor: 'user',
      ...(nextGlossary ? { glossary: nextGlossary } : {}),
      reason: options?.reason ?? 'verified_by_user',
      state: 'active',
      userLocked: true,
    });
  };

  /** Transition lifecycle state (e.g. confirm `hypothesis` -> `active`, or reject). */
  setState = async (
    id: string,
    state: UserMemoryState,
    options?: { actor?: UserMemoryOperationActor; enableGlossary?: boolean; reason?: string },
  ): Promise<UserMemoryEntitySummary> => {
    const existing = await this.findById(id, true);
    if (!existing) {
      throw new UserMemoryEntityError('NOT_FOUND', `Entity "${id}" was not found`);
    }

    const nextGlossary =
      options?.enableGlossary !== undefined
        ? { ...(existing.glossary ?? { enabled: false }), enabled: options.enableGlossary }
        : undefined;

    return this.update(id, {
      actor: options?.actor ?? 'user',
      ...(nextGlossary ? { glossary: nextGlossary } : {}),
      reason: options?.reason,
      state,
    });
  };

  /** Soft-delete an entity by trashing its parent memory row (or deleting orphan rows). */
  delete = async (
    id: string,
    options?: { actor?: UserMemoryOperationActor; reason?: string },
  ): Promise<{ success: boolean }> => {
    const actor = options?.actor ?? 'user';

    return this.ctx.db.transaction(async (tx) => {
      const existing = await loadWritableEntity(tx, this.ctx, id);
      const now = new Date();

      if (existing.userMemoryId) {
        await tx
          .update(userMemories)
          .set({ deletedAt: now, isDeleted: true, updatedAt: now })
          .where(eq(userMemories.id, existing.userMemoryId));
      } else {
        await tx.delete(userMemoriesEntities).where(eq(userMemoriesEntities.id, id));
      }

      await logEntityOperation(tx, this.ctx.userId, {
        actor,
        before: { name: existing.name, state: existing.state, type: existing.type },
        op: 'drop',
        reason: options?.reason,
        targets: {
          entity: id,
          ...(existing.userMemoryId ? { memory: existing.userMemoryId } : {}),
        },
        workspaceId: existing.workspaceId,
      });

      return { success: true };
    });
  };

  /** Add an alias, former name, or wrong (disallowed) name to an entity. */
  addName = async (
    entityId: string,
    name: string,
    kind: UserMemoryEntityNameKind = 'alias',
    options?: { actor?: UserMemoryOperationActor; reason?: string },
  ): Promise<UserMemoryEntityNameItem> => {
    const trimmed = name.trim();
    if (!trimmed) {
      throw new UserMemoryEntityError('INVALID_INPUT', 'Alias name cannot be empty');
    }
    const normalized = normalizeEntityName(trimmed);
    const actor = options?.actor ?? 'user';

    return this.ctx.db.transaction(async (tx) => {
      const existing = await loadWritableEntity(tx, this.ctx, entityId);
      if (normalizeEntityName(existing.name) === normalized) {
        throw new UserMemoryEntityError(
          'CONFLICT',
          `"${trimmed}" is already the canonical name of this entity`,
        );
      }

      const [existingAlias] = await tx
        .select()
        .from(userMemoriesEntityNames)
        .where(
          and(
            eq(userMemoriesEntityNames.entityId, entityId),
            eq(userMemoriesEntityNames.normalized, normalized),
          ),
        )
        .limit(1);

      const [savedRow] = existingAlias
        ? await tx
            .update(userMemoriesEntityNames)
            .set({ kind, name: trimmed, updatedAt: new Date() })
            .where(eq(userMemoriesEntityNames.id, existingAlias.id))
            .returning()
        : await tx
            .insert(userMemoriesEntityNames)
            .values({
              entityId,
              kind,
              name: trimmed,
              normalized,
              sourceMemoryId: existing.userMemoryId,
              userId: this.ctx.userId,
              workspaceId: existing.workspaceId,
            })
            .returning();

      await logEntityOperation(tx, this.ctx.userId, {
        actor,
        after: { kind, name: trimmed },
        op: 'alias',
        reason: options?.reason,
        targets: { entity: entityId, name: savedRow.id },
        workspaceId: existing.workspaceId,
      });

      return {
        id: savedRow.id,
        kind: savedRow.kind,
        name: savedRow.name,
        normalized: savedRow.normalized,
        sourceMemoryId: savedRow.sourceMemoryId,
      };
    });
  };

  /** Update an alias's kind (e.g. `alias` -> `former` or `wrong`). */
  updateNameKind = async (
    entityId: string,
    nameId: string,
    kind: UserMemoryEntityNameKind,
    options?: { actor?: UserMemoryOperationActor; reason?: string },
  ): Promise<UserMemoryEntityNameItem> => {
    const actor = options?.actor ?? 'user';

    return this.ctx.db.transaction(async (tx) => {
      const existing = await loadWritableEntity(tx, this.ctx, entityId);
      const [row] = await tx
        .select()
        .from(userMemoriesEntityNames)
        .where(
          and(
            eq(userMemoriesEntityNames.id, nameId),
            eq(userMemoriesEntityNames.entityId, entityId),
          ),
        )
        .limit(1);

      if (!row) {
        throw new UserMemoryEntityError('NOT_FOUND', `Alias "${nameId}" was not found`);
      }

      const [updated] = await tx
        .update(userMemoriesEntityNames)
        .set({ kind, updatedAt: new Date() })
        .where(eq(userMemoriesEntityNames.id, nameId))
        .returning();

      await logEntityOperation(tx, this.ctx.userId, {
        actor,
        after: { kind, name: updated.name },
        before: { kind: row.kind, name: row.name },
        op: 'alias',
        reason: options?.reason,
        targets: { entity: entityId, name: nameId },
        workspaceId: existing.workspaceId,
      });

      return {
        id: updated.id,
        kind: updated.kind,
        name: updated.name,
        normalized: updated.normalized,
        sourceMemoryId: updated.sourceMemoryId,
      };
    });
  };

  /** Remove an alias from an entity. */
  removeName = async (
    entityId: string,
    nameId: string,
    options?: { actor?: UserMemoryOperationActor; reason?: string },
  ): Promise<{ success: boolean }> => {
    const actor = options?.actor ?? 'user';

    return this.ctx.db.transaction(async (tx) => {
      const existing = await loadWritableEntity(tx, this.ctx, entityId);
      const [deleted] = await tx
        .delete(userMemoriesEntityNames)
        .where(
          and(
            eq(userMemoriesEntityNames.id, nameId),
            eq(userMemoriesEntityNames.entityId, entityId),
          ),
        )
        .returning();

      if (!deleted) return { success: false };

      await logEntityOperation(tx, this.ctx.userId, {
        actor,
        before: { kind: deleted.kind, name: deleted.name },
        op: 'alias',
        reason: options?.reason,
        targets: { entity: entityId, name: nameId },
        workspaceId: existing.workspaceId,
      });

      return { success: true };
    });
  };

  /** Atomically merge `sourceEntityId` into `targetEntityId`. */
  merge = async (params: MergeUserMemoryEntitiesParams): Promise<UserMemoryEntitySummary> => {
    await mergeEntitiesTx(this.ctx, params);
    const merged = await this.findById(params.targetEntityId);
    if (!merged) {
      throw new UserMemoryEntityError(
        'NOT_FOUND',
        `Merged entity "${params.targetEntityId}" not found`,
      );
    }
    return merged;
  };

  /** Explicitly record that two entities are distinct so pipelines will not auto-merge them. */
  markDistinct = (
    entityAId: string,
    entityBId: string,
    options?: { actor?: UserMemoryOperationActor; reason?: string },
  ): Promise<{ id: string }> => this.linkEntities(entityAId, entityBId, 'distinct_from', options);

  /** Create or strengthen a graph edge between two entities. */
  linkEntities = (
    sourceEntityId: string,
    targetEntityId: string,
    relation: UserMemoryEdgeRelation,
    options?: { actor?: UserMemoryOperationActor; reason?: string },
  ): Promise<{ id: string }> =>
    linkEntityEdge(this.ctx, sourceEntityId, targetEntityId, relation, options);

  /** Remove a graph edge owned by the current scope. */
  unlinkEntities = (edgeId: string): Promise<{ success: boolean }> =>
    unlinkEntityEdge(this.ctx, edgeId);

  /** Fast prefix/substring suggestion for `[[` editor autocomplete across canonical & alias names. */
  suggest = (params: SuggestUserMemoryEntitiesParams): Promise<UserMemoryEntitySuggestion[]> =>
    suggestEntities(this.ctx, params);

  /** Batch exact resolution for `[[item]]` references in messages, docs, and Context Engine. */
  resolveNames = (
    params: ResolveUserMemoryEntityNamesParams,
  ): Promise<ResolvedUserMemoryEntityMatch[]> => resolveEntityNames(this.ctx, params);
}
