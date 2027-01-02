import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  formatTaskAutomation,
  resolveDeviceFlag,
  toCreateAutomation,
  toEditAutomation,
} from './automation';

const { mockResolveLocalDeviceId } = vi.hoisted(() => ({ mockResolveLocalDeviceId: vi.fn() }));

vi.mock('../../utils/device', () => ({ resolveLocalDeviceId: mockResolveLocalDeviceId }));

describe('toCreateAutomation', () => {
  it('sends nothing without automation flags', () => {
    expect(toCreateAutomation({})).toBeUndefined();
    expect(toCreateAutomation({ automation: 'none' })).toBeUndefined();
  });

  it('infers schedule mode from --cron and keeps the timezone', () => {
    expect(toCreateAutomation({ cron: '0 9 * * 1-5', timezone: 'Asia/Singapore' })).toEqual({
      automationMode: 'schedule',
      schedulePattern: '0 9 * * 1-5',
      scheduleTimezone: 'Asia/Singapore',
    });
  });

  it('infers heartbeat mode from --heartbeat-interval', () => {
    expect(toCreateAutomation({ heartbeatInterval: '28800' })).toEqual({
      automationMode: 'heartbeat',
      heartbeatInterval: 28_800,
    });
    expect(toCreateAutomation({ automation: 'Heartbeat', heartbeatInterval: '600' })).toEqual({
      automationMode: 'heartbeat',
      heartbeatInterval: 600,
    });
  });

  it('refuses a mode without the field it runs on', () => {
    expect(() => toCreateAutomation({ automation: 'schedule' })).toThrow('requires --cron');
    expect(() => toCreateAutomation({ automation: 'heartbeat' })).toThrow(
      'requires --heartbeat-interval',
    );
  });

  it('refuses mixed or misplaced flags', () => {
    expect(() => toCreateAutomation({ cron: '0 9 * * *', heartbeatInterval: '600' })).toThrow(
      'not both',
    );
    expect(() =>
      toCreateAutomation({ automation: 'heartbeat', cron: '0 9 * * *', heartbeatInterval: '600' }),
    ).toThrow();
    expect(() => toCreateAutomation({ timezone: 'Asia/Singapore' })).toThrow(
      '--timezone requires --cron',
    );
    expect(() => toCreateAutomation({ automation: 'daily' })).toThrow('Invalid --automation');
  });

  it('applies the 10-minute heartbeat floor and whole seconds', () => {
    expect(() => toCreateAutomation({ heartbeatInterval: '60' })).toThrow('at least 600');
    expect(() => toCreateAutomation({ heartbeatInterval: '1h' })).toThrow('whole number');
  });
});

describe('toEditAutomation', () => {
  it('sends only the flags given', () => {
    expect(toEditAutomation({})).toBeUndefined();
    expect(toEditAutomation({ cron: '*/30 * * * *' })).toEqual({ schedulePattern: '*/30 * * * *' });
    expect(toEditAutomation({ timezone: 'UTC' })).toEqual({ scheduleTimezone: 'UTC' });
  });

  it('clears fields with none or null', () => {
    expect(toEditAutomation({ automation: 'none' })).toEqual({ automationMode: null });
    expect(toEditAutomation({ cron: 'null', timezone: 'none' })).toEqual({
      schedulePattern: null,
      scheduleTimezone: null,
    });
    expect(toEditAutomation({ heartbeatInterval: 'none' })).toEqual({ heartbeatInterval: 0 });
    expect(toEditAutomation({ heartbeatInterval: '0' })).toEqual({ heartbeatInterval: 0 });
  });

  it('switches mode with its field', () => {
    expect(toEditAutomation({ automation: 'schedule', cron: '0 8 * * *' })).toEqual({
      automationMode: 'schedule',
      schedulePattern: '0 8 * * *',
    });
    expect(toEditAutomation({ automation: 'heartbeat', heartbeatInterval: '3600' })).toEqual({
      automationMode: 'heartbeat',
      heartbeatInterval: 3600,
    });
  });

  it('refuses a field that belongs to the other mode', () => {
    expect(() => toEditAutomation({ automation: 'heartbeat', cron: '0 8 * * *' })).toThrow(
      '--cron only applies',
    );
    expect(() => toEditAutomation({ automation: 'schedule', heartbeatInterval: '600' })).toThrow(
      '--heartbeat-interval only applies',
    );
    expect(() => toEditAutomation({ heartbeatInterval: '300' })).toThrow('at least 600');
  });
});

describe('resolveDeviceFlag', () => {
  beforeEach(() => {
    mockResolveLocalDeviceId.mockReset();
  });

  it('passes a device id through and ignores an absent flag', () => {
    expect(resolveDeviceFlag(undefined, { allowClear: true })).toBeUndefined();
    expect(resolveDeviceFlag('dev_1', { allowClear: false })).toBe('dev_1');
  });

  it('resolves "local" to the connected device', () => {
    mockResolveLocalDeviceId.mockReturnValue('dev_local');
    expect(resolveDeviceFlag('local', { allowClear: false })).toBe('dev_local');
  });

  it('fails "local" when this machine is not connected', () => {
    mockResolveLocalDeviceId.mockReturnValue(undefined);
    expect(() => resolveDeviceFlag('local', { allowClear: true })).toThrow("Run 'lh connect'");
  });

  it('clears only where clearing is allowed', () => {
    expect(resolveDeviceFlag('none', { allowClear: true })).toBeNull();
    expect(() => resolveDeviceFlag('none', { allowClear: false })).toThrow('only applies');
  });
});

describe('formatTaskAutomation', () => {
  it('reads off when the task has no automation', () => {
    expect(formatTaskAutomation({})).toEqual({ automation: 'off' });
  });

  it('describes a schedule and the pinned device', () => {
    expect(
      formatTaskAutomation({
        automationMode: 'schedule',
        config: { execution: { boundDeviceId: 'dev_1' } },
        schedule: { pattern: '0 9 * * *', timezone: 'Asia/Singapore' },
      }),
    ).toEqual({ automation: 'schedule "0 9 * * *" (Asia/Singapore)', device: 'dev_1' });
  });

  it('describes a heartbeat and an incomplete setup', () => {
    expect(
      formatTaskAutomation({ automationMode: 'heartbeat', heartbeat: { interval: 28_800 } }),
    ).toEqual({ automation: 'heartbeat every 28800s' });
    expect(formatTaskAutomation({ automationMode: 'schedule' })).toEqual({
      automation: 'schedule (no cron set)',
    });
  });
});
