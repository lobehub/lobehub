import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  MANAGED_DEVICE_ONLINE_WAIT_DURATION_METRIC,
  MANAGED_DEVICE_WAKE_METER_NAME,
  MANAGED_DEVICE_WAKE_REQUEST_DURATION_METRIC,
  recordManagedDeviceOnlineWait,
  recordManagedDeviceWakeRequest,
} from '.';

const mocks = vi.hoisted(() => {
  const counters = new Map<string, { add: ReturnType<typeof vi.fn> }>();
  const histograms = new Map<string, { record: ReturnType<typeof vi.fn> }>();
  const getMeter = vi.fn(() => ({
    createCounter: (name: string) => {
      const counter = { add: vi.fn() };
      counters.set(name, counter);
      return counter;
    },
    createHistogram: (name: string) => {
      const histogram = { record: vi.fn() };
      histograms.set(name, histogram);
      return histogram;
    },
  }));
  return { counters, getMeter, histograms };
});

vi.mock('@opentelemetry/api', () => ({
  diag: { error: vi.fn() },
  metrics: {
    getMeter: mocks.getMeter,
  },
}));

describe('managed device wake metrics', () => {
  beforeEach(() => {
    for (const counter of mocks.counters.values()) counter.add.mockClear();
    for (const histogram of mocks.histograms.values()) histogram.record.mockClear();
  });

  it('records wake requests and duration with bounded attributes and provider tags', () => {
    recordManagedDeviceWakeRequest({
      durationMs: 420,
      extraAttributes: { tier: 'dedicated' },
      reason: 'none',
      result: 'accepted',
      scope: 'personal',
      source: 'hetero_dispatch',
    });

    expect(mocks.getMeter).toHaveBeenCalledWith(MANAGED_DEVICE_WAKE_METER_NAME);
    expect(mocks.counters.get('managed_device_wake_requests_total')?.add).toHaveBeenCalledWith(1, {
      reason: 'none',
      result: 'accepted',
      scope: 'personal',
      source: 'hetero_dispatch',
      tier: 'dedicated',
    });
    expect(
      mocks.histograms.get(MANAGED_DEVICE_WAKE_REQUEST_DURATION_METRIC)?.record,
    ).toHaveBeenCalledWith(420, {
      result: 'accepted',
      scope: 'personal',
      source: 'hetero_dispatch',
      tier: 'dedicated',
    });
  });

  it('keeps core attributes authoritative over extraAttributes', () => {
    recordManagedDeviceWakeRequest({
      durationMs: -10,
      extraAttributes: {
        reason: 'spoofed',
        result: 'spoofed',
        scope: 'spoofed',
        source: 'spoofed',
      },
      reason: 'quota',
      result: 'refused',
      scope: 'workspace',
      source: 'manual',
    });

    expect(mocks.counters.get('managed_device_wake_requests_total')?.add).toHaveBeenCalledWith(1, {
      reason: 'quota',
      result: 'refused',
      scope: 'workspace',
      source: 'manual',
    });
    expect(
      mocks.histograms.get(MANAGED_DEVICE_WAKE_REQUEST_DURATION_METRIC)?.record,
    ).toHaveBeenCalledWith(0, {
      result: 'refused',
      scope: 'workspace',
      source: 'manual',
    });
  });

  it('records online waits and latency by outcome', () => {
    recordManagedDeviceOnlineWait({
      durationMs: 32_500,
      extraAttributes: { tier: 'dedicated' },
      result: 'online',
      scope: 'workspace',
      source: 'tool_call',
    });

    expect(mocks.counters.get('managed_device_online_waits_total')?.add).toHaveBeenCalledWith(1, {
      result: 'online',
      scope: 'workspace',
      source: 'tool_call',
      tier: 'dedicated',
    });
    expect(
      mocks.histograms.get(MANAGED_DEVICE_ONLINE_WAIT_DURATION_METRIC)?.record,
    ).toHaveBeenCalledWith(32_500, {
      result: 'online',
      scope: 'workspace',
      source: 'tool_call',
      tier: 'dedicated',
    });
  });

  it('swallows telemetry errors so wake execution is unaffected', () => {
    recordManagedDeviceOnlineWait({
      durationMs: 1000,
      result: 'timeout',
      scope: 'personal',
      source: 'hetero_dispatch',
    });
    const add = mocks.counters.get('managed_device_online_waits_total')!.add;
    add.mockClear();
    add.mockImplementationOnce(() => {
      throw new Error('otel unavailable');
    });

    expect(() =>
      recordManagedDeviceOnlineWait({
        durationMs: 1000,
        result: 'timeout',
        scope: 'personal',
        source: 'hetero_dispatch',
      }),
    ).not.toThrow();
  });
});
