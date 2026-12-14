// @vitest-environment node
import { LayersEnum } from '@lobechat/types';
import { beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import {
  userMemories,
  userMemoriesContexts,
  userMemoriesExperiences,
  userMemoriesPreferences,
  users,
} from '../../../schemas';
import type { LobeChatDatabase } from '../../../type';
import { UserMemoryModel } from '../model';

const userId = 'memory-captured-at-test-user';

// Deliberately far from the row's `createdAt`, so a projection that drops `capturedAt` cannot
// accidentally pass by falling back to the insert timestamp.
const capturedAt = new Date('2024-03-05T08:00:00.000Z');

let memoryModel: UserMemoryModel;
const serverDB: LobeChatDatabase = await getTestDB();

beforeEach(async () => {
  await serverDB.delete(userMemoriesContexts);
  await serverDB.delete(userMemoriesExperiences);
  await serverDB.delete(userMemoriesPreferences);
  await serverDB.delete(userMemories);
  await serverDB.delete(users);

  await serverDB.insert(users).values({ id: userId });
  memoryModel = new UserMemoryModel(serverDB, userId);
});

async function insertContext() {
  const [memory] = await serverDB
    .insert(userMemories)
    .values({
      capturedAt,
      details: 'context details',
      lastAccessedAt: new Date(),
      memoryLayer: 'context',
      memoryType: 'context',
      summary: 'context summary',
      title: 'Context memory',
      userId,
    })
    .returning();

  const [context] = await serverDB
    .insert(userMemoriesContexts)
    .values({
      capturedAt,
      description: 'A context description',
      title: 'A context',
      type: 'project',
      userId,
      userMemoryIds: [memory.id],
    })
    .returning();

  return context;
}

async function insertExperience() {
  const [memory] = await serverDB
    .insert(userMemories)
    .values({
      capturedAt,
      details: 'exp details',
      lastAccessedAt: new Date(),
      memoryLayer: 'experience',
      memoryType: 'experience',
      summary: 'exp summary',
      title: 'Experience memory',
      userId,
    })
    .returning();

  const [experience] = await serverDB
    .insert(userMemoriesExperiences)
    .values({
      action: 'did something',
      capturedAt,
      keyLearning: 'learned stuff',
      possibleOutcome: 'better outcomes',
      reasoning: 'careful reasoning',
      situation: 'a situation',
      type: 'learning',
      userId,
      userMemoryId: memory.id,
    })
    .returning();

  return experience;
}

async function insertPreference() {
  const [memory] = await serverDB
    .insert(userMemories)
    .values({
      capturedAt,
      details: 'pref details',
      lastAccessedAt: new Date(),
      memoryLayer: 'preference',
      memoryType: 'preference',
      summary: 'pref summary',
      title: 'Preference memory',
      userId,
    })
    .returning();

  const [preference] = await serverDB
    .insert(userMemoriesPreferences)
    .values({
      conclusionDirectives: 'use dark mode',
      capturedAt,
      suggestions: 'keep it concise',
      type: 'ui',
      userId,
      userMemoryId: memory.id,
    })
    .returning();

  return preference;
}

describe('UserMemoryModel.queryMemories capturedAt projection', () => {
  // Regression: the list projections used to omit `capturedAt` for these layers, so the memory
  // page fell back to `createdAt` (the batch-extraction day) instead of the capture time.
  it('projects capturedAt for context, experience and preference rows', async () => {
    const context = await insertContext();
    const experience = await insertExperience();
    const preference = await insertPreference();

    const contextResult = await memoryModel.queryMemories({ layer: LayersEnum.Context });
    const experienceResult = await memoryModel.queryMemories({ layer: LayersEnum.Experience });
    const preferenceResult = await memoryModel.queryMemories({ layer: LayersEnum.Preference });

    expect(contextResult.items).toEqual([
      expect.objectContaining({
        context: expect.objectContaining({ capturedAt, id: context.id }),
      }),
    ]);
    expect(experienceResult.items).toEqual([
      expect.objectContaining({
        experience: expect.objectContaining({ capturedAt, id: experience.id }),
      }),
    ]);
    expect(preferenceResult.items).toEqual([
      expect.objectContaining({
        preference: expect.objectContaining({ capturedAt, id: preference.id }),
      }),
    ]);
  });
});
