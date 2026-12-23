import { MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import { resolveFilesEmptyState, resolveFilesFooterNotice } from './filesDeviceState';

describe('filesDeviceState', () => {
  const sleepingCloud = {
    device: { identitySource: MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE, online: false },
    deviceConfirmed: true,
    deviceId: 'cloud-1',
  };

  it('shows cloud-sleeping or cloud-waking instead of refresh-failed on cached trees', () => {
    expect(
      resolveFilesFooterNotice({
        ...sleepingCloud,
        dataTruncated: false,
        folderTruncatedCount: 0,
        showsPartialIndex: true,
        showsRefreshFailure: true,
        wake: { sleeping: true, status: 'ready' },
      }),
    ).toBe('cloud-sleeping');

    expect(
      resolveFilesFooterNotice({
        ...sleepingCloud,
        dataTruncated: false,
        folderTruncatedCount: 0,
        showsPartialIndex: false,
        showsRefreshFailure: true,
        wake: { sleeping: false, status: 'waking' },
      }),
    ).toBe('cloud-waking');
  });

  it('distinguishes offline non-cloud devices from online refresh failures', () => {
    expect(
      resolveFilesFooterNotice({
        dataTruncated: false,
        device: { identitySource: 'machine-id', online: false },
        deviceConfirmed: true,
        deviceId: 'desktop-1',
        folderTruncatedCount: 0,
        showsPartialIndex: false,
        showsRefreshFailure: true,
        wake: { status: 'ready' },
      }),
    ).toBe('device-offline');

    expect(
      resolveFilesFooterNotice({
        dataTruncated: false,
        device: { identitySource: MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE, online: true },
        deviceConfirmed: true,
        deviceId: 'cloud-1',
        folderTruncatedCount: 0,
        showsPartialIndex: false,
        showsRefreshFailure: true,
        wake: { status: 'ready' },
      }),
    ).toBe('refresh-failed');
  });

  it('resolves empty states for sleeping and wake-refused cloud machines before unreadable fallback', () => {
    expect(
      resolveFilesEmptyState({
        ...sleepingCloud,
        hasDisplayFilter: false,
        hasError: true,
        wake: { sleeping: true, status: 'ready' },
      }),
    ).toBe('cloud-sleeping');

    expect(
      resolveFilesEmptyState({
        ...sleepingCloud,
        hasDisplayFilter: false,
        hasError: true,
        wake: { refusal: 'funds', sleeping: false, status: 'failed' },
      }),
    ).toBe('cloud-wake-refused-funds');

    expect(
      resolveFilesEmptyState({
        ...sleepingCloud,
        hasDisplayFilter: false,
        hasError: true,
        wake: { refusal: 'quota', sleeping: false, status: 'failed' },
      }),
    ).toBe('cloud-wake-refused-quota');

    expect(
      resolveFilesFooterNotice({
        ...sleepingCloud,
        dataTruncated: false,
        folderTruncatedCount: 0,
        showsPartialIndex: false,
        showsRefreshFailure: true,
        wake: { refusal: 'funds', sleeping: false, status: 'failed' },
      }),
    ).toBe('cloud-wake-refused-funds');

    expect(
      resolveFilesEmptyState({
        device: { identitySource: MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE, online: true },
        deviceConfirmed: true,
        deviceId: 'cloud-1',
        hasDisplayFilter: false,
        hasError: true,
        wake: { status: 'ready' },
      }),
    ).toBe('unreadable');
    expect(
      resolveFilesFooterNotice({
        ...sleepingCloud,
        dataTruncated: false,
        folderTruncatedCount: 0,
        hasEntries: false,
        showsPartialIndex: false,
        showsRefreshFailure: true,
        wake: { sleeping: true, status: 'ready' },
      }),
    ).toBeNull();
  });
});
