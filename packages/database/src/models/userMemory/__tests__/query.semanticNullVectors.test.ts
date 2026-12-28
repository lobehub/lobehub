// @vitest-environment node
import { LayersEnum, RelationshipEnum, TypesEnum } from '@lobechat/types';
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

const userId = 'memory-semantic-null-vector-user';
const serverDB: LobeChatDatabase = await getTestDB();

/** A unit vector along one axis, so the query matches exactly one stored row. */
const axis = (index: number) => Array.from({ length: 1024 }, (_, i) => (i === index ? 1 : 0));
const queryEmbedding = axis(0);

/**
 * Older memories without an embedding (extracted before vectors were written, or whose embedding
 * call failed). One more than the overfetch window of `topK: 2` (2 × 3).
 */
const LEGACY_ROWS = 7;

/**
 * The lexical leg finds nothing, as when Elasticsearch requires every term of all queries joined
 * together to appear in one field. Only the semantic leg can return the fresh memory.
 */
const createModel = () =>
  new UserMemoryModel(serverDB, userId, {
    ftsSearchCandidateEnabled: true,
    ftsSearchCandidates: vi.fn().mockResolvedValue({ candidates: [], total: 0 }),
  });

const insertBase = async (layer: string, title: string) => {
  const [memory] = await serverDB
    .insert(userMemories)
    .values({
      details: `${title} details`,
      lastAccessedAt: new Date(),
      memoryLayer: layer,
      memoryType: layer,
      summary: `${title} summary`,
      title,
      userId,
    })
    .returning();

  return memory;
};

const topK = (layer: 'activities' | 'contexts' | 'identities' | 'preferences') => ({
  activities: 0,
  contexts: 0,
  identities: 0,
  preferences: 0,
  [layer]: 2,
});

beforeEach(async () => {
  await serverDB.delete(userMemoriesActivities);
  await serverDB.delete(userMemoriesContexts);
  await serverDB.delete(userMemoriesIdentities);
  await serverDB.delete(userMemoriesPreferences);
  await serverDB.delete(userMemories);
  await serverDB.delete(users);
  await serverDB.insert(users).values([{ id: userId }]);
});

describe('semantic memory search with memories that have no embedding', () => {
  it('finds a context written moments ago through the memory tool', async () => {
    for (let index = 0; index < LEGACY_ROWS; index++) {
      const memory = await insertBase('context', `Legacy context ${index}`);
      await serverDB.insert(userMemoriesContexts).values({
        description: `Unrelated legacy project ${index}`,
        title: `Unrelated legacy project ${index}`,
        type: 'project',
        userId,
        userMemoryId: memory.id,
        userMemoryIds: [memory.id],
      });
    }

    const model = createModel();
    const { context } = await model.createContextMemory({
      context: {
        associatedObjects: [],
        associatedSubjects: [],
        currentStatus: 'ongoing',
        description: 'AI 公益培训网站项目的业务范围、受众分层与当前进展',
        descriptionVector: queryEmbedding,
        metadata: null,
        scoreImpact: null,
        scoreUrgency: null,
        tags: ['AI 公益培训网站'],
        title: 'AI 公益培训网站项目',
        type: 'project',
      },
      details: 'AI 公益培训网站项目 details',
      memoryCategory: 'project',
      memoryLayer: LayersEnum.Context,
      memoryType: TypesEnum.Context,
      summary: 'AI 公益培训网站项目',
      title: 'AI 公益培训网站项目',
    });

    const result = await model.searchMemory(
      {
        layers: [LayersEnum.Context],
        queries: ['AI 公益培训网站', '下沉市场 品牌命名 中英文谐音'],
        topK: topK('contexts'),
      },
      [queryEmbedding],
    );

    expect(result.contexts.map(({ id }) => id)).toContain(context.id);
  });

  it('ranks embedded activities ahead of activities without an embedding', async () => {
    let expectedId = '';
    for (let index = 0; index <= LEGACY_ROWS; index++) {
      const embedded = index === LEGACY_ROWS;
      const memory = await insertBase('activity', `Activity ${index}`);
      const [activity] = await serverDB
        .insert(userMemoriesActivities)
        .values({
          narrative: `Activity narrative ${index}`,
          narrativeVector: embedded ? queryEmbedding : null,
          status: 'completed',
          type: 'task',
          userId,
          userMemoryId: memory.id,
        })
        .returning();
      if (embedded) expectedId = activity.id;
    }

    const result = await createModel().searchMemory(
      { layers: [LayersEnum.Activity], queries: ['activity'], topK: topK('activities') },
      [queryEmbedding],
    );

    expect(result.activities.map(({ id }) => id)).toContain(expectedId);
  });

  it('ranks embedded preferences ahead of preferences without an embedding', async () => {
    let expectedId = '';
    for (let index = 0; index <= LEGACY_ROWS; index++) {
      const embedded = index === LEGACY_ROWS;
      const memory = await insertBase('preference', `Preference ${index}`);
      const [preference] = await serverDB
        .insert(userMemoriesPreferences)
        .values({
          conclusionDirectives: `Preference directive ${index}`,
          conclusionDirectivesVector: embedded ? queryEmbedding : null,
          type: 'coding-style',
          userId,
          userMemoryId: memory.id,
        })
        .returning();
      if (embedded) expectedId = preference.id;
    }

    const result = await createModel().searchMemory(
      { layers: [LayersEnum.Preference], queries: ['preference'], topK: topK('preferences') },
      [queryEmbedding],
    );

    expect(result.preferences.map(({ id }) => id)).toContain(expectedId);
  });

  it('ranks embedded identities ahead of identities without an embedding', async () => {
    let expectedId = '';
    for (let index = 0; index <= LEGACY_ROWS; index++) {
      const embedded = index === LEGACY_ROWS;
      const memory = await insertBase('identity', `Identity ${index}`);
      const [identity] = await serverDB
        .insert(userMemoriesIdentities)
        .values({
          description: `Identity description ${index}`,
          descriptionVector: embedded ? queryEmbedding : null,
          relationship: RelationshipEnum.Self,
          role: 'Engineer',
          type: 'personal',
          userId,
          userMemoryId: memory.id,
        })
        .returning();
      if (embedded) expectedId = identity.id;
    }

    const result = await createModel().searchMemory(
      { layers: [LayersEnum.Identity], queries: ['identity'], topK: topK('identities') },
      [queryEmbedding],
    );

    expect(result.identities.map(({ id }) => id)).toContain(expectedId);
  });
});
