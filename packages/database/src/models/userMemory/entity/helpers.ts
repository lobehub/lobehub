import type {
  UserMemoryEdgeRelation,
  UserMemoryEntityGlossaryMeta,
  UserMemoryEntityNameItem,
  UserMemoryEntityScope,
  UserMemoryEntitySummary,
  UserMemoryEntityType,
  UserMemoryOperationActor,
  UserMemoryOperationType,
  UserMemoryState,
  UserMemoryVisibility,
} from '@lobechat/types';
import { and, eq, inArray, isNull, or, type SQL, sql } from 'drizzle-orm';

import {
  userMemories,
  userMemoriesEdges,
  userMemoriesEntities,
  userMemoriesEntityNames,
  userMemoriesOperations,
} from '../../../schemas';
import type { LobeChatDatabase } from '../../../type';
import { notTrashed } from '../../../utils/softDelete';

export type UserMemoryEntityErrorCode = 'CONFLICT' | 'FORBIDDEN' | 'INVALID_INPUT' | 'NOT_FOUND';

export class UserMemoryEntityError extends Error {
  readonly code: UserMemoryEntityErrorCode;

  constructor(code: UserMemoryEntityErrorCode, message: string) {
    super(message);
    this.name = 'UserMemoryEntityError';
    this.code = code;
  }
}

export interface EntityScopeContext {
  db: LobeChatDatabase;
  userId: string;
  workspaceId?: string;
}

export type EntityRowWithParent = {
  agentId: string | null;
  createdAt: Date;
  description: string | null;
  id: string;
  isSelf: boolean;
  metadata: Record<string, unknown> | null;
  name: string;
  parentEntityId: string | null;
  projectId: string | null;
  relationship: string | null;
  role: string | null;
  state: UserMemoryState | null;
  type: UserMemoryEntityType;
  updatedAt: Date;
  userId: string | null;
  userLocked: boolean | null;
  userMemoryId: string | null;
  visibility: UserMemoryVisibility;
  workspaceId: string | null;
};

export const ENTITY_SELECT = {
  agentId: userMemoriesEntities.agentId,
  createdAt: userMemoriesEntities.createdAt,
  description: userMemoriesEntities.description,
  id: userMemoriesEntities.id,
  isSelf: userMemoriesEntities.isSelf,
  metadata: userMemoriesEntities.metadata,
  name: userMemoriesEntities.name,
  parentEntityId: userMemoriesEntities.parentEntityId,
  projectId: userMemoriesEntities.projectId,
  relationship: userMemoriesEntities.relationship,
  role: userMemoriesEntities.role,
  state: userMemories.state,
  type: userMemoriesEntities.type,
  updatedAt: userMemoriesEntities.updatedAt,
  userId: userMemoriesEntities.userId,
  userLocked: userMemories.userLocked,
  userMemoryId: userMemoriesEntities.userMemoryId,
  visibility: userMemoriesEntities.visibility,
  workspaceId: userMemoriesEntities.workspaceId,
};

/** Lower-cased, whitespace-collapsed form used for exact alias & `[[item]]` resolution. */
export const normalizeEntityName = (name: string): string =>
  name.trim().replaceAll(/\s+/g, ' ').toLowerCase();

export const escapeLike = (value: string): string => value.replaceAll(/[\\%_]/g, '\\$&');

export const readGlossaryMeta = (
  metadata: Record<string, unknown> | null | undefined,
): UserMemoryEntityGlossaryMeta | null => {
  const raw = metadata?.glossary;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const g = raw as Record<string, unknown>;
  if (typeof g.enabled !== 'boolean') return null;

  return {
    autoMatch: typeof g.autoMatch === 'boolean' ? g.autoMatch : undefined,
    enabled: g.enabled,
    icon: typeof g.icon === 'string' || g.icon === null ? g.icon : undefined,
    shortDefinition:
      typeof g.shortDefinition === 'string' || g.shortDefinition === null
        ? g.shortDefinition
        : undefined,
    url: typeof g.url === 'string' || g.url === null ? g.url : undefined,
  };
};

export const withGlossaryMeta = (
  existing: Record<string, unknown> | null | undefined,
  glossary: UserMemoryEntityGlossaryMeta | null | undefined,
): Record<string, unknown> | null => {
  const next: Record<string, unknown> = existing ? { ...existing } : {};
  if (glossary === null) {
    delete next.glossary;
  } else if (glossary !== undefined) {
    next.glossary = {
      ...(glossary.autoMatch !== undefined ? { autoMatch: glossary.autoMatch } : {}),
      enabled: glossary.enabled,
      ...(glossary.icon !== undefined ? { icon: glossary.icon } : {}),
      ...(glossary.shortDefinition !== undefined
        ? { shortDefinition: glossary.shortDefinition }
        : {}),
      ...(glossary.url !== undefined ? { url: glossary.url } : {}),
    };
  }
  return Object.keys(next).length > 0 ? next : null;
};

export const normalizeSymmetricEdge = (
  sourceMemoryId: string,
  targetMemoryId: string,
  relation: UserMemoryEdgeRelation,
): [string, string] => {
  if (relation === 'distinct_from' && sourceMemoryId > targetMemoryId) {
    return [targetMemoryId, sourceMemoryId];
  }
  return [sourceMemoryId, targetMemoryId];
};

/** Scope guard for reading entities. `publicOnly` strictly limits to shared workspace rows. */
export const buildReadScopeWhere = (
  ctx: Pick<EntityScopeContext, 'userId' | 'workspaceId'>,
  options?: { publicOnly?: boolean; scope?: UserMemoryEntityScope },
): SQL => {
  const scope = options?.scope ?? 'all';

  if (options?.publicOnly) {
    if (!ctx.workspaceId) return sql`FALSE`;
    return and(
      eq(userMemoriesEntities.workspaceId, ctx.workspaceId),
      eq(userMemoriesEntities.visibility, 'public'),
    ) as SQL;
  }

  const personalCond = and(
    isNull(userMemoriesEntities.workspaceId),
    eq(userMemoriesEntities.userId, ctx.userId),
  ) as SQL;

  if (!ctx.workspaceId || scope === 'personal') return personalCond;

  const workspaceCond = and(
    eq(userMemoriesEntities.workspaceId, ctx.workspaceId),
    or(eq(userMemoriesEntities.visibility, 'public'), eq(userMemoriesEntities.userId, ctx.userId)),
  ) as SQL;

  if (scope === 'workspace') return workspaceCond;
  return or(workspaceCond, personalCond) as SQL;
};

export const buildLiveParentWhere = (): SQL =>
  or(isNull(userMemoriesEntities.userMemoryId), notTrashed(userMemories.isDeleted)) as SQL;

export const buildStateWhere = (
  states?: UserMemoryState[],
  includeSuperseded = false,
): SQL | undefined => {
  if (states && states.length > 0) {
    const cond = inArray(userMemories.state, states);
    return states.includes('active') ? (or(isNull(userMemories.state), cond) as SQL) : cond;
  }
  if (includeSuperseded) return undefined;
  return or(
    isNull(userMemories.state),
    inArray(userMemories.state, ['active', 'hypothesis']),
  ) as SQL;
};

export const buildGlossaryWhere = (
  glossaryOnly?: boolean,
  autoMatchOnly?: boolean,
): SQL | undefined => {
  const clauses: SQL[] = [];
  if (glossaryOnly || autoMatchOnly) {
    clauses.push(sql`(${userMemoriesEntities.metadata}->'glossary'->>'enabled')::boolean IS TRUE`);
  }
  if (autoMatchOnly) {
    clauses.push(
      sql`(${userMemoriesEntities.metadata}->'glossary'->>'autoMatch')::boolean IS TRUE`,
    );
  }
  if (clauses.length === 0) return undefined;
  return clauses.length === 1 ? clauses[0] : (and(...clauses) as SQL);
};

export const hydrateEntitySummaries = async (
  db: LobeChatDatabase,
  rows: EntityRowWithParent[],
): Promise<UserMemoryEntitySummary[]> => {
  if (rows.length === 0) return [];

  const entityIds = rows.map((r) => r.id);
  const memoryIds = rows.map((r) => r.userMemoryId).filter((id): id is string => Boolean(id));

  const [nameRows, edgeCountRows] = await Promise.all([
    db
      .select({
        entityId: userMemoriesEntityNames.entityId,
        id: userMemoriesEntityNames.id,
        kind: userMemoriesEntityNames.kind,
        name: userMemoriesEntityNames.name,
        normalized: userMemoriesEntityNames.normalized,
        sourceMemoryId: userMemoriesEntityNames.sourceMemoryId,
      })
      .from(userMemoriesEntityNames)
      .where(inArray(userMemoriesEntityNames.entityId, entityIds)),
    memoryIds.length > 0
      ? db
          .select({
            sourceMemoryId: userMemoriesEdges.sourceMemoryId,
            targetMemoryId: userMemoriesEdges.targetMemoryId,
          })
          .from(userMemoriesEdges)
          .where(
            or(
              inArray(userMemoriesEdges.sourceMemoryId, memoryIds),
              inArray(userMemoriesEdges.targetMemoryId, memoryIds),
            ),
          )
      : Promise.resolve([]),
  ]);

  const namesByEntity = new Map<string, UserMemoryEntityNameItem[]>();
  for (const row of nameRows) {
    const list = namesByEntity.get(row.entityId) ?? [];
    list.push({
      id: row.id,
      kind: row.kind,
      name: row.name,
      normalized: row.normalized,
      sourceMemoryId: row.sourceMemoryId,
    });
    namesByEntity.set(row.entityId, list);
  }

  const memoryIdSet = new Set(memoryIds);
  const edgeCountByMemory = new Map<string, number>();
  for (const edge of edgeCountRows) {
    if (memoryIdSet.has(edge.sourceMemoryId)) {
      edgeCountByMemory.set(
        edge.sourceMemoryId,
        (edgeCountByMemory.get(edge.sourceMemoryId) ?? 0) + 1,
      );
    }
    if (edge.targetMemoryId !== edge.sourceMemoryId && memoryIdSet.has(edge.targetMemoryId)) {
      edgeCountByMemory.set(
        edge.targetMemoryId,
        (edgeCountByMemory.get(edge.targetMemoryId) ?? 0) + 1,
      );
    }
  }

  return rows.map((row) => ({
    agentId: row.agentId,
    aiGenerated: !row.userLocked,
    createdAt: row.createdAt,
    description: row.description,
    edgeCount: row.userMemoryId ? (edgeCountByMemory.get(row.userMemoryId) ?? 0) : 0,
    glossary: readGlossaryMeta(row.metadata),
    id: row.id,
    isSelf: row.isSelf,
    name: row.name,
    names: namesByEntity.get(row.id) ?? [],
    parentEntityId: row.parentEntityId,
    projectId: row.projectId,
    relationship: row.relationship,
    role: row.role,
    state: row.state ?? 'active',
    type: row.type,
    updatedAt: row.updatedAt,
    userId: row.userId,
    userLocked: Boolean(row.userLocked),
    userMemoryId: row.userMemoryId,
    visibility: row.visibility,
    workspaceId: row.workspaceId,
  }));
};

export const logEntityOperation = async (
  tx: LobeChatDatabase,
  userId: string,
  params: {
    actor: UserMemoryOperationActor;
    after?: Record<string, unknown> | null;
    before?: Record<string, unknown> | null;
    op: UserMemoryOperationType;
    reason?: string;
    targets: Record<string, string | string[]>;
    workspaceId: string | null;
  },
) => {
  await tx.insert(userMemoriesOperations).values({
    actor: params.actor,
    after: params.after ?? null,
    before: params.before ?? null,
    gate: params.actor === 'user' ? 'user' : 'auto',
    op: params.op,
    reason: params.reason ?? null,
    resolvedAt: new Date(),
    state: 'applied',
    targets: params.targets,
    userId,
    workspaceId: params.workspaceId,
  });
};

export const loadWritableEntity = async (
  tx: LobeChatDatabase,
  ctx: Pick<EntityScopeContext, 'userId' | 'workspaceId'>,
  id: string,
): Promise<EntityRowWithParent> => {
  const [row] = await tx
    .select(ENTITY_SELECT)
    .from(userMemoriesEntities)
    .leftJoin(userMemories, eq(userMemories.id, userMemoriesEntities.userMemoryId))
    .where(
      and(
        eq(userMemoriesEntities.id, id),
        buildReadScopeWhere(ctx, { scope: 'all' }),
        buildLiveParentWhere(),
      ),
    )
    .limit(1);

  if (!row) {
    throw new UserMemoryEntityError('NOT_FOUND', `Entity "${id}" was not found`);
  }
  return row;
};

export const assertNoParentCycle = async (
  tx: LobeChatDatabase,
  ctx: Pick<EntityScopeContext, 'userId' | 'workspaceId'>,
  entityId: string | null,
  parentEntityId: string,
) => {
  if (entityId && parentEntityId === entityId) {
    throw new UserMemoryEntityError('INVALID_INPUT', 'An entity cannot be its own parent');
  }

  const visited = new Set<string>(entityId ? [entityId] : []);
  let cursor: string | null = parentEntityId;
  for (let depth = 0; depth < 32 && cursor; depth += 1) {
    if (visited.has(cursor)) {
      throw new UserMemoryEntityError('INVALID_INPUT', 'Parent relationship would create a cycle');
    }
    visited.add(cursor);

    const [parentRow] = await tx
      .select({
        id: userMemoriesEntities.id,
        parentEntityId: userMemoriesEntities.parentEntityId,
      })
      .from(userMemoriesEntities)
      .leftJoin(userMemories, eq(userMemories.id, userMemoriesEntities.userMemoryId))
      .where(
        and(
          eq(userMemoriesEntities.id, cursor),
          buildReadScopeWhere(ctx, { scope: 'all' }),
          buildLiveParentWhere(),
        ),
      )
      .limit(1);

    if (!parentRow) {
      if (depth === 0) {
        throw new UserMemoryEntityError(
          'NOT_FOUND',
          `Parent entity "${parentEntityId}" was not found`,
        );
      }
      break;
    }
    cursor = parentRow.parentEntityId;
  }
};
