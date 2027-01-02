import type {
  ListUserMemoryEntitiesParams,
  ListUserMemoryEntitiesResult,
  ResolvedUserMemoryEntityMatch,
  ResolveUserMemoryEntityNamesParams,
  SuggestUserMemoryEntitiesParams,
  UserMemoryEntitySuggestion,
  UserMemoryEntitySummary,
  UserMemoryState,
} from '@lobechat/types';
import { and, desc, eq, ilike, inArray, or, type SQL, sql } from 'drizzle-orm';

import { userMemories, userMemoriesEntities, userMemoriesEntityNames } from '../../../schemas';
import {
  buildGlossaryWhere,
  buildLiveParentWhere,
  buildReadScopeWhere,
  buildStateWhere,
  ENTITY_SELECT,
  type EntityScopeContext,
  escapeLike,
  hydrateEntitySummaries,
  normalizeEntityName,
} from './helpers';

const DEFAULT_LIST_LIMIT = 100;
const MAX_LIST_LIMIT = 500;
const DEFAULT_SUGGEST_LIMIT = 20;
const MAX_SUGGEST_LIMIT = 50;

export const listEntities = async (
  ctx: EntityScopeContext,
  params: ListUserMemoryEntitiesParams = {},
): Promise<ListUserMemoryEntitiesResult> => {
  const limit = Math.min(Math.max(params.limit ?? DEFAULT_LIST_LIMIT, 1), MAX_LIST_LIMIT);
  const offset = Math.max(params.offset ?? 0, 0);

  const conditions: SQL[] = [
    buildReadScopeWhere(ctx, { publicOnly: params.publicOnly, scope: params.scope }),
    buildLiveParentWhere(),
  ];

  const stateCond = buildStateWhere(params.states, params.includeSuperseded);
  if (stateCond) conditions.push(stateCond);

  if (params.types && params.types.length > 0) {
    conditions.push(inArray(userMemoriesEntities.type, params.types));
  }

  const glossaryCond = buildGlossaryWhere(params.glossaryOnly, params.autoMatchOnly);
  if (glossaryCond) conditions.push(glossaryCond);

  if (params.aiGeneratedOnly) {
    conditions.push(sql`COALESCE(${userMemories.userLocked}, FALSE) IS FALSE`);
  }

  const trimmedQuery = params.query?.trim();
  if (trimmedQuery) {
    const pattern = `%${escapeLike(trimmedQuery)}%`;
    const normalizedPattern = `%${escapeLike(normalizeEntityName(trimmedQuery))}%`;

    const matchedByName = ctx.db
      .select({ entityId: userMemoriesEntityNames.entityId })
      .from(userMemoriesEntityNames)
      .where(
        or(
          ilike(userMemoriesEntityNames.name, pattern),
          ilike(userMemoriesEntityNames.normalized, normalizedPattern),
        ),
      );

    conditions.push(
      or(
        ilike(userMemoriesEntities.name, pattern),
        ilike(userMemoriesEntities.description, pattern),
        sql`${userMemoriesEntities.metadata}->'glossary'->>'shortDefinition' ILIKE ${pattern}`,
        inArray(userMemoriesEntities.id, matchedByName),
      ) as SQL,
    );
  }

  const whereClause = and(...conditions);

  const [rows, countResult] = await Promise.all([
    ctx.db
      .select(ENTITY_SELECT)
      .from(userMemoriesEntities)
      .leftJoin(userMemories, eq(userMemories.id, userMemoriesEntities.userMemoryId))
      .where(whereClause)
      .orderBy(desc(userMemoriesEntities.updatedAt), userMemoriesEntities.name)
      .limit(limit)
      .offset(offset),
    ctx.db
      .select({ count: sql<number>`count(*)::int` })
      .from(userMemoriesEntities)
      .leftJoin(userMemories, eq(userMemories.id, userMemoriesEntities.userMemoryId))
      .where(whereClause),
  ]);

  const items = await hydrateEntitySummaries(ctx.db, rows);
  return { items, total: countResult[0]?.count ?? 0 };
};

export const suggestEntities = async (
  ctx: EntityScopeContext,
  params: SuggestUserMemoryEntitiesParams,
): Promise<UserMemoryEntitySuggestion[]> => {
  const limit = Math.min(Math.max(params.limit ?? DEFAULT_SUGGEST_LIMIT, 1), MAX_SUGGEST_LIMIT);
  const trimmed = params.query.trim();
  const normalizedQuery = normalizeEntityName(trimmed);
  const states: UserMemoryState[] = params.includeHypothesis
    ? ['active', 'hypothesis']
    : ['active'];

  const baseConditions: SQL[] = [
    buildReadScopeWhere(ctx, { publicOnly: params.publicOnly, scope: 'all' }),
    buildLiveParentWhere(),
  ];
  const stateCond = buildStateWhere(states);
  if (stateCond) baseConditions.push(stateCond);
  const glossaryCond = buildGlossaryWhere(params.glossaryOnly);
  if (glossaryCond) baseConditions.push(glossaryCond);

  if (normalizedQuery) {
    const pattern = `%${escapeLike(trimmed)}%`;
    const normPattern = `%${escapeLike(normalizedQuery)}%`;
    const aliasMatches = ctx.db
      .select({ entityId: userMemoriesEntityNames.entityId })
      .from(userMemoriesEntityNames)
      .where(
        or(
          ilike(userMemoriesEntityNames.name, pattern),
          ilike(userMemoriesEntityNames.normalized, normPattern),
        ),
      );

    baseConditions.push(
      or(
        ilike(userMemoriesEntities.name, pattern),
        inArray(userMemoriesEntities.id, aliasMatches),
      ) as SQL,
    );
  }

  const rows = await ctx.db
    .select(ENTITY_SELECT)
    .from(userMemoriesEntities)
    .leftJoin(userMemories, eq(userMemories.id, userMemoriesEntities.userMemoryId))
    .where(and(...baseConditions))
    .orderBy(desc(userMemoriesEntities.updatedAt))
    .limit(limit * 2);

  const summaries = await hydrateEntitySummaries(ctx.db, rows);

  const scored = summaries.map((entity) => {
    const canonicalNorm = normalizeEntityName(entity.name);
    let matchedBy: UserMemoryEntitySuggestion['matchedBy'] = 'canonical';
    let matchedText = entity.name;
    let rank = 50;

    if (!normalizedQuery) {
      rank = entity.glossary?.enabled ? 10 : 20;
    } else if (canonicalNorm === normalizedQuery) {
      rank = 0;
    } else if (canonicalNorm.startsWith(normalizedQuery)) {
      rank = 5;
    } else {
      const exactAlias = entity.names.find((n) => n.normalized === normalizedQuery);
      if (exactAlias) {
        matchedBy = exactAlias.kind;
        matchedText = exactAlias.name;
        rank = exactAlias.kind === 'wrong' ? 18 : 8;
      } else if (canonicalNorm.includes(normalizedQuery)) {
        rank = 15;
      } else {
        const partialAlias = entity.names.find((n) => n.normalized.includes(normalizedQuery));
        if (partialAlias) {
          matchedBy = partialAlias.kind;
          matchedText = partialAlias.name;
          rank = partialAlias.kind === 'wrong' ? 35 : 22;
        }
      }
    }

    if (entity.workspaceId && entity.visibility === 'public') rank -= 1;
    if (entity.state === 'hypothesis') rank += 4;

    return { entity, matchedBy, matchedText, rank };
  });

  scored.sort((a, b) => a.rank - b.rank || a.entity.name.localeCompare(b.entity.name));

  return scored.slice(0, limit).map(({ entity, matchedBy, matchedText }) => ({
    entity,
    matchedBy,
    matchedText,
  }));
};

export const resolveEntityNames = async (
  ctx: EntityScopeContext,
  params: ResolveUserMemoryEntityNamesParams,
): Promise<ResolvedUserMemoryEntityMatch[]> => {
  const inputs = params.names.map((raw) => ({
    input: raw,
    normalized: normalizeEntityName(raw),
  }));
  const uniqueNormalized = [...new Set(inputs.map((i) => i.normalized).filter(Boolean))];
  if (uniqueNormalized.length === 0) {
    return inputs.map(({ input, normalized }) => ({
      entities: [],
      input,
      normalized,
      status: 'not_found',
    }));
  }

  const states: UserMemoryState[] = params.includeHypothesis
    ? ['active', 'hypothesis']
    : ['active'];

  const aliasRows = await ctx.db
    .select({
      entityId: userMemoriesEntityNames.entityId,
      kind: userMemoriesEntityNames.kind,
      normalized: userMemoriesEntityNames.normalized,
    })
    .from(userMemoriesEntityNames)
    .where(inArray(userMemoriesEntityNames.normalized, uniqueNormalized));

  const aliasEntityIds = [...new Set(aliasRows.map((r) => r.entityId))];
  const whitespacePattern = String.raw`\s+`;
  const normalizedCanonicalExpr = sql<string>`lower(regexp_replace(btrim(${userMemoriesEntities.name}), ${whitespacePattern}, ' ', 'g'))`;
  const matchClause =
    aliasEntityIds.length > 0
      ? (or(
          inArray(normalizedCanonicalExpr, uniqueNormalized),
          inArray(userMemoriesEntities.id, aliasEntityIds),
        ) as SQL)
      : inArray(normalizedCanonicalExpr, uniqueNormalized);

  const conditions: SQL[] = [
    buildReadScopeWhere(ctx, { publicOnly: params.publicOnly, scope: 'all' }),
    buildLiveParentWhere(),
    matchClause,
  ];
  const stateCond = buildStateWhere(states);
  if (stateCond) conditions.push(stateCond);

  const rows = await ctx.db
    .select(ENTITY_SELECT)
    .from(userMemoriesEntities)
    .leftJoin(userMemories, eq(userMemories.id, userMemoriesEntities.userMemoryId))
    .where(and(...conditions));

  const summaries = await hydrateEntitySummaries(ctx.db, rows);
  const byId = new Map(summaries.map((s) => [s.id, s]));
  const validHits = new Map<string, Map<string, UserMemoryEntitySummary>>();
  const wrongHits = new Map<string, Map<string, UserMemoryEntitySummary>>();

  const addHit = (
    bucket: Map<string, Map<string, UserMemoryEntitySummary>>,
    key: string,
    entity: UserMemoryEntitySummary,
  ) => {
    let map = bucket.get(key);
    if (!map) {
      map = new Map();
      bucket.set(key, map);
    }
    map.set(entity.id, entity);
  };

  for (const entity of summaries) {
    const canonicalNorm = normalizeEntityName(entity.name);
    if (uniqueNormalized.includes(canonicalNorm)) {
      addHit(validHits, canonicalNorm, entity);
    }
  }

  for (const row of aliasRows) {
    const entity = byId.get(row.entityId);
    if (!entity) continue;
    addHit(row.kind === 'wrong' ? wrongHits : validHits, row.normalized, entity);
  }

  const sortEntities = (list: UserMemoryEntitySummary[]) =>
    list.sort((a, b) => {
      const aScore = (a.visibility === 'public' ? 0 : 2) + (a.state === 'active' ? 0 : 1);
      const bScore = (b.visibility === 'public' ? 0 : 2) + (b.state === 'active' ? 0 : 1);
      return aScore - bScore || a.name.localeCompare(b.name);
    });

  return inputs.map(({ input, normalized }) => {
    if (!normalized) return { entities: [], input, normalized, status: 'not_found' };

    const valid = sortEntities([...(validHits.get(normalized)?.values() ?? [])]);
    if (valid.length === 1) return { entities: valid, input, normalized, status: 'resolved' };
    if (valid.length > 1) return { entities: valid, input, normalized, status: 'ambiguous' };

    const wrong = sortEntities([...(wrongHits.get(normalized)?.values() ?? [])]);
    if (wrong.length > 0) return { entities: wrong, input, normalized, status: 'wrong_name' };

    return { entities: [], input, normalized, status: 'not_found' };
  });
};
