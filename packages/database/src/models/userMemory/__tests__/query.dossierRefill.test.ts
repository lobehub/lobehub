// @vitest-environment node
import { LayersEnum } from '@lobechat/types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import {
  userMemories,
  userMemoriesActivities,
  userMemoriesContexts,
  userMemoriesDossiers,
  users,
} from '../../../schemas';
import type { LobeChatDatabase } from '../../../type';
import { UserMemoryModel } from '../model';

const userId = 'memory-dossier-refill-user';
const serverDB: LobeChatDatabase = await getTestDB();

const TYPE = 'context_evidence';
const TOP_K = 5;
const unit = (x: number) => [x, Math.sqrt(1 - x * x), ...Array.from({ length: 1022 }, () => 0)];

let model: UserMemoryModel;
let contextId: string;
let minute: number;

const createDossier = async (title: string) => {
  const [dossier] = await serverDB
    .insert(userMemoriesDossiers)
    .values({ contextId, title, userId })
    .returning();
  return dossier.id;
};

/** Each call is older, and further from the query vector, than the calls before it. */
const addActivities = async (dossierId: string | null, count: number) => {
  for (let i = 0; i < count; i++) {
    minute += 1;
    const capturedAt = new Date(Date.UTC(2026, 4, 1) - minute * 60_000);
    const [memory] = await serverDB
      .insert(userMemories)
      .values({ capturedAt, lastAccessedAt: capturedAt, memoryLayer: 'activity', userId })
      .returning();
    await serverDB.insert(userMemoriesActivities).values({
      capturedAt,
      dossierId,
      narrative: `event ${minute}`,
      narrativeVector: unit(1 - minute / 1000),
      type: TYPE,
      userId,
      userMemoryId: memory.id,
    });
  }
};

const search = (extra: object = {}, embeddings: number[][] = []) =>
  model.searchMemory(
    {
      layers: [LayersEnum.Activity],
      topK: { activities: TOP_K, contexts: 0, identities: 0, preferences: 0 },
      types: [TYPE],
      ...extra,
    },
    embeddings,
  );

beforeEach(async () => {
  await serverDB.delete(users);
  await serverDB.insert(users).values({ id: userId });
  const [context] = await serverDB
    .insert(userMemoriesContexts)
    .values({ title: 'Task system', userId })
    .returning();
  contextId = context.id;
  minute = 0;
  model = new UserMemoryModel(serverDB, userId);
});

describe('activity search when one dossier fills the retrieval window', () => {
  it('still returns the other matters of a filter-only search', async () => {
    const busy = await createDossier('Scheduler');
    const quiet = await createDossier('Billing');
    // The first window is 3 x topK: the busy dossier takes it all.
    await addActivities(busy, TOP_K * 3);
    await addActivities(quiet, 1);
    await addActivities(null, 1);

    const result = await search();

    expect(result.activities.map((x) => x.dossierId).sort()).toEqual([busy, quiet, null].sort());
    expect(result.meta.layers.activities).toMatchObject({ hasMore: false, total: 3 });
  });

  it('refills the semantic leg and reports that more matters exist', async () => {
    const busy = await createDossier('Scheduler');
    await addActivities(busy, 70);
    await addActivities(null, TOP_K + 1);

    // The lexical leg has no match, so only the semantic leg can find the other matters.
    model = new UserMemoryModel(serverDB, userId, {
      ftsSearchCandidateEnabled: true,
      ftsSearchCandidates: vi.fn().mockResolvedValue({ candidates: [], total: 0 }),
    });
    const result = await search({ queries: ['scheduler'] }, [unit(1)]);

    expect(result.activities).toHaveLength(TOP_K);
    expect(result.activities.filter((x) => x.dossierId === busy)).toHaveLength(1);
    expect(result.meta.layers.activities.hasMore).toBe(true);
  });

  it('stops once the only dossier is exhausted', async () => {
    const busy = await createDossier('Scheduler');
    await addActivities(busy, TOP_K * 3);
    const queryModel = Reflect.get(model, 'queryModel') as {
      searchActivitiesLexical: (...args: unknown[]) => Promise<unknown[]>;
    };
    const lexical = vi.spyOn(queryModel, 'searchActivitiesLexical');

    const result = await search();

    expect(result.meta.layers.activities).toMatchObject({ hasMore: false, total: 1 });
    expect(lexical.mock.calls.map(([, window]) => window)).toEqual([15, 60]);
  });

  it('keeps the single window for a search over a period', async () => {
    const busy = await createDossier('Scheduler');
    await addActivities(busy, TOP_K * 3);
    await addActivities(null, 1);

    const result = await search({ timeRange: { start: new Date('2026-04-01') } });

    expect(result.activities.map((x) => x.dossierId)).toEqual(
      Array.from({ length: TOP_K }, () => busy),
    );
  });
});
