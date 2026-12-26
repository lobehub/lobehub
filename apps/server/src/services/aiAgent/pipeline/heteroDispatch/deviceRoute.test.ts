import type { LobeChatDatabase } from '@lobechat/database';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { readHeteroDeviceRoute, recordHeteroDeviceRoute } from './deviceRoute';

const { mergeMetadata } = vi.hoisted(() => ({ mergeMetadata: vi.fn() }));

vi.mock('@/database/models/agentOperation', () => ({
  AgentOperationModel: class {
    mergeMetadata = mergeMetadata;
  },
}));

const scope = { db: {} as LobeChatDatabase, userId: 'user-1' };

describe('recordHeteroDeviceRoute', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-13T07:00:00.000Z'));
    mergeMetadata.mockReset().mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('stamps the route with the time it was recorded', async () => {
    await recordHeteroDeviceRoute(scope, 'op-1', { deviceId: 'dev-1', heteroType: 'claude-code' });

    expect(mergeMetadata).toHaveBeenCalledWith('op-1', {
      heteroDeviceRoute: {
        deviceId: 'dev-1',
        dispatchedAt: '2026-12-13T07:00:00.000Z',
        heteroType: 'claude-code',
      },
    });
  });

  it('keeps a dispatch time the caller already has', async () => {
    await recordHeteroDeviceRoute(scope, 'op-1', {
      deviceId: 'dev-1',
      dispatchedAt: '2026-12-13T06:59:00.000Z',
      heteroType: 'claude-code',
    });

    expect(mergeMetadata.mock.calls[0][1].heteroDeviceRoute.dispatchedAt).toBe(
      '2026-12-13T06:59:00.000Z',
    );
  });

  it('never throws when the write fails', async () => {
    mergeMetadata.mockRejectedValue(new Error('db down'));

    await expect(
      recordHeteroDeviceRoute(scope, 'op-1', { deviceId: 'dev-1', heteroType: 'claude-code' }),
    ).resolves.toBeUndefined();
  });
});

describe('readHeteroDeviceRoute', () => {
  it('reads a recorded route, dispatch time included', () => {
    expect(
      readHeteroDeviceRoute({
        heteroDeviceRoute: {
          deviceId: 'dev-1',
          dispatchedAt: '2026-12-13T07:00:00.000Z',
          heteroType: 'codex',
        },
      }),
    ).toEqual({ deviceId: 'dev-1', dispatchedAt: '2026-12-13T07:00:00.000Z', heteroType: 'codex' });
  });

  it('ignores metadata without a route', () => {
    expect(readHeteroDeviceRoute({})).toBeUndefined();
    expect(readHeteroDeviceRoute(null)).toBeUndefined();
  });
});
