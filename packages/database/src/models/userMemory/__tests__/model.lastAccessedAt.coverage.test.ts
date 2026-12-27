// @vitest-environment node
import { LayersEnum, TypesEnum } from '@lobechat/types';
import { eq, inArray } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import { userMemories, userMemoriesContexts, users } from '../../../schemas';
import type { LobeChatDatabase } from '../../../type';
import { UserMemoryModel } from '../model';

const serverDB: LobeChatDatabase = await getTestDB();

const userId = 'memory-last-accessed-user';

beforeEach(async () => {
  await serverDB.delete(users).where(inArray(users.id, [userId]));
  await serverDB.insert(users).values({ id: userId });
});

afterEach(async () => {
  await serverDB.delete(userMemoriesContexts).where(eq(userMemoriesContexts.userId, userId));
  await serverDB.delete(userMemories).where(eq(userMemories.userId, userId));
  await serverDB.delete(users).where(inArray(users.id, [userId]));
});

describe('UserMemoryModel.updateContextEntry lastAccessedAt', () => {
  it('falls back to the current time when the supplied lastAccessedAt is not a valid date', async () => {
    const memoryModel = new UserMemoryModel(serverDB, userId);
    const { context, memory } = await memoryModel.createContextMemory({
      context: {
        associatedObjects: [],
        associatedSubjects: [],
        currentStatus: 'ongoing',
        description: 'Residuals',
        descriptionVector: null,
        metadata: { keep: 'me' },
        scoreImpact: 0.4,
        scoreUrgency: null,
        tags: ['residuals'],
        title: 'Residuals context',
        type: 'project',
      },
      details: 'details',
      memoryCategory: 'work',
      memoryLayer: LayersEnum.Context,
      memoryType: TypesEnum.Context,
      summary: 'summary',
      title: 'Residuals memory',
    });

    const success = await memoryModel.updateContextEntry({
      base: { lastAccessedAt: 'not-a-date' },
      contextId: context.id,
    });

    expect(success).toBe(true);

    const stored = await serverDB.query.userMemories.findFirst({
      where: eq(userMemories.id, memory.id),
    });
    expect(stored?.lastAccessedAt).toBeInstanceOf(Date);
    expect(Number.isNaN(stored!.lastAccessedAt!.getTime())).toBe(false);
  });
});
