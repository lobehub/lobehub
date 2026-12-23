// @vitest-environment node
import { eq, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import { users, userSettings } from '../../schemas';
import { UserModel } from '../user';
import { settingsGrantStamp } from '../userSettingsGrant';

const db = await getTestDB();
const userId = 'user-grant-revision';
const model = new UserModel(db, userId);

const stamp = async (workspaceId?: string) => {
  const [row] = await db
    .select({ value: sql<string>`(${settingsGrantStamp(userId, workspaceId)})::text` })
    .from(users)
    .where(eq(users.id, userId));
  return row.value;
};
const tool = async () =>
  (await db.select({ tool: userSettings.tool }).from(userSettings))[0]?.tool as
    Record<string, unknown> | undefined;

beforeEach(async () => {
  await db.delete(users).where(eq(users.id, userId));
  await db.insert(users).values({ id: userId });
  await model.updateSetting({ tool: { searchProviders: ['a'] }, market: { accessToken: '1' } });
});
afterEach(async () => {
  await db.delete(users).where(eq(users.id, userId));
});

describe('the settings bound to a tool version', () => {
  it('ignores preferences that grant nothing', async () => {
    const before = await stamp();
    await model.updateSetting({ tts: { voice: 'x' }, general: { fontSize: 1 } });
    await model.updateSetting({ market: { accessToken: '2' }, memory: { effort: 'low' } });
    await model.updateSetting({ tool: { humanIntervention: { approvalMode: 'manual' } } });
    await model.mergeToolInterventionSetting({
      appendAllowList: ['a/b'],
      approvalMode: 'auto-run',
    });
    await model.mergeSettings({ tool: { searchProviders: ['b'] } });
    expect(await stamp()).toBe(before);
    expect(await tool()).not.toHaveProperty('grantRevision');
  });

  it.each([
    [
      'uninstalled tools',
      () => model.replaceUninstalledBuiltinToolsSetting({ uninstalledBuiltinTools: ['x'] }),
      () => model.updateSetting({ tool: { searchProviders: ['a'] } }),
    ],
    [
      'memory',
      () => model.mergeSettings({ memory: { enabled: false } }),
      () => model.updateSetting({ memory: null }),
    ],
    [
      'market',
      () => model.updateSetting({ market: null }),
      () => model.updateSetting({ market: { accessToken: '1' } }),
    ],
  ])('tells a withdrawn and restored grant apart: %s', async (_name, withdraw, restore) => {
    const before = await stamp();
    await withdraw();
    const withdrawn = await stamp();
    expect(withdrawn).not.toBe(before);
    await restore();
    const restored = await stamp();
    expect(restored).not.toBe(before);
    expect(restored).not.toBe(withdrawn);
    // A client cannot return the revision to an earlier value.
    await model.updateSetting({ tool: { ...(await tool()), grantRevision: 0 } });
    expect(await stamp()).toBe(restored);
    expect(await tool()).toMatchObject({ grantRevision: 2, searchProviders: ['a'] });
  });

  it('keeps the lists of different workspaces apart', async () => {
    const [a, b] = [await stamp('a'), await stamp('b')];
    await model.replaceUninstalledBuiltinToolsSetting({
      uninstalledBuiltinTools: ['x'],
      workspaceId: 'a',
    });
    expect(await stamp('a')).not.toBe(a);
    expect(JSON.parse(await stamp('b')).slice(1)).toEqual(JSON.parse(b).slice(1));
  });
});
