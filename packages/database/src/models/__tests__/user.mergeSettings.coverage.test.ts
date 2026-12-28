// @vitest-environment node
import { eq, inArray } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import { users, userSettings } from '../../schemas';
import type { LobeChatDatabase } from '../../type';
import { UserModel } from '../user';

const serverDB: LobeChatDatabase = await getTestDB();

const userId = 'user-merge-settings-cov-a';
const otherUserId = 'user-merge-settings-cov-a-other';
const missingUserId = 'user-merge-settings-cov-a-missing';

const readSettings = (id: string = userId) =>
  serverDB.query.userSettings.findFirst({ where: eq(userSettings.id, id) });

beforeEach(async () => {
  await serverDB.delete(users).where(inArray(users.id, [userId, otherUserId]));
  await serverDB.insert(users).values([{ id: userId }, { id: otherUserId }]);
});

afterEach(async () => {
  await serverDB.delete(users).where(inArray(users.id, [userId, otherUserId]));
});

describe('UserModel.mergeSettings', () => {
  const model = () => new UserModel(serverDB, userId);

  it('creates the settings row on first patch and writes each section', async () => {
    expect(await readSettings()).toBeUndefined();

    await model().mergeSettings({
      general: { fontSize: 16 },
      tool: { humanIntervention: { approvalMode: 'manual' } },
    });

    const row = await readSettings();
    expect(row?.general).toEqual({ fontSize: 16 });
    expect(row?.tool).toEqual({ humanIntervention: { approvalMode: 'manual' } });
    // Sections that were not patched stay unset.
    expect(row?.hotkey).toBeNull();
  });

  it('deep-merges objects key by key and replaces arrays instead of concatenating them', async () => {
    await serverDB.insert(userSettings).values({
      general: { fontSize: 14, highlighterTheme: 'lobe-theme', tags: ['a', 'b', 'c'] },
      id: userId,
      tts: { openAI: { sttModel: 'whisper-1', ttsModel: 'tts-1' }, sttServer: 'openai' },
    });

    await model().mergeSettings({
      general: { fontSize: 18, tags: ['z'] },
      tts: { openAI: { ttsModel: 'tts-1-hd' } },
    });

    const row = await readSettings();
    expect(row?.general).toEqual({ fontSize: 18, highlighterTheme: 'lobe-theme', tags: ['z'] });
    expect(row?.tts).toEqual({
      openAI: { sttModel: 'whisper-1', ttsModel: 'tts-1-hd' },
      sttServer: 'openai',
    });
  });

  it('treats a stored null section as empty and keeps an undefined patch value from wiping it', async () => {
    await serverDB.insert(userSettings).values({
      hotkey: null,
      id: userId,
      memory: { enabled: true, effort: 'low' },
    });

    await model().mergeSettings({
      // Column is NULL in the row -> merged onto `{}`.
      hotkey: { search: 'mod+k' },
      // Section named with no value -> merged with `{}`, existing keys survive.
      memory: undefined,
    });

    const row = await readSettings();
    expect(row?.hotkey).toEqual({ search: 'mod+k' });
    expect(row?.memory).toEqual({ effort: 'low', enabled: true });
  });

  it('only ensures the row exists for an empty patch and leaves stored sections untouched', async () => {
    await model().mergeSettings({});
    const created = await readSettings();
    expect(created).toBeDefined();
    expect(created?.general).toBeNull();

    await serverDB
      .update(userSettings)
      .set({ general: { fontSize: 12 } })
      .where(eq(userSettings.id, userId));

    await model().mergeSettings({});
    expect((await readSettings())?.general).toEqual({ fontSize: 12 });
  });

  it('keeps both changes when two patches of one section run at once', async () => {
    await Promise.all([
      model().mergeSettings({ general: { fontSize: 20 } }),
      model().mergeSettings({ general: { highlighterTheme: 'dracula' } }),
    ]);

    expect((await readSettings())?.general).toEqual({
      fontSize: 20,
      highlighterTheme: 'dracula',
    });
  });

  it('only writes the calling user row', async () => {
    await serverDB.insert(userSettings).values({ general: { fontSize: 10 }, id: otherUserId });

    await model().mergeSettings({ general: { fontSize: 22 } });

    expect((await readSettings(otherUserId))?.general).toEqual({ fontSize: 10 });
    expect((await readSettings())?.general).toEqual({ fontSize: 22 });
  });
});

describe('UserModel preference writers for a missing user', () => {
  it('setFavoriteModel resolves to an empty list and writes nothing', async () => {
    const model = new UserModel(serverDB, missingUserId);

    expect(
      await model.setFavoriteModel({ model: 'claude-sonnet-5-5', provider: 'lobehub' }, true),
    ).toEqual([]);
    expect(
      await serverDB.query.users.findFirst({ where: eq(users.id, missingUserId) }),
    ).toBeUndefined();
  });

  it('setHeteroPlanModeDir resolves to an empty list and writes nothing', async () => {
    const model = new UserModel(serverDB, missingUserId);

    expect(await model.setHeteroPlanModeDir('d::/repo', true)).toEqual([]);
    expect(
      await serverDB.query.users.findFirst({ where: eq(users.id, missingUserId) }),
    ).toBeUndefined();
  });
});
