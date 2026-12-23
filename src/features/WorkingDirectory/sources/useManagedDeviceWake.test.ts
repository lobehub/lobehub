import { MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE } from '@lobechat/types';
import { renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { deviceService } from '@/services/device';

import { resetInflightWakes, useManagedDeviceWake } from './useManagedDeviceWake';

const sleepingCloud = {
  deviceId: 'cloud-1',
  identitySource: MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE,
  online: false,
  scope: 'personal' as const,
};

const refreshDevices = vi.fn(async () => [sleepingCloud]);

vi.mock('@/store/device/useDeviceList', () => ({
  useDeviceList: () => ({
    data: [sleepingCloud],
    error: undefined,
    isConfirmed: true,
    isLoading: false,
    isValidating: false,
    mutate: refreshDevices,
  }),
}));

vi.mock('@/services/device', () => ({
  deviceService: { wakeManagedDevice: vi.fn() },
}));

describe('useManagedDeviceWake', () => {
  beforeEach(() => {
    resetInflightWakes();
    vi.clearAllMocks();
    vi.mocked(deviceService.wakeManagedDevice).mockReturnValue(
      new Promise(() => {}) as unknown as ReturnType<typeof deviceService.wakeManagedDevice>,
    );
  });

  it('shares one wake request between surfaces that need the same machine', async () => {
    const first = renderHook(() => useManagedDeviceWake('cloud-1'));
    const second = renderHook(() => useManagedDeviceWake('cloud-1'));

    await waitFor(() => expect(first.result.current.status).toBe('waking'));
    expect(second.result.current.status).toBe('waking');
    expect(deviceService.wakeManagedDevice).toHaveBeenCalledTimes(1);
  });

  it('stops polling once the last surface waiting on the machine has left', async () => {
    vi.mocked(deviceService.wakeManagedDevice).mockResolvedValue({ success: true });
    const { unmount } = renderHook(() => useManagedDeviceWake('cloud-1'));
    await waitFor(() => expect(refreshDevices).toHaveBeenCalled());

    unmount();
    const callsAtLeave = refreshDevices.mock.calls.length;
    await new Promise((resolve) => setTimeout(resolve, 3500));

    // At most the poll already in flight finishes; no new loop iterations follow.
    expect(refreshDevices.mock.calls.length).toBeLessThanOrEqual(callsAtLeave + 1);
  }, 10_000);

  it('keeps the refusal reason when the wake is refused', async () => {
    vi.mocked(deviceService.wakeManagedDevice).mockRejectedValueOnce(
      new Error('MANAGED_DEVICE_FUNDS_EXHAUSTED'),
    );
    const { result } = renderHook(() => useManagedDeviceWake('cloud-1'));

    await waitFor(() => expect(result.current.status).toBe('failed'));
    expect(result.current.refusal).toBe('funds');
  });

  it('observes a sleeping cloud machine passively when autoWake is false until retry or another wake starts', async () => {
    const passive = renderHook(() => useManagedDeviceWake('cloud-1', { autoWake: false }));

    expect(passive.result.current.sleeping).toBe(true);
    expect(passive.result.current.status).toBe('ready');
    expect(deviceService.wakeManagedDevice).not.toHaveBeenCalled();

    // Another surface starting a wake transitions the passive observer into waking in lockstep.
    const active = renderHook(() => useManagedDeviceWake('cloud-1'));
    await waitFor(() => expect(active.result.current.status).toBe('waking'));
    await waitFor(() => expect(passive.result.current.status).toBe('waking'));
    expect(passive.result.current.sleeping).toBe(false);
    expect(deviceService.wakeManagedDevice).toHaveBeenCalledTimes(1);
  });

  it('lets retry join a wake another surface started and report its outcome', async () => {
    let rejectWake!: (cause: unknown) => void;
    vi.mocked(deviceService.wakeManagedDevice).mockReturnValue(
      new Promise((_, reject) => {
        rejectWake = reject;
      }) as unknown as ReturnType<typeof deviceService.wakeManagedDevice>,
    );
    const active = renderHook(() => useManagedDeviceWake('cloud-1'));
    const passive = renderHook(() => useManagedDeviceWake('cloud-1', { autoWake: false }));
    await waitFor(() => expect(passive.result.current.status).toBe('waking'));

    // A save queued behind that wake asks for it too: no second request is sent...
    passive.result.current.retry();
    await waitFor(() => expect(passive.result.current.status).toBe('waking'));
    expect(deviceService.wakeManagedDevice).toHaveBeenCalledTimes(1);

    // ...and when the shared wake is refused, the surface that queued the save hears it.
    rejectWake(new Error('MANAGED_DEVICE_QUOTA_EXCEEDED'));
    await waitFor(() => expect(active.result.current.status).toBe('failed'));
    await waitFor(() => expect(passive.result.current.status).toBe('failed'));
    expect(passive.result.current.refusal).toBe('quota');
  });

  it('starts waking when retry is called on a passive sleeping hook', async () => {
    const { result } = renderHook(() => useManagedDeviceWake('cloud-1', { autoWake: false }));
    expect(result.current.sleeping).toBe(true);

    result.current.retry();

    await waitFor(() => expect(result.current.status).toBe('waking'));
    expect(result.current.sleeping).toBe(false);
    expect(deviceService.wakeManagedDevice).toHaveBeenCalledTimes(1);
  });
});
