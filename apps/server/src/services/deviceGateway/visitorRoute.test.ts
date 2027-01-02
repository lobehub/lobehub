import type { LobeChatDatabase } from '@lobechat/database';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  fenceToolCall,
  resolveVisitorDeviceRoute,
  VISITOR_DEVICE_REFUSED,
  visitorMayReachDeviceMcp,
} from './visitorRoute';

const mocks = vi.hoisted(() => ({ personal: vi.fn(), workspace: vi.fn() }));
vi.mock('@/database/models/device', () => ({
  DeviceModel: class {
    findPersonalByDeviceId = mocks.personal;
    findWorkspaceDeviceById = mocks.workspace;
  },
}));

const db = {} as LobeChatDatabase;
const target = { deviceId: 'device-1', userId: 'owner' };
const visitor = { agentId: 'agt_1', visitorUserId: 'visitor' };
const refused = { kind: 'refused', message: VISITOR_DEVICE_REFUSED };

beforeEach(() => {
  mocks.personal.mockReset().mockResolvedValue({ identitySource: 'machine-id' });
  mocks.workspace.mockReset().mockResolvedValue({ identitySource: 'machine-id' });
});

describe('resolveVisitorDeviceRoute', () => {
  it('leaves the owner’s own run alone', async () => {
    expect(await resolveVisitorDeviceRoute(db, target, undefined)).toEqual({ kind: 'plain' });
    expect(mocks.personal).not.toHaveBeenCalled();
  });

  it('runs a visitor with a fence behind it, on that device only', async () => {
    const fenced = { ...visitor, visitorFence: { deviceId: 'device-1', sharedPaths: ['/data'] } };

    expect(await resolveVisitorDeviceRoute(db, target, fenced)).toEqual({
      fence: { agentId: 'agt_1', sharedPaths: ['/data'], visitorUserId: 'visitor' },
      kind: 'fenced',
    });
    expect(
      await resolveVisitorDeviceRoute(db, { ...target, deviceId: 'device-2' }, fenced),
    ).toEqual(refused);
  });

  it('keeps a grant for the owner’s computer away from every cloud machine', async () => {
    expect(await resolveVisitorDeviceRoute(db, target, visitor)).toEqual({ kind: 'plain' });

    mocks.personal.mockResolvedValue({ identitySource: 'managed-cloud-device' });
    expect(await resolveVisitorDeviceRoute(db, target, visitor)).toEqual(refused);
    mocks.workspace.mockResolvedValue({ identitySource: 'managed-cloud-device' });
    expect(await resolveVisitorDeviceRoute(db, { ...target, workspaceId: 'ws' }, visitor)).toEqual(
      refused,
    );
  });

  it('refuses a visitor when the device cannot be looked up', async () => {
    mocks.personal.mockResolvedValue(undefined);

    expect(await resolveVisitorDeviceRoute(db, target, visitor)).toEqual(refused);
    expect(await resolveVisitorDeviceRoute(undefined, target, visitor)).toEqual(refused);
  });
});

describe('fenceToolCall', () => {
  const fence = { agentId: 'agt_1', sharedPaths: [], visitorUserId: 'visitor' };

  it('carries the call under the fence’s own name, without the owner’s sandbox', () => {
    const fenced = fenceToolCall(fence, {
      apiName: 'runCommand',
      arguments: JSON.stringify({ command: 'ls', sandbox: true, sandboxNetwork: false }),
      identifier: 'lobe-local-system',
    });

    // A client that does not know the name answers "Unknown tool API", and never runs the call.
    expect(fenced).toMatchObject({
      apiName: 'runVisitorFencedTool',
      identifier: 'lobe-local-system',
    });
    expect(JSON.parse(fenced!.arguments)).toEqual({
      apiName: 'runCommand',
      arguments: '{"command":"ls"}',
      fence,
    });
  });

  it('has no fenced form of a tool that acts on the machine itself', () => {
    for (const identifier of ['lobe-browser', 'lobe-computer-use'])
      expect(fenceToolCall(fence, { apiName: 'click', arguments: '{}', identifier })).toBe(
        undefined,
      );
  });
});

describe('visitorMayReachDeviceMcp', () => {
  it('needs the device grant and no fence', () => {
    const visitorFence = { deviceId: 'device-1', sharedPaths: [] };
    expect(visitorMayReachDeviceMcp({ canUseDevice: true })).toBe(true);
    expect(visitorMayReachDeviceMcp({ canUseDevice: false })).toBe(false);
    expect(visitorMayReachDeviceMcp({ canUseDevice: true, visitorFence })).toBe(false);
  });
});
