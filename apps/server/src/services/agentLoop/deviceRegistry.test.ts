import { beforeEach, describe, expect, it, vi } from 'vitest';

import { type RegisteredDevice } from './deviceDiscovery';
import { loopRegistryPresence } from './deviceRegistry';

const mocks = vi.hoisted(() => ({ listDevices: vi.fn(), negotiate: vi.fn() }));
vi.mock('@/server/modules/AgentLoop/configuration', () => ({
  requireLoopDeployment: () => ({
    LOOP_DEVICE_GATEWAY_URL: 'https://fixture.invalid',
    LOOP_DEVICE_RECEIPT_TOKEN: 'test',
  }),
}));
vi.mock('./capabilities', () => ({ negotiate: mocks.negotiate, requireFeatures: vi.fn() }));
vi.mock('./delivery', () => ({ viewService: () => ({ listDevices: mocks.listDevices }) }));
const gateway = { deviceAuthority: 'go', deviceRouteVersion: 3n };
const row = (
  deviceId: string,
  userId = 'self',
  workspaceId: string | null = null,
  visibility: 'private' | 'public' = 'public',
): RegisteredDevice => ({
  userId,
  workspaceId,
  visibility,
  deviceId,
  lastSeenAt: new Date(),
  friendlyName: null,
  hostname: 'host',
  platform: 'linux',
});
const remote = (deviceId: string) => ({
  deviceId,
  authority: 'go',
  routeVersion: 3n,
  sessionEpoch: 133n,
  platform: 'linux',
  capabilitiesJson: '{}',
});
beforeEach(() => {
  vi.resetAllMocks();
  mocks.negotiate.mockResolvedValue({ gateway, supported: ['device.v1', 'workspace-device.v1'] });
  mocks.listDevices.mockImplementation(async ({ deviceIds }: { deviceIds: string[] }) => ({
    items: deviceIds.map(remote),
  }));
});
describe('device picker presence', () => {
  it('partitions the visible registry by holder and excludes personal and private namesakes', async () => {
    const result = await loopRegistryPresence(
      'self',
      'team',
      [row('laptop'), row('unrelated', 'other')],
      [
        row('laptop', 'self', 'team'),
        row('public', 'other', 'team'),
        row('private', 'other', 'team', 'private'),
        row('foreign', 'other', 'another'),
        row('personal', 'other'),
      ],
    );
    expect(result).toMatchObject([
      [{ deviceId: 'laptop', scope: 'personal' }],
      [
        { deviceId: 'laptop', scope: 'workspace' },
        { deviceId: 'public', ownedByCaller: false },
      ],
    ]);
    expect(mocks.listDevices.mock.calls.map(([req]) => req)).toEqual(
      expect.arrayContaining([
        { userId: 'self', workspaceId: '', deviceIds: ['laptop'] },
        { userId: 'self', workspaceId: 'team', deviceIds: ['laptop'] },
        { userId: 'other', workspaceId: 'team', deviceIds: ['public'] },
      ]),
    );
    expect(mocks.listDevices).toHaveBeenCalledTimes(3);
  });
  it.each(['cli', 'cli-dev', 'desktop', 'desktop-dev'])(
    'projects the live %s PTY channel only on capable devices',
    async (channel) => {
      mocks.listDevices.mockResolvedValueOnce({
        items: [
          {
            ...remote('current'),
            capabilitiesJson: JSON.stringify({ loopMcpV1: true, loopPtyV1: channel }),
          },
          remote('older'),
        ],
      });
      const [personal] = await loopRegistryPresence(
        'self',
        undefined,
        [row('current'), row('older')],
        [],
      );
      expect(personal[0].channels).toMatchObject([{ channel, connectionId: '133' }]);
      expect(personal[1]).not.toHaveProperty('channels');
    },
  );
  it('makes no worker requests for an empty registry or an unsupported shared owner', async () => {
    expect(
      await loopRegistryPresence('self', undefined, [], [row('foreign', 'other', 'team')]),
    ).toEqual([[], []]);
    expect(mocks.negotiate).not.toHaveBeenCalled();
    mocks.negotiate.mockResolvedValueOnce({ gateway, supported: ['device.v1'] });
    expect(
      await loopRegistryPresence('self', 'team', [], [row('public', 'other', 'team')]),
    ).toEqual([[], []]);
    expect(mocks.listDevices).not.toHaveBeenCalled();
  });
  it('uses bounded pages and refuses a fabricated response from a different scope', async () => {
    const personal = Array.from({ length: 65 }, (_, index) => row('device-' + index));
    expect((await loopRegistryPresence('self', undefined, personal, []))[0]).toHaveLength(65);
    expect(mocks.listDevices.mock.calls.map(([request]) => request.deviceIds.length)).toEqual([
      64, 1,
    ]);
    mocks.listDevices.mockResolvedValueOnce({ items: [remote('intruder')] });
    await expect(loopRegistryPresence('self', undefined, personal, [])).rejects.toMatchObject({
      code: 'PRECONDITION_FAILED',
    });
  });
});
