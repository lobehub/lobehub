// @vitest-environment node
import { LayersEnum, TypesEnum } from '@lobechat/types';
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import {
  userMemories,
  userMemoriesActivities,
  userMemoriesContexts,
  userMemoriesPreferences,
  users,
} from '../../../schemas';
import type { LobeChatDatabase } from '../../../type';
import { UserMemoryModel } from '../model';

const userId = 'memory-layer-entries-user';
const otherUserId = 'memory-layer-entries-other-user';

let memoryModel: UserMemoryModel;
let otherModel: UserMemoryModel;
const serverDB: LobeChatDatabase = await getTestDB();

beforeEach(async () => {
  await serverDB.delete(userMemoriesActivities);
  await serverDB.delete(userMemoriesContexts);
  await serverDB.delete(userMemoriesPreferences);
  await serverDB.delete(userMemories);
  await serverDB.delete(users);
  await serverDB.insert(users).values([{ id: userId }, { id: otherUserId }]);

  memoryModel = new UserMemoryModel(serverDB, userId);
  otherModel = new UserMemoryModel(serverDB, otherUserId);
});

const createContext = (model: UserMemoryModel = memoryModel) =>
  model.createContextMemory({
    context: {
      associatedObjects: [],
      associatedSubjects: [],
      currentStatus: 'ongoing',
      description: 'Building the memory tool',
      descriptionVector: null,
      metadata: { keep: 'me' },
      scoreImpact: 0.4,
      scoreUrgency: null,
      tags: ['memory'],
      title: 'Memory tool',
      type: 'project',
    },
    details: 'original details',
    memoryCategory: 'work',
    memoryLayer: LayersEnum.Context,
    memoryType: TypesEnum.Context,
    summary: 'original summary',
    title: 'Original context',
  });

const createPreference = (model: UserMemoryModel = memoryModel) =>
  model.createPreferenceMemory({
    details: 'original details',
    memoryCategory: 'work',
    memoryLayer: LayersEnum.Preference,
    memoryType: TypesEnum.Preference,
    preference: {
      conclusionDirectives: 'Answer in English',
      conclusionDirectivesVector: null,
      metadata: { appContext: null, extractedScopes: ['chat'] },
      scorePriority: 0.5,
      suggestions: 'keep it short',
      tags: ['language'],
      type: 'communication',
    },
    summary: 'original summary',
    title: 'Original preference',
  });

const createActivity = (model: UserMemoryModel = memoryModel) =>
  model.createActivityMemory({
    activity: {
      associatedLocations: null,
      associatedObjects: [],
      associatedSubjects: [],
      endsAt: null,
      feedback: 'fine',
      feedbackVector: null,
      metadata: null,
      narrative: 'Met the team',
      narrativeVector: null,
      notes: null,
      startsAt: new Date('2025-01-01T10:00:00.000Z'),
      status: 'planned',
      tags: ['meeting'],
      timezone: 'UTC',
      type: 'meeting',
    },
    details: 'original details',
    memoryCategory: 'work',
    memoryLayer: LayersEnum.Activity,
    memoryType: TypesEnum.Activity,
    summary: 'original summary',
    title: 'Original activity',
  });

const findMemory = (id: string) =>
  serverDB.query.userMemories.findFirst({ where: eq(userMemories.id, id) });

describe('UserMemoryModel layer entries', () => {
  describe('updateContextEntry', () => {
    it('updates only the supplied context and base fields', async () => {
      const { context, memory } = await createContext();

      const success = await memoryModel.updateContextEntry({
        base: { summary: 'updated summary', title: 'Updated context' },
        context: {
          currentStatus: 'completed',
          descriptionVector: null,
          metadata: { added: true },
        },
        contextId: context.id,
      });

      expect(success).toBe(true);

      const mem = await findMemory(memory.id);
      expect(mem?.title).toBe('Updated context');
      expect(mem?.summary).toBe('updated summary');
      expect(mem?.details).toBe('original details');
      expect(mem?.memoryCategory).toBe('work');

      const row = await serverDB.query.userMemoriesContexts.findFirst({
        where: eq(userMemoriesContexts.id, context.id),
      });
      expect(row?.currentStatus).toBe('completed');
      expect(row?.description).toBe('Building the memory tool');
      expect(row?.scoreImpact).toBe(0.4);
      expect(row?.metadata).toEqual({ added: true, keep: 'me' });
    });

    it('returns false for a missing context', async () => {
      const success = await memoryModel.updateContextEntry({
        context: { title: 'x' },
        contextId: 'missing',
      });
      expect(success).toBe(false);
    });

    it("does not update another user's context", async () => {
      const { context, memory } = await createContext(otherModel);

      const success = await memoryModel.updateContextEntry({
        base: { title: 'Hijacked' },
        context: { title: 'Hijacked' },
        contextId: context.id,
      });

      expect(success).toBe(false);
      expect((await findMemory(memory.id))?.title).toBe('Original context');
      const row = await serverDB.query.userMemoriesContexts.findFirst({
        where: eq(userMemoriesContexts.id, context.id),
      });
      expect(row?.title).toBe('Memory tool');
    });
  });

  describe('updatePreferenceEntry', () => {
    it('updates only the supplied preference and base fields', async () => {
      const { memory, preference } = await createPreference();

      const success = await memoryModel.updatePreferenceEntry({
        base: { details: 'updated details' },
        preference: { conclusionDirectives: 'Answer in Chinese', metadata: { appContext: 'x' } },
        preferenceId: preference.id,
      });

      expect(success).toBe(true);

      const mem = await findMemory(memory.id);
      expect(mem?.details).toBe('updated details');
      expect(mem?.title).toBe('Original preference');

      const row = await serverDB.query.userMemoriesPreferences.findFirst({
        where: eq(userMemoriesPreferences.id, preference.id),
      });
      expect(row?.conclusionDirectives).toBe('Answer in Chinese');
      expect(row?.suggestions).toBe('keep it short');
      expect(row?.scorePriority).toBe(0.5);
      expect(row?.metadata).toEqual({ appContext: 'x', extractedScopes: ['chat'] });
    });

    it('returns false for a missing preference', async () => {
      const success = await memoryModel.updatePreferenceEntry({
        preference: { suggestions: 'x' },
        preferenceId: 'missing',
      });
      expect(success).toBe(false);
    });

    it("does not update another user's preference", async () => {
      const { memory, preference } = await createPreference(otherModel);

      const success = await memoryModel.updatePreferenceEntry({
        base: { title: 'Hijacked' },
        preference: { conclusionDirectives: 'Hijacked' },
        preferenceId: preference.id,
      });

      expect(success).toBe(false);
      expect((await findMemory(memory.id))?.title).toBe('Original preference');
      const row = await serverDB.query.userMemoriesPreferences.findFirst({
        where: eq(userMemoriesPreferences.id, preference.id),
      });
      expect(row?.conclusionDirectives).toBe('Answer in English');
    });
  });

  describe('updateActivityEntry', () => {
    it('updates only the supplied activity and base fields', async () => {
      const { activity, memory } = await createActivity();

      const success = await memoryModel.updateActivityEntry({
        activity: { endsAt: '2025-01-01T11:00:00.000Z', status: 'completed' },
        activityId: activity.id,
        base: { status: 'completed', title: 'Updated activity' },
      });

      expect(success).toBe(true);

      const mem = await findMemory(memory.id);
      expect(mem?.title).toBe('Updated activity');
      expect(mem?.status).toBe('completed');
      expect(mem?.summary).toBe('original summary');

      const row = await serverDB.query.userMemoriesActivities.findFirst({
        where: eq(userMemoriesActivities.id, activity.id),
      });
      expect(row?.status).toBe('completed');
      expect(row?.endsAt?.toISOString()).toBe('2025-01-01T11:00:00.000Z');
      expect(row?.startsAt?.toISOString()).toBe('2025-01-01T10:00:00.000Z');
      expect(row?.narrative).toBe('Met the team');
    });

    it('returns false for a missing activity', async () => {
      const success = await memoryModel.updateActivityEntry({
        activity: { notes: 'x' },
        activityId: 'missing',
      });
      expect(success).toBe(false);
    });

    it("does not update another user's activity", async () => {
      const { activity, memory } = await createActivity(otherModel);

      const success = await memoryModel.updateActivityEntry({
        activity: { narrative: 'Hijacked' },
        activityId: activity.id,
        base: { title: 'Hijacked' },
      });

      expect(success).toBe(false);
      expect((await findMemory(memory.id))?.title).toBe('Original activity');
      const row = await serverDB.query.userMemoriesActivities.findFirst({
        where: eq(userMemoriesActivities.id, activity.id),
      });
      expect(row?.narrative).toBe('Met the team');
    });
  });

  describe('removeActivityEntry', () => {
    it('deletes the activity and its base memory', async () => {
      const { activity, memory } = await createActivity();

      const success = await memoryModel.removeActivityEntry(activity.id);

      expect(success).toBe(true);
      expect(await findMemory(memory.id)).toBeUndefined();
      const row = await serverDB.query.userMemoriesActivities.findFirst({
        where: eq(userMemoriesActivities.id, activity.id),
      });
      expect(row).toBeUndefined();
    });

    it('returns false for a missing activity', async () => {
      expect(await memoryModel.removeActivityEntry('missing')).toBe(false);
    });

    it("does not delete another user's activity", async () => {
      const { activity, memory } = await createActivity(otherModel);

      expect(await memoryModel.removeActivityEntry(activity.id)).toBe(false);
      expect(await findMemory(memory.id)).toBeDefined();
    });
  });

  describe('removeContextEntry / removePreferenceEntry ownership', () => {
    it('deletes the base memory of a context that only has a single parent id', async () => {
      const { context, memory } = await createContext();
      await serverDB
        .update(userMemoriesContexts)
        .set({ userMemoryIds: null })
        .where(eq(userMemoriesContexts.id, context.id));

      expect(await memoryModel.removeContextEntry(context.id)).toBe(true);
      expect(await findMemory(memory.id)).toBeUndefined();
    });

    it("does not delete another user's context", async () => {
      const { context, memory } = await createContext(otherModel);

      expect(await memoryModel.removeContextEntry(context.id)).toBe(false);
      expect(await findMemory(memory.id)).toBeDefined();
    });

    it("does not delete another user's preference", async () => {
      const { memory, preference } = await createPreference(otherModel);

      expect(await memoryModel.removePreferenceEntry(preference.id)).toBe(false);
      expect(await findMemory(memory.id)).toBeDefined();
    });
  });
});
