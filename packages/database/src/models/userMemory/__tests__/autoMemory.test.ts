// @vitest-environment node
import { inArray } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import {
  userMemories,
  userMemoriesActivities,
  userMemoriesContexts,
  userPersonaDocuments,
  users,
} from '../../../schemas';
import type { LobeChatDatabase } from '../../../type';
import { filterPersonaDueUserIds, listPersonaSourceMemories } from '../autoMemory';

const serverDB: LobeChatDatabase = await getTestDB();
const ids = ['apd-1', 'apd-2', 'apd-3', 'apd-4', 'apd-5', 'apd-6'];
const day = (n: number) => new Date(Date.UTC(2026, 11, n));

type MemoryRow = Partial<typeof userMemories.$inferInsert>;
const memory = async (userId: string, at: Date, row: MemoryRow = {}) => {
  const [created] = await serverDB
    .insert(userMemories)
    .values({
      capturedAt: at,
      createdAt: at,
      lastAccessedAt: at,
      memoryLayer: 'context',
      userId,
      ...row,
    })
    .returning({ id: userMemories.id });
  return created.id;
};
const persona = (userId: string, updatedAt: Date, text = 'text') =>
  serverDB.insert(userPersonaDocuments).values({ persona: text, updatedAt, userId });
const due = (userIds = ids) =>
  filterPersonaDueUserIds(serverDB, userIds, { minMemories: 2, updatedBefore: day(10) });

const cleanup = () => serverDB.delete(users).where(inArray(users.id, ids));
beforeEach(async () => {
  await cleanup();
  await serverDB.insert(users).values(ids.map((id) => ({ id })));
});
afterEach(cleanup);

describe('filterPersonaDueUserIds', () => {
  it('asks for enough visible memories before a first persona', async () => {
    await memory('apd-1', day(1));
    await memory('apd-1', day(1));
    await memory('apd-2', day(1));
    await memory('apd-2', day(1), { state: 'superseded' });
    await memory('apd-2', day(1), { isDeleted: true });
    await memory('apd-2', day(1), { memoryLayer: 'dossier' });
    // An empty document is no persona.
    await persona('apd-3', day(20), ' ');
    await memory('apd-3', day(1));
    await memory('apd-3', day(1));

    expect(await due()).toEqual(['apd-1', 'apd-3']);
    expect(await due(['apd-2'])).toEqual([]);
    expect(await due([])).toEqual([]);
  });

  it('updates an old persona only when something was remembered since', async () => {
    // Old, with news: a new row, or an old row that was rewritten from a later conversation.
    await persona('apd-1', day(5));
    await memory('apd-1', day(1), { createdAt: day(6) });
    await persona('apd-2', day(5));
    await memory('apd-2', day(6), { createdAt: day(1) });
    // Old, without news: being read bumps `updated_at` and is not news.
    await persona('apd-3', day(5));
    await memory('apd-3', day(1), { updatedAt: day(12) });
    // Touched within the interval.
    await persona('apd-4', day(11));
    await memory('apd-4', day(12));
    // The news is hidden, or someone else's.
    await persona('apd-5', day(5));
    await memory('apd-5', day(6), { isDeleted: true });

    expect(await due()).toEqual(['apd-1', 'apd-2']);
  });
});

describe('listPersonaSourceMemories', () => {
  it('returns the newest of each layer, dating a matter by its newest evidence', async () => {
    const userId = 'apd-1';
    const matter = await memory(userId, day(2), { summary: 'now', title: 'matter' });
    await serverDB
      .insert(userMemoriesContexts)
      .values({ lastEvidenceAt: day(9), userId, userMemoryId: matter });
    const newer = await memory(userId, day(8), { summary: '', details: 'from details' });
    await memory(userId, day(1));
    const event = await memory(userId, day(3), { memoryLayer: 'activity' });
    const evidence = await memory(userId, day(4), { memoryLayer: 'activity' });
    await serverDB.insert(userMemoriesActivities).values([
      { type: 'event', userId, userMemoryId: event },
      { type: 'context_evidence', userId, userMemoryId: evidence },
    ]);
    await memory('apd-2', day(9), { memoryLayer: 'identity' });

    const list = await listPersonaSourceMemories(serverDB, userId, {
      activity: 5,
      context: 2,
      identity: 5,
      preference: 5,
    });

    expect(list.map((m) => m.id)).toEqual([matter, newer, event]);
    expect(list[0]).toMatchObject({ content: 'now', lastSeenAt: day(9), layer: 'context' });
    expect(list[1].content).toBe('from details');
  });
});
