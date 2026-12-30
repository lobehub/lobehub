import type { LobeChatDatabase } from '@lobechat/database';
import { MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE } from '@lobechat/types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  findPersonalByDeviceId: vi.fn(),
  findWorkspaceDeviceById: vi.fn(),
  isAvailable: vi.fn(),
  queryDeviceList: vi.fn(),
  recordManagedDeviceOnlineWait: vi.fn(),
  recordManagedDeviceWakeRequest: vi.fn(),
  resolveWakeMetricAttributes: vi.fn(),
  wake: vi.fn(),
}));

vi.mock('@lobechat/observability-otel/modules/managed-device-wake', () => ({
  recordManagedDeviceOnlineWait: mocks.recordManagedDeviceOnlineWait,
  recordManagedDeviceWakeRequest: mocks.recordManagedDeviceWakeRequest,
}));

vi.mock('@/business/server/managedDevice', () => ({
  managedDeviceProvider: {
    isAvailable: mocks.isAvailable,
    listStates: vi.fn(),
    resolveWakeMetricAttributes: mocks.resolveWakeMetricAttributes,
    wake: mocks.wake,
  },
}));

vi.mock('@/database/models/device', () => ({
  DeviceModel: vi.fn().mockImplementation(function () {
    return {
      findPersonalByDeviceId: mocks.findPersonalByDeviceId,
      findWorkspaceDeviceById: mocks.findWorkspaceDeviceById,
    };
  }),
}));

vi.mock('./index', () => ({
  deviceGateway: { isConfigured: true, queryDeviceList: mocks.queryDeviceList },
}));

const {
  DEVICE_WAKING_ERROR_CODE,
  MANAGED_DEVICE_TOOL_CALL_WAIT_MS,
  MANAGED_DEVICE_WAKE_FAST_POLL_INTERVAL_MS,
  MANAGED_DEVICE_WAKE_MEDIUM_POLL_INTERVAL_MS,
  MANAGED_DEVICE_WAKE_POLL_INTERVAL_MS,
  MANAGED_DEVICE_WAKE_REPOKE_INTERVAL_MS,
  MANAGED_DEVICE_WAKE_REQUEST_TIMEOUT_MS,
  MANAGED_DEVICE_WAKE_TIMEOUT_MS,
  awaitManagedDeviceForToolCall,
  classifyManagedDeviceWakeError,
  findWakeableManagedDevices,
  getManagedDeviceWakePollIntervalMs,
  isDeviceUnreachableResult,
  requestManagedDeviceWake,
  startManagedDeviceForActivation,
  waitForManagedDeviceOnline,
  wakeManagedDevice,
  wakeManagedDeviceOrReason,
} = await import('./managedDeviceWake');

const db = {} as unknown as LobeChatDatabase;
const caller = { db, userId: 'user-1' };
const managedRow = (deviceId: string, workspaceId: string | null = null) => ({
  deviceId,
  identitySource: MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE,
  workspaceId,
});
const connectedRow = (deviceId: string) => ({
  deviceId,
  identitySource: 'machine-id',
  workspaceId: null,
});
const live = (deviceId: string) => ({ deviceId, online: true });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.isAvailable.mockResolvedValue(true);
  mocks.findPersonalByDeviceId.mockResolvedValue(undefined);
  mocks.findWorkspaceDeviceById.mockResolvedValue(undefined);
  mocks.queryDeviceList.mockResolvedValue([]);
  mocks.resolveWakeMetricAttributes.mockResolvedValue(undefined);
  mocks.wake.mockResolvedValue(undefined);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('findWakeableManagedDevices', () => {
  it('returns nothing and reads nothing when managed devices are not available', async () => {
    mocks.isAvailable.mockResolvedValue(false);

    await expect(findWakeableManagedDevices(caller, ['managed-a'])).resolves.toEqual([]);
    expect(mocks.findPersonalByDeviceId).not.toHaveBeenCalled();
    expect(mocks.queryDeviceList).not.toHaveBeenCalled();
  });

  it('keeps only offline managed devices, using the online set it is given', async () => {
    mocks.findPersonalByDeviceId.mockImplementation(async (deviceId: string) =>
      deviceId === 'device-x' ? connectedRow(deviceId) : managedRow(deviceId),
    );

    const result = await findWakeableManagedDevices(
      caller,
      ['managed-a', 'managed-online', 'device-x', undefined, 'managed-a'],
      ['managed-online'],
    );

    expect(result).toEqual([{ deviceId: 'managed-a', scope: 'personal' }]);
    expect(mocks.queryDeviceList).not.toHaveBeenCalled();
  });

  it('asks the gateway when no online set is given', async () => {
    mocks.findPersonalByDeviceId.mockImplementation(async (deviceId: string) =>
      managedRow(deviceId),
    );
    mocks.queryDeviceList.mockResolvedValue([live('managed-online')]);

    const result = await findWakeableManagedDevices(caller, ['managed-a', 'managed-online']);

    expect(result).toEqual([{ deviceId: 'managed-a', scope: 'personal' }]);
  });

  it('addresses a workspace managed device through its workspace pool', async () => {
    mocks.findWorkspaceDeviceById.mockResolvedValue(managedRow('managed-w', 'ws-1'));

    const result = await findWakeableManagedDevices({ ...caller, workspaceId: 'ws-1' }, [
      'managed-w',
    ]);

    expect(result).toEqual([{ deviceId: 'managed-w', scope: 'workspace', workspaceId: 'ws-1' }]);
    expect(mocks.queryDeviceList).toHaveBeenCalledWith('user-1', 'ws-1');
  });
});

describe('wakeManagedDevice', () => {
  it('passes the owner scope of the device to the provider and reports the acceptance', async () => {
    await expect(
      wakeManagedDevice('user-1', {
        deviceId: 'managed-w',
        scope: 'workspace',
        workspaceId: 'ws-1',
      }),
    ).resolves.toBe(true);

    expect(mocks.wake).toHaveBeenCalledWith({ userId: 'user-1', workspaceId: 'ws-1' }, 'managed-w');
  });

  it('logs a refused wake instead of throwing', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    mocks.wake.mockRejectedValue(new Error('quota'));

    await expect(
      wakeManagedDevice('user-1', { deviceId: 'managed-a', scope: 'personal' }),
    ).resolves.toBe(false);
    expect(mocks.wake).toHaveBeenCalledWith({ userId: 'user-1' }, 'managed-a');
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
  });

  it.each([
    ['funds', Object.assign(new Error('no funds'), { wakeRefusal: 'funds' })],
    ['quota', Object.assign(new Error('full'), { wakeRefusal: 'quota' })],
    ['provider_error', new Error('boom')],
  ])('tells a caller that asks why the wake failed: %s', async (reason, error) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const target = { deviceId: 'managed-a', scope: 'personal' as const };
    mocks.wake.mockRejectedValueOnce(error);

    await expect(wakeManagedDeviceOrReason('user-1', target)).resolves.toBe(reason);
    mocks.wake.mockResolvedValueOnce(undefined);
    await expect(wakeManagedDeviceOrReason('user-1', target)).resolves.toBeUndefined();
    warn.mockRestore();
  });

  it('gives up on a wake request that hangs', async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    mocks.wake.mockReturnValue(new Promise(() => {}));

    const pending = wakeManagedDevice('user-1', { deviceId: 'managed-a', scope: 'personal' });
    await vi.advanceTimersByTimeAsync(MANAGED_DEVICE_WAKE_REQUEST_TIMEOUT_MS);

    await expect(pending).resolves.toBe(false);
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
  });
});

describe('requestManagedDeviceWake', () => {
  it('wakes a managed device the caller can see and reports the acceptance', async () => {
    mocks.findPersonalByDeviceId.mockResolvedValue(managedRow('managed-a'));

    await expect(requestManagedDeviceWake(caller, 'managed-a')).resolves.toBe('accepted');
    expect(mocks.wake).toHaveBeenCalledWith({ userId: 'user-1' }, 'managed-a');
  });

  it('never wakes an ordinary connected device', async () => {
    mocks.findPersonalByDeviceId.mockResolvedValue(connectedRow('desktop-a'));

    await expect(requestManagedDeviceWake(caller, 'desktop-a')).resolves.toBe('not-managed');
    expect(mocks.wake).not.toHaveBeenCalled();
  });

  it('passes a refused wake to the caller', async () => {
    mocks.findPersonalByDeviceId.mockResolvedValue(managedRow('managed-a'));
    mocks.wake.mockRejectedValue(new Error('limit reached'));

    await expect(requestManagedDeviceWake(caller, 'managed-a')).rejects.toThrow('limit reached');
  });
});

describe('waitForManagedDeviceOnline', () => {
  const target = { deviceId: 'managed-a', scope: 'personal' } as const;

  it('resolves true once the device comes online within the timeout', async () => {
    vi.useFakeTimers();
    mocks.queryDeviceList
      .mockResolvedValueOnce([])
      .mockRejectedValueOnce(new Error('gateway blip'))
      .mockResolvedValueOnce([])
      .mockResolvedValue([live('managed-a')]);

    const pending = waitForManagedDeviceOnline('user-1', target);
    await vi.advanceTimersByTimeAsync(MANAGED_DEVICE_WAKE_POLL_INTERVAL_MS * 3);

    await expect(pending).resolves.toBe(true);
    expect(mocks.queryDeviceList).toHaveBeenCalledTimes(4);
    expect(mocks.queryDeviceList).toHaveBeenCalledWith('user-1', undefined);
  });

  it('resolves false when the device stays offline until the timeout and re-pokes wake mid-wait', async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const pending = waitForManagedDeviceOnline('user-1', target, { source: 'hetero_dispatch' });
    await vi.advanceTimersByTimeAsync(MANAGED_DEVICE_WAKE_TIMEOUT_MS);

    await expect(pending).resolves.toBe(false);
    // Adaptive schedule over 240 s: initial poll + 20 polls (0..10s @ 500ms) +
    // 20 polls (10..30s @ 1000ms) + 105 polls (30..240s @ 2000ms) = 146 polls.
    expect(mocks.queryDeviceList).toHaveBeenCalledTimes(146);
    // Re-pokes wake at 60 s, 120 s, and 180 s (skips 240 s since no wait budget remains).
    expect(mocks.wake).toHaveBeenCalledTimes(3);
    expect(mocks.wake).toHaveBeenCalledWith({ userId: 'user-1' }, 'managed-a');
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
  });

  it('stops mid-wait re-poking after a terminal wake refusal while still allowing the device to connect', async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    mocks.wake.mockRejectedValue(Object.assign(new Error('quota'), { wakeRefusal: 'quota' }));

    const pending = waitForManagedDeviceOnline('user-1', target, {
      source: 'hetero_dispatch',
      timeoutMs: MANAGED_DEVICE_WAKE_REPOKE_INTERVAL_MS * 3,
    });
    await vi.advanceTimersByTimeAsync(MANAGED_DEVICE_WAKE_REPOKE_INTERVAL_MS * 3);

    await expect(pending).resolves.toBe(false);
    // Only the first repoke at 60 s ran; after 'quota' refusal, 120 s was skipped.
    expect(mocks.wake).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it('can opt out of mid-wait wake re-pokes', async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const pending = waitForManagedDeviceOnline('user-1', target, {
      rewakeOnStall: false,
      timeoutMs: MANAGED_DEVICE_WAKE_REPOKE_INTERVAL_MS * 2,
    });
    await vi.advanceTimersByTimeAsync(MANAGED_DEVICE_WAKE_REPOKE_INTERVAL_MS * 2);

    await expect(pending).resolves.toBe(false);
    expect(mocks.wake).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it('detects a fast-waking device within the 500 ms adaptive fast poll window', async () => {
    vi.useFakeTimers();
    mocks.queryDeviceList.mockResolvedValueOnce([]).mockResolvedValue([live('managed-a')]);

    const pending = waitForManagedDeviceOnline('user-1', target);
    await vi.advanceTimersByTimeAsync(MANAGED_DEVICE_WAKE_FAST_POLL_INTERVAL_MS);

    await expect(pending).resolves.toBe(true);
    expect(mocks.queryDeviceList).toHaveBeenCalledTimes(2);
    expect(getManagedDeviceWakePollIntervalMs(0)).toBe(MANAGED_DEVICE_WAKE_FAST_POLL_INTERVAL_MS);
    expect(getManagedDeviceWakePollIntervalMs(15_000)).toBe(
      MANAGED_DEVICE_WAKE_MEDIUM_POLL_INTERVAL_MS,
    );
    expect(getManagedDeviceWakePollIntervalMs(35_000)).toBe(MANAGED_DEVICE_WAKE_POLL_INTERVAL_MS);
  });

  it('ends early when the caller stops waiting', async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const shouldStop = vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true);

    const pending = waitForManagedDeviceOnline('user-1', target, { shouldStop });
    await vi.advanceTimersByTimeAsync(MANAGED_DEVICE_WAKE_POLL_INTERVAL_MS);

    await expect(pending).resolves.toBe(false);
    expect(mocks.queryDeviceList).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });
});

describe('isDeviceUnreachableResult', () => {
  it('matches only failures where the device has no live connection', () => {
    expect(isDeviceUnreachableResult({ error: 'DEVICE_OFFLINE', success: false })).toBe(true);
    expect(
      isDeviceUnreachableResult({ errorData: { code: 'DEVICE_NOT_FOUND' }, success: false }),
    ).toBe(true);
    expect(isDeviceUnreachableResult({ error: 'File not found', success: false })).toBe(false);
    expect(isDeviceUnreachableResult({ error: 'DEVICE_OFFLINE', success: true })).toBe(false);
  });
});

describe('awaitManagedDeviceForToolCall', () => {
  it('waits after an accepted wake and returns DEVICE_WAKING with a retry hint', async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    mocks.findPersonalByDeviceId.mockResolvedValue(managedRow('managed-a'));

    const settled = vi.fn();
    const pending = awaitManagedDeviceForToolCall(caller, 'managed-a');
    void pending.then(settled);
    await vi.advanceTimersByTimeAsync(0);

    expect(settled).not.toHaveBeenCalled();
    expect(mocks.queryDeviceList.mock.calls.length).toBeGreaterThan(1);

    await vi.advanceTimersByTimeAsync(MANAGED_DEVICE_TOOL_CALL_WAIT_MS);
    const result = await pending;

    expect(mocks.wake).toHaveBeenCalledWith({ userId: 'user-1' }, 'managed-a');
    expect(result).toMatchObject({
      error: {
        code: DEVICE_WAKING_ERROR_CODE,
        deviceId: 'managed-a',
        retryAfterSeconds: expect.any(Number),
      },
      success: false,
    });
    expect(typeof result === 'object' && result.content).toContain('Retry');
    expect(settled).toHaveBeenCalledWith(
      expect.objectContaining({
        error: expect.objectContaining({ code: DEVICE_WAKING_ERROR_CODE }),
      }),
    );
    warn.mockRestore();
  });

  it('answers online when the device connects during the wait', async () => {
    vi.useFakeTimers();
    mocks.findPersonalByDeviceId.mockResolvedValue(managedRow('managed-a'));
    mocks.queryDeviceList
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValue([live('managed-a')]);

    const pending = awaitManagedDeviceForToolCall(caller, 'managed-a');
    await vi.advanceTimersByTimeAsync(MANAGED_DEVICE_WAKE_POLL_INTERVAL_MS);

    await expect(pending).resolves.toBe('online');
  });

  it('returns at once without waiting when the provider refuses the wake', async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    mocks.findPersonalByDeviceId.mockResolvedValue(managedRow('managed-a'));
    mocks.wake.mockRejectedValue(new Error('device is being deleted'));

    const settled = vi.fn();
    void awaitManagedDeviceForToolCall(caller, 'managed-a').then(settled);
    await vi.advanceTimersByTimeAsync(0);

    expect(settled).toHaveBeenCalledWith(undefined);
    expect(mocks.wake).toHaveBeenCalledOnce();
    // Only the online check before the wake; the wait loop never polls.
    expect(mocks.queryDeviceList).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
    warn.mockRestore();
  });

  it('leaves ordinary devices alone', async () => {
    mocks.findPersonalByDeviceId.mockResolvedValueOnce(connectedRow('device-x'));

    await expect(awaitManagedDeviceForToolCall(caller, 'device-x')).resolves.toBeUndefined();
    expect(mocks.wake).not.toHaveBeenCalled();
  });
});

describe('startManagedDeviceForActivation', () => {
  it('starts a sleeping managed device without waiting for it to connect', async () => {
    mocks.findPersonalByDeviceId.mockResolvedValue(managedRow('managed-a'));

    await expect(startManagedDeviceForActivation(caller, 'managed-a')).resolves.toBe('starting');
    expect(mocks.wake).toHaveBeenCalledWith({ userId: 'user-1' }, 'managed-a');
    // One presence read before the wake; no polling for it to come online.
    expect(mocks.queryDeviceList).toHaveBeenCalledTimes(1);
  });

  it('answers online without waking a managed device that is connected', async () => {
    mocks.findPersonalByDeviceId.mockResolvedValue(managedRow('managed-a'));
    mocks.queryDeviceList.mockResolvedValue([live('managed-a')]);

    await expect(startManagedDeviceForActivation(caller, 'managed-a')).resolves.toBe('online');
    expect(mocks.wake).not.toHaveBeenCalled();
  });

  it('reports nothing when the provider refuses the wake', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    mocks.findPersonalByDeviceId.mockResolvedValue(managedRow('managed-a'));
    mocks.wake.mockRejectedValue(new Error('device is being deleted'));

    await expect(startManagedDeviceForActivation(caller, 'managed-a')).resolves.toBeUndefined();
  });

  it('leaves ordinary devices alone', async () => {
    mocks.findPersonalByDeviceId.mockResolvedValue(connectedRow('desktop-a'));

    await expect(startManagedDeviceForActivation(caller, 'desktop-a')).resolves.toBeUndefined();
    expect(mocks.wake).not.toHaveBeenCalled();
  });
});

describe('wake and online-wait telemetry', () => {
  it('classifies refusals, timeouts, not-found, and provider errors into bounded labels', () => {
    expect(
      classifyManagedDeviceWakeError(Object.assign(new Error('quota'), { wakeRefusal: 'quota' })),
    ).toEqual({ reason: 'quota', result: 'refused' });
    expect(
      classifyManagedDeviceWakeError(Object.assign(new Error('funds'), { wakeRefusal: 'funds' })),
    ).toEqual({ reason: 'funds', result: 'refused' });
    expect(
      classifyManagedDeviceWakeError(
        new Error('upstream timed out', {
          cause: Object.assign(new Error('aborted'), { name: 'TimeoutError' }),
        }),
      ),
    ).toEqual({ reason: 'timeout', result: 'timeout' });
    expect(
      classifyManagedDeviceWakeError(
        Object.assign(new Error('missing'), { name: 'ManagedDeviceNotFoundError' }),
      ),
    ).toEqual({ reason: 'not_found', result: 'error' });
    expect(classifyManagedDeviceWakeError(new Error('502 bad gateway'))).toEqual({
      reason: 'provider_error',
      result: 'error',
    });
  });

  it('records accepted wake requests with source, scope, duration, and provider attributes', async () => {
    mocks.resolveWakeMetricAttributes.mockResolvedValue({ tier: 'dedicated' });

    await expect(
      wakeManagedDevice(
        'user-1',
        { deviceId: 'managed-w', scope: 'workspace', workspaceId: 'ws-1' },
        { source: 'hetero_dispatch' },
      ),
    ).resolves.toBe(true);
    await vi.waitFor(() => {
      expect(mocks.recordManagedDeviceWakeRequest).toHaveBeenCalledWith({
        durationMs: expect.any(Number),
        extraAttributes: { tier: 'dedicated' },
        reason: 'none',
        result: 'accepted',
        scope: 'workspace',
        source: 'hetero_dispatch',
      });
    });
  });

  it('does not block wake or online-wait callers when provider attribute lookup stalls', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    mocks.resolveWakeMetricAttributes.mockReturnValue(new Promise(() => {}));
    mocks.findPersonalByDeviceId.mockResolvedValue(managedRow('managed-a'));
    mocks.queryDeviceList.mockResolvedValue([live('managed-a')]);

    await expect(
      wakeManagedDevice(
        'user-1',
        { deviceId: 'managed-a', scope: 'personal' },
        { source: 'hetero_dispatch' },
      ),
    ).resolves.toBe(true);
    await expect(requestManagedDeviceWake(caller, 'managed-a')).resolves.toBe('accepted');

    mocks.wake.mockRejectedValueOnce(new Error('provider down'));
    await expect(requestManagedDeviceWake(caller, 'managed-a')).rejects.toThrow('provider down');

    await expect(
      waitForManagedDeviceOnline(
        'user-1',
        { deviceId: 'managed-a', scope: 'personal' },
        { source: 'hetero_dispatch' },
      ),
    ).resolves.toBe(true);
    warn.mockRestore();
  });

  it('records refused and timed-out wake requests', async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    mocks.wake.mockRejectedValueOnce(
      Object.assign(new Error('no balance'), { wakeRefusal: 'funds' }),
    );

    await expect(
      wakeManagedDevice(
        'user-1',
        { deviceId: 'managed-a', scope: 'personal' },
        { source: 'channel_dispatch' },
      ),
    ).resolves.toBe(false);

    await vi.waitFor(() => {
      expect(mocks.recordManagedDeviceWakeRequest).toHaveBeenCalledWith({
        durationMs: expect.any(Number),
        extraAttributes: undefined,
        reason: 'funds',
        result: 'refused',
        scope: 'personal',
        source: 'channel_dispatch',
      });
    });

    mocks.wake.mockReturnValueOnce(new Promise(() => {}));
    const pending = wakeManagedDevice(
      'user-1',
      { deviceId: 'managed-a', scope: 'personal' },
      { source: 'run_prewake' },
    );
    await vi.advanceTimersByTimeAsync(MANAGED_DEVICE_WAKE_REQUEST_TIMEOUT_MS);
    await expect(pending).resolves.toBe(false);
    await Promise.resolve();

    expect(mocks.recordManagedDeviceWakeRequest).toHaveBeenLastCalledWith({
      durationMs: MANAGED_DEVICE_WAKE_REQUEST_TIMEOUT_MS,
      extraAttributes: undefined,
      reason: 'timeout',
      result: 'timeout',
      scope: 'personal',
      source: 'run_prewake',
    });
    warn.mockRestore();
  });

  it('records manual wakes and skips telemetry for non-managed devices', async () => {
    mocks.findPersonalByDeviceId.mockResolvedValueOnce(connectedRow('desktop-a'));
    await expect(requestManagedDeviceWake(caller, 'desktop-a')).resolves.toBe('not-managed');
    expect(mocks.recordManagedDeviceWakeRequest).not.toHaveBeenCalled();

    mocks.findPersonalByDeviceId.mockResolvedValueOnce(managedRow('managed-a'));
    await expect(requestManagedDeviceWake(caller, 'managed-a')).resolves.toBe('accepted');
    await vi.waitFor(() => {
      expect(mocks.recordManagedDeviceWakeRequest).toHaveBeenCalledWith({
        durationMs: expect.any(Number),
        extraAttributes: undefined,
        reason: 'none',
        result: 'accepted',
        scope: 'personal',
        source: 'manual',
      });
    });
  });

  it('records online, timeout, and stopped online-wait outcomes', async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const target = { deviceId: 'managed-a', scope: 'personal' } as const;
    mocks.resolveWakeMetricAttributes.mockReturnValue({ tier: 'dedicated' });

    mocks.queryDeviceList.mockResolvedValueOnce([]).mockResolvedValueOnce([live('managed-a')]);
    const onlinePending = waitForManagedDeviceOnline('user-1', target, {
      source: 'hetero_dispatch',
    });
    await vi.advanceTimersByTimeAsync(MANAGED_DEVICE_WAKE_FAST_POLL_INTERVAL_MS);
    await expect(onlinePending).resolves.toBe(true);
    expect(mocks.recordManagedDeviceOnlineWait).toHaveBeenCalledWith({
      durationMs: MANAGED_DEVICE_WAKE_FAST_POLL_INTERVAL_MS,
      extraAttributes: { tier: 'dedicated' },
      result: 'online',
      scope: 'personal',
      source: 'hetero_dispatch',
    });

    const stoppedPending = waitForManagedDeviceOnline('user-1', target, {
      shouldStop: async () => true,
      source: 'hetero_dispatch',
    });
    await expect(stoppedPending).resolves.toBe(false);
    expect(mocks.recordManagedDeviceOnlineWait).toHaveBeenCalledWith({
      durationMs: 0,
      extraAttributes: { tier: 'dedicated' },
      result: 'stopped',
      scope: 'personal',
      source: 'hetero_dispatch',
    });

    mocks.queryDeviceList.mockResolvedValue([]);
    const timeoutPending = waitForManagedDeviceOnline('user-1', target, {
      source: 'provisioning',
      timeoutMs: MANAGED_DEVICE_WAKE_POLL_INTERVAL_MS * 2,
    });
    await vi.advanceTimersByTimeAsync(MANAGED_DEVICE_WAKE_POLL_INTERVAL_MS * 2);
    await expect(timeoutPending).resolves.toBe(false);
    expect(mocks.recordManagedDeviceOnlineWait).toHaveBeenLastCalledWith({
      durationMs: MANAGED_DEVICE_WAKE_POLL_INTERVAL_MS * 2,
      extraAttributes: { tier: 'dedicated' },
      result: 'timeout',
      scope: 'personal',
      source: 'provisioning',
    });
    warn.mockRestore();
  });

  it('records tool_call and device_activate sources and ignores attribute lookup failures', async () => {
    vi.useFakeTimers();
    mocks.findPersonalByDeviceId.mockResolvedValue(managedRow('managed-a'));
    mocks.resolveWakeMetricAttributes.mockRejectedValue(new Error('db unreachable'));
    mocks.queryDeviceList.mockResolvedValueOnce([]).mockResolvedValueOnce([live('managed-a')]);

    const pending = awaitManagedDeviceForToolCall(caller, 'managed-a');
    await vi.advanceTimersByTimeAsync(0);
    await expect(pending).resolves.toBe('online');
    await Promise.resolve();

    expect(mocks.recordManagedDeviceWakeRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        extraAttributes: undefined,
        result: 'accepted',
        source: 'tool_call',
      }),
    );
    expect(mocks.recordManagedDeviceOnlineWait).toHaveBeenCalledWith(
      expect.objectContaining({
        extraAttributes: undefined,
        result: 'online',
        source: 'tool_call',
      }),
    );

    mocks.queryDeviceList.mockResolvedValueOnce([]);
    await expect(startManagedDeviceForActivation(caller, 'managed-a')).resolves.toBe('starting');
    await Promise.resolve();
    expect(mocks.recordManagedDeviceWakeRequest).toHaveBeenLastCalledWith(
      expect.objectContaining({
        result: 'accepted',
        source: 'device_activate',
      }),
    );
  });
});
