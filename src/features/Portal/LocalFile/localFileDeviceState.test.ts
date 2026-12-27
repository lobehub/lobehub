import { MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE } from '@lobechat/types';
import { beforeEach, describe, expect, it } from 'vitest';

import {
  consumeLocalFileExplicitOpen,
  EXPLICIT_OPEN_WINDOW_MS,
  markLocalFileExplicitlyOpened,
  resetExplicitlyOpenedLocalFiles,
} from './explicitOpenTracker';
import { resolveLocalFileUnavailableReason } from './localFileDeviceState';

describe('resolveLocalFileUnavailableReason', () => {
  it('distinguishes sleeping, waking, refused, and stalled cloud machines from generic errors', () => {
    const base = {
      device: { identitySource: MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE, online: false },
      deviceConfirmed: true,
      deviceId: 'cloud-1',
    };

    expect(
      resolveLocalFileUnavailableReason({
        ...base,
        wake: { sleeping: true, status: 'ready' },
      }),
    ).toBe('cloud-sleeping');

    expect(
      resolveLocalFileUnavailableReason({
        ...base,
        wake: { sleeping: false, status: 'waking' },
      }),
    ).toBe('cloud-waking');

    expect(
      resolveLocalFileUnavailableReason({
        ...base,
        wake: { refusal: 'funds', sleeping: false, status: 'failed' },
      }),
    ).toBe('cloud-wake-refused-funds');

    expect(
      resolveLocalFileUnavailableReason({
        ...base,
        wake: { refusal: 'quota', sleeping: false, status: 'failed' },
      }),
    ).toBe('cloud-wake-refused-quota');

    expect(
      resolveLocalFileUnavailableReason({
        ...base,
        wake: { sleeping: false, status: 'starting' },
      }),
    ).toBe('cloud-wake-slow');
  });

  it('reports device-offline for an offline personal machine and error once online', () => {
    expect(
      resolveLocalFileUnavailableReason({
        device: { identitySource: 'machine-id', online: false },
        deviceConfirmed: true,
        deviceId: 'macbook-1',
        wake: { status: 'ready' },
      }),
    ).toBe('device-offline');

    expect(
      resolveLocalFileUnavailableReason({
        device: { identitySource: MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE, online: true },
        deviceConfirmed: true,
        deviceId: 'cloud-1',
        wake: { status: 'ready' },
      }),
    ).toBe('error');
  });
});

describe('explicitOpenTracker', () => {
  beforeEach(() => {
    resetExplicitlyOpenedLocalFiles();
  });

  it('consumes explicit-open marks once and expires stale marks outside the window', () => {
    expect(consumeLocalFileExplicitOpen('tab-restored', 1000)).toBe(false);

    markLocalFileExplicitlyOpened('tab-clicked', 1000);
    expect(consumeLocalFileExplicitOpen('tab-clicked', 1000 + EXPLICIT_OPEN_WINDOW_MS)).toBe(true);
    // Subsequent passive topic switches find no mark left
    expect(consumeLocalFileExplicitOpen('tab-clicked', 1000 + EXPLICIT_OPEN_WINDOW_MS)).toBe(false);

    markLocalFileExplicitlyOpened('tab-stale', 2000);
    expect(consumeLocalFileExplicitOpen('tab-stale', 2000 + EXPLICIT_OPEN_WINDOW_MS + 1)).toBe(
      false,
    );
  });
});
