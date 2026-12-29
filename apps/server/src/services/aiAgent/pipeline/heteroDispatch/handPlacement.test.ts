import type { DeviceLoad, DeviceLoadState } from '@lobechat/types';
import { HETERO_BRAIN_EXEC_RUNTIME } from '@lobechat/types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { resolveRunPlacement } from './handPlacement';

const mocks = vi.hoisted(() => ({
  assertDeviceOperable: vi.fn(),
  flags: vi.fn(),
  isDeviceExecAllowed: vi.fn(),
  listDirectories: vi.fn(),
  queryDeviceList: vi.fn(),
  readDeviceLoads: vi.fn(),
  readDeviceSystemInfo: vi.fn(),
}));

vi.mock('@/server/featureFlags', () => ({
  getServerFeatureFlagsStateFromRuntimeConfig: mocks.flags,
}));
vi.mock('@/server/routers/lambda/device/guards', () => ({
  assertDeviceOperable: mocks.assertDeviceOperable,
  isDeviceExecAllowed: mocks.isDeviceExecAllowed,
}));
vi.mock('@/server/services/deviceGateway', () => ({
  deviceGateway: {
    queryDeviceList: mocks.queryDeviceList,
    readDeviceSystemInfo: mocks.readDeviceSystemInfo,
  },
}));
vi.mock('@/server/services/deviceLoad', () => ({ readDeviceLoads: mocks.readDeviceLoads }));
vi.mock('@/database/models/device', () => ({ DeviceModel: vi.fn() }));
vi.mock('@/database/models/workspaceMember', () => ({
  WorkspaceMemberModel: vi.fn(function () {
    return { getMember: vi.fn().mockResolvedValue({ role: 'member' }) };
  }),
}));
vi.mock('@/database/models/projectWorkingDirectory', () => ({
  ProjectWorkingDirectoryModel: vi.fn(function () {
    return { list: mocks.listDirectories };
  }),
}));

const BRAIN = 'm4-pro';
const updateMetadata = vi.fn();
const deps = {
  db: {},
  topicModel: { updateMetadata },
  userId: 'u1',
  workspaceId: 'ws1',
} as any;
const run = { operationId: 'op-1', topicId: 'topic-1' } as any;

const load = (deviceId: string, state: DeviceLoadState, runs = 0): DeviceLoad => ({
  cpuCount: 14,
  cpuPercent: 10,
  deviceId,
  loadPercent: 20,
  memoryPercent: 20,
  observedAt: 1,
  runs,
  state,
});
let states: Record<string, DeviceLoad>;

const place = ({
  appContext,
  brainDirectory = '/Users/lobehub/app',
  fixedToAgentDirectory = false,
  prepared = {},
  topic = {},
}: {
  appContext?: object;
  brainDirectory?: string;
  fixedToAgentDirectory?: boolean;
  prepared?: object;
  topic?: object;
} = {}) =>
  resolveRunPlacement(deps, run, {
    appContext: appContext as any,
    brain: { deviceId: BRAIN, hostname: 'm4.local' } as any,
    brainDeviceId: BRAIN,
    brainDirectory,
    brainWorkspaceId: 'ws1',
    fixedToAgentDirectory,
    prepared: {
      heteroParams: {},
      topic: { metadata: {}, projectId: 'prj-1', ...topic },
      ...prepared,
    } as any,
  });

const HAND = {
  brainDeviceId: BRAIN,
  brainDirectory: '/Users/lobehub/app',
  deviceId: 'studio',
  deviceWorkspaceId: 'ws1',
  path: '/Users/me/app',
};

beforeEach(() => {
  vi.clearAllMocks();
  states = {
    [BRAIN]: load(BRAIN, 'overloaded', 9),
    mini: load('mini', 'idle', 4),
    studio: load('studio', 'idle', 1),
  };
  mocks.flags.mockResolvedValue({ enableDeviceLoadRouting: true });
  mocks.readDeviceLoads.mockImplementation(async (_db, _scope, devices) =>
    devices.map(({ deviceId }: { deviceId: string }) => states[deviceId]),
  );
  mocks.readDeviceSystemInfo.mockResolvedValue({
    ok: true,
    systemInfo: { supportedAgentRuntimes: [HETERO_BRAIN_EXEC_RUNTIME] },
  });
  mocks.listDirectories.mockResolvedValue([
    { deviceId: BRAIN, path: '/Users/lobehub', runnable: true },
    { deviceId: 'mini', path: '/Users/me/mini', runnable: true },
    { deviceId: 'studio', path: '/Users/me/app', runnable: true },
  ]);
  mocks.queryDeviceList.mockResolvedValue(
    [BRAIN, 'mini', 'studio'].map((deviceId) => ({ deviceId, online: true })),
  );
  mocks.assertDeviceOperable.mockImplementation(async (_ctx, deviceId) => ({
    deviceId,
    hostname: `${deviceId}.local`,
  }));
  mocks.isDeviceExecAllowed.mockResolvedValue(true);
});

describe('resolveRunPlacement', () => {
  it('moves a new conversation off an overloaded device to the project runner with the most room', async () => {
    expect((await place()).hand).toMatchObject({
      brainClientKinds: ['cli'],
      picked: true,
      target: HAND,
    });
    // Later turns read it back from the topic.
    expect(updateMetadata).toHaveBeenCalledWith('topic-1', { handDevice: HAND });
  });

  it('spreads conversations opened together, before the readings catch up', async () => {
    // Both machines still report the same load; one was already given five of them.
    states.studio = load('studio', 'idle', 5);
    expect((await place()).hand?.target.deviceId).toBe('mini');
  });

  it('runs on an overloaded device when there is no other machine', async () => {
    mocks.listDirectories.mockResolvedValue([
      { deviceId: BRAIN, path: '/Users/lobehub', runnable: true },
    ]);
    expect(await place()).toEqual({ load: states[BRAIN] });
  });

  it('does not count the run itself among the others on its device', async () => {
    await place();
    expect(mocks.readDeviceLoads.mock.calls[0][3]).toEqual({ exceptOperationId: 'op-1' });
  });

  it.each(['idle', 'busy', 'unknown'] as const)(
    'keeps the run on a device that is %s',
    async (state) => {
      states[BRAIN] = load(BRAIN, state);
      expect(await place()).toEqual({ load: states[BRAIN] });
      expect(updateMetadata).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['a conversation with a native session', { prepared: { resumeSessionId: 's1' } }],
    ['a conversation with earlier turns', { prepared: { conversationHistory: [{}] } }],
    ['a thread inside a conversation', { appContext: { threadId: 't1' } }],
    ['a sub-agent', { appContext: { isolationThread: true } }],
    ['a conversation outside any project', { topic: { projectId: null } }],
    ['a device chosen by hand', { topic: { metadata: { deviceBindingPinned: true } } }],
    ['an agent fixed to its directory', { fixedToAgentDirectory: true }],
  ])('never moves %s, but still reports the load', async (_name, input) => {
    expect(await place(input)).toEqual({ load: states[BRAIN] });
  });

  it('does nothing while the flag is off', async () => {
    mocks.flags.mockResolvedValue({ enableDeviceLoadRouting: false });
    expect(await place({ topic: { metadata: { handDevice: HAND } } })).toEqual({});
    expect(mocks.readDeviceLoads).not.toHaveBeenCalled();
  });

  it('does not move a share visitor', async () => {
    expect(
      await resolveRunPlacement({ ...deps, includeShareVisitor: true }, run, {
        appContext: undefined,
        brain: undefined,
        brainDeviceId: BRAIN,
        fixedToAgentDirectory: false,
        prepared: { heteroParams: {} } as any,
      }),
    ).toEqual({});
  });

  it('skips runners that are offline, read-only, not idle, or refuse commands from the requester', async () => {
    states.studio = load('studio', 'busy', 6);
    mocks.isDeviceExecAllowed.mockResolvedValue(false);
    expect((await place()).hand).toBeUndefined();

    mocks.isDeviceExecAllowed.mockResolvedValue(true);
    mocks.queryDeviceList.mockResolvedValue([{ deviceId: 'mini', online: false }]);
    expect((await place()).hand).toBeUndefined();

    mocks.queryDeviceList.mockResolvedValue([{ deviceId: 'mini', online: true }]);
    mocks.listDirectories.mockResolvedValue([{ deviceId: 'mini', path: '/x', runnable: false }]);
    expect((await place()).hand).toBeUndefined();
  });

  it('does not take the same machine enrolled under a second id for another one', async () => {
    mocks.assertDeviceOperable.mockImplementation(async (_ctx, deviceId) => ({
      deviceId,
      hostname: deviceId === 'studio' ? 'm4.local' : `${deviceId}.local`,
    }));
    expect((await place()).hand?.target.deviceId).toBe('mini');
  });

  it('stays put when the device runs an app too old to split the run', async () => {
    mocks.readDeviceSystemInfo.mockResolvedValue({
      ok: true,
      systemInfo: { supportedAgentRuntimes: ['deny-tool-permissions-v1'] },
    });
    expect((await place()).hand).toBeUndefined();
    expect(updateMetadata).not.toHaveBeenCalled();
  });

  it('keeps a moved conversation on its machine even after its own device frees up', async () => {
    states[BRAIN] = load(BRAIN, 'idle');
    const placement = await place({
      prepared: { resumeSessionId: 's1' },
      topic: { metadata: { handDevice: HAND } },
    });
    expect(placement.hand).toMatchObject({ picked: false, target: HAND });
  });

  it('keeps it there when its own device did not answer the capability probe', async () => {
    mocks.readDeviceSystemInfo.mockResolvedValue({ ok: false, reason: 'TIMEOUT' });
    const placement = await place({ topic: { metadata: { handDevice: HAND } } });
    expect(placement.hand).toMatchObject({ target: HAND });
    expect(placement.hand?.brainClientKinds).toBeUndefined();
  });

  it.each([
    ['the conversation moved to another device', { ...HAND, brainDeviceId: 'old-mac' }, true],
    ['another directory was picked since', { ...HAND, brainDirectory: '/old/app' }, true],
    ['the requester may no longer run commands there', HAND, false],
  ])('drops the machine when %s', async (_name, handDevice, allowed) => {
    states[BRAIN] = load(BRAIN, 'idle');
    mocks.isDeviceExecAllowed.mockResolvedValue(allowed);
    expect(await place({ topic: { metadata: { handDevice } } })).toEqual({ load: states[BRAIN] });
    expect(updateMetadata).toHaveBeenCalledWith('topic-1', { handDevice: undefined });
  });

  it('never fails the run when the lookup itself fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.listDirectories.mockRejectedValue(new Error('db down'));
    expect(await place()).toEqual({});
  });
});
