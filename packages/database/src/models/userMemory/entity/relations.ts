import type {
  MergeUserMemoryEntitiesParams,
  UserMemoryEdgeRelation,
  UserMemoryEntityNameKind,
  UserMemoryOperationActor,
} from '@lobechat/types';
import { and, eq, ne, or, sql } from 'drizzle-orm';

import {
  userMemories,
  userMemoriesEdges,
  userMemoriesEntities,
  userMemoriesEntityNames,
} from '../../../schemas';
import {
  type EntityScopeContext,
  loadWritableEntity,
  logEntityOperation,
  normalizeEntityName,
  normalizeSymmetricEdge,
  readGlossaryMeta,
  UserMemoryEntityError,
  withGlossaryMeta,
} from './helpers';

const isEntityAncestor = async (
  tx: EntityScopeContext['db'],
  ancestorId: string,
  startParentId: string | null,
): Promise<boolean> => {
  const visited = new Set<string>();
  let cursor = startParentId;
  for (let depth = 0; depth < 64 && cursor; depth += 1) {
    if (cursor === ancestorId) return true;
    if (visited.has(cursor)) break;
    visited.add(cursor);

    const [row] = await tx
      .select({ parentEntityId: userMemoriesEntities.parentEntityId })
      .from(userMemoriesEntities)
      .where(eq(userMemoriesEntities.id, cursor))
      .limit(1);

    cursor = row?.parentEntityId ?? null;
  }
  return false;
};

export const mergeEntitiesTx = async (
  ctx: EntityScopeContext,
  params: MergeUserMemoryEntitiesParams,
): Promise<void> => {
  const { sourceEntityId, targetEntityId } = params;
  if (sourceEntityId === targetEntityId) {
    throw new UserMemoryEntityError('INVALID_INPUT', 'Cannot merge an entity into itself');
  }

  const actor = params.actor ?? 'user';
  const keepSourceNameAs: UserMemoryEntityNameKind = params.keepSourceNameAs ?? 'alias';

  await ctx.db.transaction(async (tx) => {
    const source = await loadWritableEntity(tx, ctx, sourceEntityId);
    const target = await loadWritableEntity(tx, ctx, targetEntityId);

    if (source.workspaceId !== target.workspaceId) {
      throw new UserMemoryEntityError(
        'INVALID_INPUT',
        'Cannot merge entities across different workspace scopes',
      );
    }

    const now = new Date();
    const targetCanonicalNorm = normalizeEntityName(target.name);

    const sourceNames = await tx
      .select()
      .from(userMemoriesEntityNames)
      .where(eq(userMemoriesEntityNames.entityId, source.id));

    const namesToCopy: Array<{
      kind: UserMemoryEntityNameKind;
      name: string;
      normalized: string;
      sourceMemoryId: string | null;
    }> = [];

    const sourceCanonicalNorm = normalizeEntityName(source.name);
    if (sourceCanonicalNorm !== targetCanonicalNorm) {
      namesToCopy.push({
        kind: keepSourceNameAs,
        name: source.name,
        normalized: sourceCanonicalNorm,
        sourceMemoryId: source.userMemoryId,
      });
    }

    for (const n of sourceNames) {
      if (n.normalized === targetCanonicalNorm) continue;
      namesToCopy.push({
        kind: n.kind,
        name: n.name,
        normalized: n.normalized,
        sourceMemoryId: n.sourceMemoryId,
      });
    }

    if (namesToCopy.length > 0) {
      await tx
        .insert(userMemoriesEntityNames)
        .values(
          namesToCopy.map((n) => ({
            entityId: target.id,
            kind: n.kind,
            name: n.name,
            normalized: n.normalized,
            sourceMemoryId: n.sourceMemoryId,
            userId: ctx.userId,
            workspaceId: target.workspaceId,
          })),
        )
        .onConflictDoNothing();
    }

    const targetGlossary = readGlossaryMeta(target.metadata);
    const sourceGlossary = readGlossaryMeta(source.metadata);
    const mergedGlossary = targetGlossary
      ? {
          ...sourceGlossary,
          ...targetGlossary,
          enabled: targetGlossary.enabled || Boolean(sourceGlossary?.enabled),
          icon: targetGlossary.icon ?? sourceGlossary?.icon,
          shortDefinition: targetGlossary.shortDefinition ?? sourceGlossary?.shortDefinition,
          url: targetGlossary.url ?? sourceGlossary?.url,
        }
      : sourceGlossary;

    // If target is any descendant of source (direct child or deeper, e.g. A -> B -> C merging A into C),
    // promote target to source's parent before reparenting source's children to target so the tree stays acyclic.
    const sourceIsTargetAncestor = await isEntityAncestor(tx, source.id, target.parentEntityId);
    const nextTargetParentId = sourceIsTargetAncestor
      ? source.parentEntityId
      : target.parentEntityId;

    await tx
      .update(userMemoriesEntities)
      .set({
        description: target.description ?? source.description,
        metadata:
          mergedGlossary !== targetGlossary
            ? withGlossaryMeta(target.metadata, mergedGlossary)
            : target.metadata,
        parentEntityId: nextTargetParentId,
        relationship: target.relationship ?? source.relationship,
        role: target.role ?? source.role,
        updatedAt: now,
      })
      .where(eq(userMemoriesEntities.id, target.id));

    await tx
      .update(userMemoriesEntities)
      .set({ parentEntityId: target.id, updatedAt: now })
      .where(
        and(
          eq(userMemoriesEntities.parentEntityId, source.id),
          ne(userMemoriesEntities.id, target.id),
        ),
      );

    if (source.userMemoryId && target.userMemoryId) {
      const incidentEdges = await tx
        .select()
        .from(userMemoriesEdges)
        .where(
          or(
            eq(userMemoriesEdges.sourceMemoryId, source.userMemoryId),
            eq(userMemoriesEdges.targetMemoryId, source.userMemoryId),
          ),
        );

      for (const edge of incidentEdges) {
        await tx.delete(userMemoriesEdges).where(eq(userMemoriesEdges.id, edge.id));

        const rawSource =
          edge.sourceMemoryId === source.userMemoryId ? target.userMemoryId : edge.sourceMemoryId;
        const rawTarget =
          edge.targetMemoryId === source.userMemoryId ? target.userMemoryId : edge.targetMemoryId;

        if (rawSource === rawTarget) continue;

        const [nextSource, nextTarget] = normalizeSymmetricEdge(
          rawSource,
          rawTarget,
          edge.relation,
        );

        await tx
          .insert(userMemoriesEdges)
          .values({
            evidenceCount: edge.evidenceCount,
            metadata: edge.metadata,
            relation: edge.relation,
            sourceMemoryId: nextSource,
            targetMemoryId: nextTarget,
            userId: ctx.userId,
            workspaceId: target.workspaceId,
          })
          .onConflictDoUpdate({
            set: {
              evidenceCount: sql`${userMemoriesEdges.evidenceCount} + ${edge.evidenceCount}`,
              updatedAt: now,
            },
            target: [
              userMemoriesEdges.sourceMemoryId,
              userMemoriesEdges.targetMemoryId,
              userMemoriesEdges.relation,
            ],
          });
      }

      await tx
        .insert(userMemoriesEdges)
        .values({
          evidenceCount: 1,
          relation: 'supersedes',
          sourceMemoryId: target.userMemoryId,
          targetMemoryId: source.userMemoryId,
          userId: ctx.userId,
          workspaceId: target.workspaceId,
        })
        .onConflictDoNothing();
    }

    if (source.userMemoryId) {
      await tx
        .update(userMemories)
        .set({ state: 'superseded', updatedAt: now })
        .where(eq(userMemories.id, source.userMemoryId));
    }

    if (target.userMemoryId && actor === 'user') {
      await tx
        .update(userMemories)
        .set({ updatedAt: now, userLocked: true })
        .where(eq(userMemories.id, target.userMemoryId));
    }

    await logEntityOperation(tx, ctx.userId, {
      actor,
      after: { targetEntityId: target.id, targetName: target.name },
      before: {
        movedAliasCount: namesToCopy.length,
        sourceEntityId: source.id,
        sourceName: source.name,
      },
      op: 'merge',
      reason: params.reason,
      targets: { source: source.id, target: target.id },
      workspaceId: target.workspaceId,
    });
  });
};

export const linkEntityEdge = async (
  ctx: EntityScopeContext,
  sourceEntityId: string,
  targetEntityId: string,
  relation: UserMemoryEdgeRelation,
  options?: { actor?: UserMemoryOperationActor; reason?: string },
): Promise<{ id: string }> => {
  if (sourceEntityId === targetEntityId) {
    throw new UserMemoryEntityError('INVALID_INPUT', 'Cannot link an entity to itself');
  }

  const actor = options?.actor ?? 'user';

  return ctx.db.transaction(async (tx) => {
    const source = await loadWritableEntity(tx, ctx, sourceEntityId);
    const target = await loadWritableEntity(tx, ctx, targetEntityId);

    if (!source.userMemoryId || !target.userMemoryId) {
      throw new UserMemoryEntityError(
        'INVALID_INPUT',
        'Both entities must have a backing memory row to be linked',
      );
    }

    const [edgeSource, edgeTarget] = normalizeSymmetricEdge(
      source.userMemoryId,
      target.userMemoryId,
      relation,
    );

    const [edge] = await tx
      .insert(userMemoriesEdges)
      .values({
        evidenceCount: 1,
        relation,
        sourceMemoryId: edgeSource,
        targetMemoryId: edgeTarget,
        userId: ctx.userId,
        workspaceId: source.workspaceId ?? target.workspaceId,
      })
      .onConflictDoUpdate({
        set: {
          evidenceCount: sql`${userMemoriesEdges.evidenceCount} + 1`,
          updatedAt: new Date(),
        },
        target: [
          userMemoriesEdges.sourceMemoryId,
          userMemoriesEdges.targetMemoryId,
          userMemoriesEdges.relation,
        ],
      })
      .returning({ id: userMemoriesEdges.id });

    await logEntityOperation(tx, ctx.userId, {
      actor,
      after: { relation, sourceEntityId, targetEntityId },
      op: 'attach',
      reason: options?.reason,
      targets: { edge: edge.id, source: sourceEntityId, target: targetEntityId },
      workspaceId: source.workspaceId ?? target.workspaceId,
    });

    return { id: edge.id };
  });
};

export const unlinkEntityEdge = async (
  ctx: EntityScopeContext,
  edgeId: string,
): Promise<{ success: boolean }> => {
  const [edge] = await ctx.db
    .select()
    .from(userMemoriesEdges)
    .where(eq(userMemoriesEdges.id, edgeId))
    .limit(1);

  if (!edge) return { success: false };

  const canTouch = ctx.workspaceId
    ? edge.workspaceId === ctx.workspaceId ||
      (edge.workspaceId === null && edge.userId === ctx.userId)
    : edge.workspaceId === null && edge.userId === ctx.userId;

  if (!canTouch) {
    throw new UserMemoryEntityError('FORBIDDEN', 'Not allowed to remove this relation');
  }

  await ctx.db.delete(userMemoriesEdges).where(eq(userMemoriesEdges.id, edgeId));
  return { success: true };
};
