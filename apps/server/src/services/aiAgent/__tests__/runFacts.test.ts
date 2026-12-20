// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createRunFacts, DEVICE_SYSTEM_INFO_MAX_AGE_MS } from '../runFacts';

const { getUserPreference, getUserSettings, openUserModel, queryDeviceSystemInfo } = vi.hoisted(
  () => ({
    getUserPreference: vi.fn(),
    getUserSettings: vi.fn(),
    openUserModel: vi.fn(),
    queryDeviceSystemInfo: vi.fn(),
  }),
);

vi.mock('@/database/models/user', () => ({
  UserModel: class {
    constructor(
      db: unknown,
      readonly userId: string,
    ) {
      openUserModel(db, this.userId);
    }
    getUserPreference = () => getUserPreference(this.userId);
    getUserSettings = () => getUserSettings(this.userId);
  },
}));

vi.mock('@/server/services/deviceGateway', () => ({
  deviceGateway: { queryDeviceSystemInfo },
}));

const facts = () => createRunFacts({ db: {} as never, userId: 'owner-1', workspaceId: 'ws-1' });

beforeEach(() => {
  vi.clearAllMocks();
  getUserSettings.mockResolvedValue({ market: { accessToken: 'tok' } });
  queryDeviceSystemInfo.mockResolvedValue({ hostname: 'PC', supportedTools: [] });
});

describe('createRunFacts', () => {
  /**
   * The Labs → Self-evolving switch gates both expertise injection and the self-feedback intent
   * tool of one turn; both read it through this fact so the turn pays one `users` read.
   */
  it('reads the run user preference once per turn', async () => {
    getUserPreference.mockResolvedValue({ lab: { enableSelfLearning: true } });
    const runFacts = facts();

    const [a, b] = await Promise.all([runFacts.userPreference(), runFacts.userPreference()]);

    expect(getUserPreference).toHaveBeenCalledOnce();
    expect(getUserPreference).toHaveBeenCalledWith('owner-1');
    expect(a).toBe(b);
  });

  it('reads missing facts on the held transaction and shares prior results across readers', async () => {
    const rootDb = { kind: 'root' };
    const transaction = { kind: 'held' };
    const facts = createRunFacts({ db: rootDb as never, userId: 'owner-1' });
    const ownerSettings = await facts.userSettings();
    const reader = facts.withDatabase!(transaction as never);
    expect(await reader.userSettings()).toBe(ownerSettings);
    await reader.userSettings('visitor-2');
    await reader.userPreference();
    await facts.userPreference();
    expect(openUserModel.mock.calls).toEqual([
      [rootDb, 'owner-1'],
      [transaction, 'visitor-2'],
      [transaction, 'owner-1'],
    ]);
    expect(getUserPreference).toHaveBeenCalledOnce();
  });

  it('asks a routed device for its system info once per turn', async () => {
    const runFacts = facts();

    const [a, b] = await Promise.all([
      runFacts.deviceSystemInfo('dev-1'),
      runFacts.deviceSystemInfo('dev-1'),
    ]);
    await runFacts.deviceSystemInfo('dev-1');

    expect(queryDeviceSystemInfo).toHaveBeenCalledTimes(1);
    expect(a).toBe(b);
    // A personal device must not receive the workspace id.
    expect(queryDeviceSystemInfo).toHaveBeenCalledWith('owner-1', 'dev-1', undefined, {
      maxAgeMs: DEVICE_SYSTEM_INFO_MAX_AGE_MS,
    });
  });

  it('keeps the workspace and personal scopes of the same device apart', async () => {
    const runFacts = facts();

    await runFacts.deviceSystemInfo('dev-1', 'workspace');
    await runFacts.deviceSystemInfo('dev-1', 'personal');

    expect(queryDeviceSystemInfo).toHaveBeenCalledTimes(2);
    expect(queryDeviceSystemInfo).toHaveBeenNthCalledWith(1, 'owner-1', 'dev-1', 'ws-1', {
      maxAgeMs: DEVICE_SYSTEM_INFO_MAX_AGE_MS,
    });
    expect(queryDeviceSystemInfo).toHaveBeenNthCalledWith(2, 'owner-1', 'dev-1', undefined, {
      maxAgeMs: DEVICE_SYSTEM_INFO_MAX_AGE_MS,
    });
  });

  it('remembers an unreachable device rather than asking again', async () => {
    queryDeviceSystemInfo.mockResolvedValue(undefined);
    const runFacts = facts();

    await expect(runFacts.deviceSystemInfo('offline')).resolves.toBeUndefined();
    await expect(runFacts.deviceSystemInfo('offline')).resolves.toBeUndefined();
    expect(queryDeviceSystemInfo).toHaveBeenCalledTimes(1);
  });

  it('reads the settings row once per user, and a visitor separately', async () => {
    const runFacts = facts();

    await runFacts.userSettings();
    await runFacts.userSettings();
    await runFacts.userSettings('visitor-1');

    expect(getUserSettings).toHaveBeenCalledTimes(2);
    expect(getUserSettings).toHaveBeenNthCalledWith(1, 'owner-1');
    expect(getUserSettings).toHaveBeenNthCalledWith(2, 'visitor-1');
  });

  it('reads settings from the seed for the run user, and the visitor live', async () => {
    getUserSettings.mockImplementation(async (userId: string) => ({
      marker: userId,
    }));
    const runFacts = createRunFacts({
      db: {} as never,
      seededUserSettings: { settings: { marker: 'seeded-owner' } as never },
      userId: 'owner-1',
      workspaceId: 'ws-1',
    });

    await expect(runFacts.userSettings()).resolves.toEqual({ marker: 'seeded-owner' });
    await expect(runFacts.userSettings()).resolves.toEqual({ marker: 'seeded-owner' });
    // A share visitor's row is a different user's: the seed never serves it.
    await expect(runFacts.userSettings('visitor-1')).resolves.toEqual({ marker: 'visitor-1' });

    expect(getUserSettings).toHaveBeenCalledOnce();
    expect(getUserSettings).toHaveBeenCalledWith('visitor-1');
  });

  it('reads a topic once per turn, and again after it is invalidated', async () => {
    const runFacts = facts();
    const readTopic = vi.fn(async () => ({ id: 'topic-1' }) as never);

    const [a, b] = await Promise.all([
      runFacts.topic('topic-1', readTopic),
      runFacts.topic('topic-1', readTopic),
    ]);
    await runFacts.topic('topic-1', readTopic);
    await runFacts.topic('topic-2', readTopic);

    expect(a).toBe(b);
    expect(readTopic).toHaveBeenCalledTimes(2);

    // A superseded run rewrites the topic, so its row is read again.
    runFacts.invalidateTopic('topic-1');
    await runFacts.topic('topic-1', readTopic);
    expect(readTopic).toHaveBeenCalledTimes(3);
  });

  it('keeps a failed topic read a failure, and does not retry it', async () => {
    const runFacts = facts();
    const readTopic = vi.fn(async () => {
      throw new Error('database unavailable');
    });

    await expect(runFacts.topic('topic-1', readTopic)).rejects.toThrow('database unavailable');
    await expect(runFacts.topic('topic-1', readTopic)).rejects.toThrow('database unavailable');
    expect(readTopic).toHaveBeenCalledOnce();
  });

  it('keeps a failed settings read a failure, and does not retry it', async () => {
    getUserSettings.mockRejectedValue(new Error('database unavailable'));
    const runFacts = facts();

    // Swallowing this would read as "nothing is set", which `execAgent` turns
    // into memory enabled — the opposite of the conservative default a failed
    // read must keep.
    await expect(runFacts.userSettings()).rejects.toThrow('database unavailable');
    await expect(runFacts.userSettings()).rejects.toThrow('database unavailable');
    expect(getUserSettings).toHaveBeenCalledTimes(1);
  });
});
