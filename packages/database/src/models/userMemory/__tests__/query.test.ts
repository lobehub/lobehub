// @vitest-environment node
import { LayersEnum, RelationshipEnum, UserMemoryContextObjectType } from '@lobechat/types';
import { eq } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import {
  userMemories,
  userMemoriesActivities,
  userMemoriesContexts,
  userMemoriesIdentities,
  userMemoriesPreferences,
  users,
} from '../../../schemas';
import type { LobeChatDatabase } from '../../../type';
import { UserMemoryModel } from '../model';
import type { LayerBaseMemorySignals } from '../query';
import { buildBm25MatchCondition, scoreHybridCandidates } from '../query';

const userId = 'memory-query-test-user';

const serverDB: LobeChatDatabase = await getTestDB();

let memoryModel: UserMemoryModel;

beforeEach(async () => {
  await serverDB.delete(userMemoriesActivities);
  await serverDB.delete(userMemoriesContexts);
  await serverDB.delete(userMemories);
  await serverDB.delete(users);

  await serverDB.insert(users).values([{ id: userId }]);
  memoryModel = new UserMemoryModel(serverDB, userId);
});

const createActivityPair = async (opts: {
  capturedAt?: Date;
  memoryTags?: string[];
  narrative?: string;
  tags?: string[];
  title?: string;
}) => {
  const [memory] = await serverDB
    .insert(userMemories)
    .values({
      details: 'activity details',
      capturedAt: opts.capturedAt,
      lastAccessedAt: new Date(),
      memoryLayer: 'activity',
      memoryType: 'activity',
      summary: 'activity summary',
      tags: opts.memoryTags ?? opts.tags,
      title: opts.title ?? 'Activity memory',
      userId,
    })
    .returning();

  const [activity] = await serverDB
    .insert(userMemoriesActivities)
    .values({
      capturedAt: opts.capturedAt,
      narrative: opts.narrative ?? 'did a thing',
      status: 'completed',
      tags: opts.tags,
      type: 'task',
      userId,
      userMemoryId: memory.id,
    })
    .returning();

  return { activity, memory };
};

const createContextPair = async (opts: {
  currentStatus?: string;
  description?: string;
  memoryTags?: string[];
  tags?: string[];
  title?: string;
}) => {
  const [memory] = await serverDB
    .insert(userMemories)
    .values({
      details: 'context details',
      lastAccessedAt: new Date(),
      memoryLayer: 'context',
      memoryType: 'context',
      summary: 'context summary',
      tags: opts.memoryTags ?? opts.tags,
      title: opts.title ?? 'Context memory',
      userId,
    })
    .returning();

  const [context] = await serverDB
    .insert(userMemoriesContexts)
    .values({
      associatedObjects: [{ name: 'Linear', type: UserMemoryContextObjectType.Application }],
      currentStatus: opts.currentStatus,
      description: opts.description ?? 'A context description',
      tags: opts.tags,
      title: opts.title ?? 'Atlas context',
      type: 'project',
      userId,
      userMemoryIds: [memory.id],
    })
    .returning();

  return { context, memory };
};

const createPreferencePair = async (opts: {
  conclusionDirectives?: string;
  createdAt?: Date;
  memoryTags?: string[];
  suggestions?: string;
  tags?: string[];
  title?: string;
  type?: string;
}) => {
  const [memory] = await serverDB
    .insert(userMemories)
    .values({
      details: 'preference details',
      lastAccessedAt: new Date(),
      memoryLayer: 'preference',
      memoryType: 'preference',
      summary: 'preference summary',
      tags: opts.memoryTags ?? opts.tags,
      title: opts.title ?? 'Preference memory',
      userId,
    })
    .returning();

  const [preference] = await serverDB
    .insert(userMemoriesPreferences)
    .values({
      conclusionDirectives: opts.conclusionDirectives ?? 'Prefer typed APIs',
      createdAt: opts.createdAt,
      suggestions: opts.suggestions ?? 'Add more integration tests',
      tags: opts.tags,
      type: opts.type ?? 'coding-style',
      userId,
      userMemoryId: memory.id,
    })
    .returning();

  return { memory, preference };
};

const createIdentityPair = async (opts: {
  capturedAt?: Date;
  description?: string;
  episodicDate?: Date;
  memoryTags?: string[];
  relationship?: RelationshipEnum;
  role?: string;
  tags?: string[];
  title?: string;
  type?: 'demographic' | 'personal' | 'professional';
}) => {
  const [memory] = await serverDB
    .insert(userMemories)
    .values({
      details: 'identity details',
      lastAccessedAt: new Date(),
      memoryLayer: 'identity',
      memoryType: 'identity',
      summary: 'identity summary',
      tags: opts.memoryTags ?? opts.tags,
      title: opts.title ?? 'Identity memory',
      userId,
    })
    .returning();

  const [identity] = await serverDB
    .insert(userMemoriesIdentities)
    .values({
      capturedAt: opts.capturedAt,
      description: opts.description ?? 'Identity description',
      episodicDate: opts.episodicDate,
      relationship: opts.relationship ?? RelationshipEnum.Self,
      role: opts.role ?? 'Engineer',
      tags: opts.tags,
      type: opts.type ?? 'personal',
      userId,
      userMemoryId: memory.id,
    })
    .returning();

  return { identity, memory };
};

describe('user memory query layer', () => {
  describe('queryTaxonomyOptions', () => {
    it('merges repeated labels across layers', async () => {
      await createActivityPair({ tags: ['shared-label'] });
      await createContextPair({ tags: ['shared-label'] });

      const result = await memoryModel.queryTaxonomyOptions({
        include: ['labels'],
        limit: 10,
      });

      expect(result.labels).toContainEqual({
        count: 2,
        layers: [LayersEnum.Activity, LayersEnum.Context],
        value: 'shared-label',
      });
    });

    it('escapes wildcard characters in taxonomy q filters', async () => {
      await createActivityPair({ memoryTags: ['100% ready'], tags: ['alpha'] });
      await createActivityPair({ memoryTags: ['plain'], tags: ['beta'] });

      const result = await memoryModel.queryTaxonomyOptions({
        include: ['tags'],
        limit: 10,
        q: '%',
      });

      expect(result.tags).toEqual([
        {
          count: 1,
          layers: undefined,
          value: '100% ready',
        },
      ]);
    });
  });

  describe('scoreHybridCandidates', () => {
    it('boosts semantically-related candidates with temporal and cluster affinity', () => {
      const seedTime = new Date('2026-03-20T10:00:00.000Z').getTime();
      const baseSignals = new Map<string, LayerBaseMemorySignals>([
        [
          'seed',
          {
            categories: ['project'],
            memoryIds: ['memory-seed'],
            tags: ['atlas', 'roadmap'],
            times: [seedTime],
          },
        ],
        [
          'boosted',
          {
            categories: ['project'],
            memoryIds: ['memory-boosted'],
            tags: ['atlas', 'dependency'],
            times: [seedTime + 1000 * 60 * 60],
          },
        ],
        [
          'weak',
          {
            categories: ['personal'],
            memoryIds: ['memory-weak'],
            tags: ['shopping'],
            times: [seedTime + 1000 * 60 * 60 * 24 * 14],
          },
        ],
      ]);
      const lexicalSeed = {
        capturedAt: new Date(seedTime),
        id: 'seed',
        narrative: 'Project Atlas kickoff roadmap review',
        tags: ['atlas', 'roadmap'],
      };
      const boosted = {
        capturedAt: new Date(seedTime + 1000 * 60 * 60),
        id: 'boosted',
        narrative: 'Atlas dependency review',
        tags: ['atlas', 'dependency'],
      };
      const weak = {
        capturedAt: new Date(seedTime + 1000 * 60 * 60 * 24 * 14),
        id: 'weak',
        narrative: 'Weekend grocery shopping',
        tags: ['shopping'],
      };

      const result = scoreHybridCandidates({
        baseSignals,
        items: [lexicalSeed, boosted, weak],
        lexicalLists: [[lexicalSeed]],
        queries: ['atlas roadmap'],
        queryParams: {
          queries: ['atlas roadmap'],
          timeRange: {
            end: new Date(seedTime + 1000 * 60 * 60 * 24),
            field: 'capturedAt',
            start: new Date(seedTime - 1000 * 60 * 60),
          },
        },
        semanticLists: [[weak, boosted]],
      });

      const boostedScore = result.find((item) => item.item.id === 'boosted')?.score;
      const weakScore = result.find((item) => item.item.id === 'weak')?.score;

      expect(boostedScore?.clusterBoost).toBeGreaterThan(weakScore?.clusterBoost ?? 0);
      expect(boostedScore?.tagAffinity).toBeGreaterThan(weakScore?.tagAffinity ?? 0);
      expect(boostedScore?.temporal).toBeGreaterThan(weakScore?.temporal ?? 0);
      expect(boostedScore?.final).toBeGreaterThan(weakScore?.final ?? 0);
    });
  });

  describe('searchMemory', () => {
    it('uses external candidates only for the lexical leg and rechecks PostgreSQL rows', async () => {
      const { activity } = await createActivityPair({ title: 'External lexical activity' });
      const ftsSearchCandidates = vi.fn().mockResolvedValue({
        candidates: [
          { id: 'deleted-activity', score: 10 },
          { id: activity.id, score: 8 },
        ],
        total: 2,
      });
      const model = new UserMemoryModel(serverDB, userId, {
        ftsSearchCandidateEnabled: true,
        ftsSearchCandidates,
      });

      const result = await model.searchMemory({
        layers: [LayersEnum.Activity],
        queries: ['external candidate'],
        status: ['completed'],
        topK: { activities: 5, contexts: 0, identities: 0, preferences: 0 },
      });

      expect(result.activities.map(({ id }) => id)).toEqual([activity.id]);
      expect(ftsSearchCandidates).toHaveBeenCalledWith({
        entity: 'memoryActivities',
        filters: { memoryStatus: ['completed'] },
        pagination: { limit: 15 },
        query: {
          fields: [
            'parent_title',
            'parent_summary',
            'parent_details',
            'narrative',
            'notes',
            'feedback',
          ],
          text: 'external candidate',
        },
      });
    });

    it('requires all requested tags to match during lexical filter-only search', async () => {
      const { activity: exactMatch } = await createActivityPair({
        memoryTags: ['atlas', 'urgent'],
        tags: ['atlas', 'urgent'],
        title: 'Atlas urgent task',
      });
      await createActivityPair({
        memoryTags: ['atlas'],
        tags: ['atlas'],
        title: 'Atlas general task',
      });

      const result = await memoryModel.searchMemory({
        layers: [LayersEnum.Activity],
        tags: ['atlas', 'urgent'],
        topK: { activities: 5, contexts: 0, identities: 0, preferences: 0 },
      });

      expect(result.activities.map((item) => item.id)).toEqual([exactMatch.id]);
    });

    it('applies context status during lexical filter-only search', async () => {
      const { context: active } = await createContextPair({ currentStatus: 'active' });
      await createContextPair({ currentStatus: 'archived' });

      const result = await memoryModel.searchMemory({
        layers: [LayersEnum.Context],
        status: ['active'],
        topK: { activities: 0, contexts: 5, identities: 0, preferences: 0 },
      });

      expect(result.contexts.map((item) => item.id)).toEqual([active.id]);
    });

    it('does not execute retrieval for layers with topK set to zero', async () => {
      const queryModel = Reflect.get(memoryModel, 'queryModel') as {
        searchHybridActivities: (...args: unknown[]) => Promise<unknown[]>;
        searchHybridContexts: (...args: unknown[]) => Promise<unknown[]>;
      };
      const activitySpy = vi.spyOn(queryModel, 'searchHybridActivities').mockResolvedValue([]);
      const contextSpy = vi.spyOn(queryModel, 'searchHybridContexts').mockResolvedValue([]);

      await memoryModel.searchMemory({
        layers: [LayersEnum.Activity, LayersEnum.Context],
        queries: ['atlas roadmap'],
        topK: { activities: 1, contexts: 0, identities: 0, preferences: 0 },
      });

      expect(activitySpy).toHaveBeenCalledOnce();
      expect(contextSpy).not.toHaveBeenCalled();
    });

    it('runs one lexical retrieval per query and one semantic retrieval per layer', async () => {
      const queryModel = Reflect.get(memoryModel, 'queryModel') as {
        searchActivitiesLexical: (...args: unknown[]) => Promise<unknown[]>;
        searchActivitiesSemantic: (...args: unknown[]) => Promise<unknown[]>;
      };
      const lexicalSpy = vi.spyOn(queryModel, 'searchActivitiesLexical').mockResolvedValue([]);
      const semanticSpy = vi.spyOn(queryModel, 'searchActivitiesSemantic').mockResolvedValue([]);

      await memoryModel.searchMemory(
        {
          layers: [LayersEnum.Activity],
          queries: ['atlas roadmap', 'dependency review', 'migration plan'],
          topK: { activities: 2, contexts: 0, identities: 0, preferences: 0 },
        },
        [
          [0.1, 0.2, 0.3],
          [0.4, 0.5, 0.6],
          [0.7, 0.8, 0.9],
        ],
      );

      expect(lexicalSpy).toHaveBeenCalledTimes(3);
      expect(lexicalSpy.mock.calls.map(([query]) => query)).toEqual([
        'atlas roadmap',
        'dependency review',
        'migration plan',
      ]);
      expect(semanticSpy).toHaveBeenCalledOnce();
    });

    it('returns one evidence hit per dossier unless the question is about a period', async () => {
      const queryModel = Reflect.get(memoryModel, 'queryModel') as {
        searchHybridActivities: (...args: unknown[]) => Promise<unknown[]>;
      };
      const hit = (id: string, dossierId: string | null, final: number) => ({
        item: { dossierId, id },
        score: { final },
      });
      vi.spyOn(queryModel, 'searchHybridActivities').mockImplementation(async () => [
        hit('older', 'dossier-1', 0.6),
        hit('best', 'dossier-1', 0.9),
        hit('other-matter', 'dossier-2', 0.5),
        hit('standalone-a', null, 0.4),
        hit('standalone-b', null, 0.3),
      ]);
      const params = {
        layers: [LayersEnum.Activity],
        queries: ['scheduler'],
        topK: { activities: 5, contexts: 0, identities: 0, preferences: 0 },
      };

      const result = await memoryModel.searchMemory(params, []);
      expect(result.activities.map(({ id }) => id)).toEqual([
        'best',
        'other-matter',
        'standalone-a',
        'standalone-b',
      ]);
      expect(result.meta.layers.activities).toMatchObject({ hasMore: false, total: 4 });

      const inPeriod = await memoryModel.searchMemory(
        { ...params, timeRange: { start: new Date('2026-05-01') } },
        [],
      );
      expect(inPeriod.activities).toHaveLength(5);
    });

    it('caps the lexical retrievals per layer at five queries', async () => {
      const queryModel = Reflect.get(memoryModel, 'queryModel') as {
        searchActivitiesLexical: (...args: unknown[]) => Promise<unknown[]>;
      };
      const lexicalSpy = vi.spyOn(queryModel, 'searchActivitiesLexical').mockResolvedValue([]);

      await memoryModel.searchMemory(
        {
          layers: [LayersEnum.Activity],
          queries: Array.from({ length: 8 }, (_, index) => `query ${index}`),
          topK: { activities: 2, contexts: 0, identities: 0, preferences: 0 },
        },
        [[0.1, 0.2, 0.3]],
      );

      expect(lexicalSpy).toHaveBeenCalledTimes(5);
    });

    it('skips the lexical leg for long context when semantic retrieval is available', async () => {
      const ftsSearchCandidates = vi.fn().mockResolvedValue({ candidates: [], total: 0 });
      const model = new UserMemoryModel(serverDB, userId, {
        ftsSearchCandidateEnabled: true,
        ftsSearchCandidates,
      });
      const queryModel = Reflect.get(model, 'queryModel') as {
        searchActivitiesSemantic: (...args: unknown[]) => Promise<unknown[]>;
      };
      const semanticSpy = vi.spyOn(queryModel, 'searchActivitiesSemantic').mockResolvedValue([]);

      await model.searchMemory(
        {
          layers: [LayersEnum.Activity],
          queries: ['对话'.repeat(200)],
          topK: { activities: 2, contexts: 0, identities: 0, preferences: 0 },
        },
        [[0.1, 0.2, 0.3]],
      );

      expect(semanticSpy).toHaveBeenCalledOnce();
      expect(ftsSearchCandidates).not.toHaveBeenCalled();
    });

    it('deduplicates contexts before applying the lexical candidate limit', async () => {
      const { context: linkedContextOne, memory: linkedMemoryOne } = await createContextPair({
        description: 'Atlas roadmap and staffing',
        memoryTags: ['atlas'],
        tags: ['atlas'],
        title: 'Atlas staffing',
      });
      const { context: linkedContextTwo, memory: linkedMemoryTwo } = await createContextPair({
        description: 'Atlas roadmap and staffing duplicate link',
        memoryTags: ['atlas'],
        tags: ['atlas'],
        title: 'Atlas staffing duplicate',
      });
      const { context: duplicatedContext } = await createContextPair({
        description: 'Atlas roadmap and staffing canonical context',
        memoryTags: ['atlas'],
        tags: ['atlas'],
        title: 'Atlas canonical context',
      });
      await serverDB
        .update(userMemoriesContexts)
        .set({ userMemoryIds: [linkedMemoryOne.id, linkedMemoryTwo.id] })
        .where(eq(userMemoriesContexts.id, duplicatedContext.id));

      const { context: distinctContext } = await createContextPair({
        description: 'Atlas dependency review',
        memoryTags: ['atlas'],
        tags: ['atlas'],
        title: 'Atlas dependency context',
      });

      // Rows inserted back to back can share a capturedAt; give them a strict recency order so the
      // limit always keeps the two newest contexts.
      const byRecency = [linkedContextOne, linkedContextTwo, duplicatedContext, distinctContext];
      for (const [index, context] of byRecency.entries()) {
        await serverDB
          .update(userMemoriesContexts)
          .set({ capturedAt: new Date(Date.UTC(2026, 0, 1, 0, index)) })
          .where(eq(userMemoriesContexts.id, context.id));
      }

      const result = await memoryModel.searchMemory({
        layers: [LayersEnum.Context],
        tags: ['atlas'],
        topK: { activities: 0, contexts: 2, identities: 0, preferences: 0 },
      });

      expect(result.contexts).toHaveLength(2);
      expect(new Set(result.contexts.map((item) => item.id))).toEqual(
        new Set([duplicatedContext.id, distinctContext.id]),
      );
    });

    it('returns lexical preference matches when filtering by type without semantic search', async () => {
      const { preference: expectedPreference } = await createPreferencePair({
        conclusionDirectives: 'Prefer strongly typed APIs',
        createdAt: new Date('2026-03-01T08:00:00.000Z'),
        memoryTags: ['typescript', 'quality'],
        suggestions: 'Add query regression coverage',
        tags: ['typescript', 'quality'],
        title: 'TypeScript preference',
        type: 'coding-style',
      });
      await createPreferencePair({
        conclusionDirectives: 'Keep product notes concise',
        createdAt: new Date('2026-03-02T08:00:00.000Z'),
        memoryTags: ['writing'],
        suggestions: 'Shorten changelog entries',
        tags: ['writing'],
        title: 'Writing preference',
        type: 'communication-style',
      });

      const result = await memoryModel.searchMemory({
        layers: [LayersEnum.Preference],
        tags: ['typescript', 'quality'],
        topK: { activities: 0, contexts: 0, identities: 0, preferences: 3 },
        types: ['coding-style'],
      });

      expect(result.preferences.map((item) => item.id)).toEqual([expectedPreference.id]);
    });

    it('returns lexical identity matches when filters use relationship and episodic date', async () => {
      const { identity: expectedIdentity } = await createIdentityPair({
        capturedAt: new Date('2026-03-20T10:00:00.000Z'),
        description: 'Primary project stakeholder for Atlas',
        episodicDate: new Date('2026-03-20T00:00:00.000Z'),
        memoryTags: ['atlas', 'stakeholder'],
        relationship: RelationshipEnum.Friend,
        role: 'Project sponsor',
        tags: ['atlas', 'stakeholder'],
        title: 'Atlas sponsor',
      });
      await createIdentityPair({
        capturedAt: new Date('2026-02-01T10:00:00.000Z'),
        description: 'Archived collaborator profile',
        episodicDate: new Date('2026-02-01T00:00:00.000Z'),
        memoryTags: ['legacy'],
        relationship: RelationshipEnum.Friend,
        role: 'Observer',
        tags: ['legacy'],
        title: 'Legacy observer',
      });

      const result = await memoryModel.searchMemory({
        layers: [LayersEnum.Identity],
        relationships: [RelationshipEnum.Friend],
        tags: ['atlas', 'stakeholder'],
        timeRange: {
          end: new Date('2026-03-21T00:00:00.000Z'),
          field: 'episodicDate',
          start: new Date('2026-03-19T00:00:00.000Z'),
        },
        topK: { activities: 0, contexts: 0, identities: 3, preferences: 0 },
        types: ['personal'],
      });

      expect(result.identities.map((item) => item.id)).toEqual([expectedIdentity.id]);
    });
  });
});

describe('buildBm25MatchCondition', () => {
  it('should build a ParadeDB boolean match query with field/value parameters', () => {
    const condition = buildBm25MatchCondition("I'm checking customers' needs AND OR NOT", [
      { fields: ['title', 'summary'], keyColumn: userMemories.id },
      { fields: ['description', 'role'], keyColumn: userMemoriesIdentities.id },
    ]);

    const dialect = new PgDialect();
    const built = dialect.sqlToQuery(condition!);

    expect(built.sql).toBe(
      '("user_memories"."id" @@@ paradedb.boolean(should => ARRAY[paradedb.match($1, $2, conjunction_mode => true), paradedb.match($3, $4, conjunction_mode => true)]) or "user_memories_identities"."id" @@@ paradedb.boolean(should => ARRAY[paradedb.match($5, $6, conjunction_mode => true), paradedb.match($7, $8, conjunction_mode => true)]))',
    );
    expect(built.params).toStrictEqual([
      'title',
      "I'm checking customers' needs",
      'summary',
      "I'm checking customers' needs",
      'description',
      "I'm checking customers' needs",
      'role',
      "I'm checking customers' needs",
    ]);
  });
});
