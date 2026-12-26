import { describe, expect, it } from 'vitest';

import { heartbeatIntervalToArmOnColumnWrite } from './armHeartbeatOnColumnWrite';

describe('heartbeatIntervalToArmOnColumnWrite', () => {
  const idleScheduled = {
    automationMode: 'schedule',
    heartbeatInterval: null,
    status: 'scheduled',
  };

  it('arms when an idle scheduled task switches from schedule to heartbeat (#25192)', () => {
    expect(
      heartbeatIntervalToArmOnColumnWrite(idleScheduled, {
        automationMode: 'heartbeat',
        heartbeatInterval: 1800,
      }),
    ).toBe(1800);
  });

  it('arms when a positive interval is enabled on an idle scheduled heartbeat task', () => {
    expect(
      heartbeatIntervalToArmOnColumnWrite(
        { automationMode: 'heartbeat', heartbeatInterval: 0, status: 'scheduled' },
        { heartbeatInterval: 1800 },
      ),
    ).toBe(1800);
  });

  it('does not re-arm a task that was already heartbeat-live', () => {
    expect(
      heartbeatIntervalToArmOnColumnWrite(
        { automationMode: 'heartbeat', heartbeatInterval: 1800, status: 'scheduled' },
        { automationMode: 'heartbeat', heartbeatInterval: 3600 },
      ),
    ).toBeNull();
  });

  it('does not arm outside the idle scheduled state', () => {
    for (const status of ['backlog', 'paused', 'running', 'completed']) {
      expect(
        heartbeatIntervalToArmOnColumnWrite(
          { ...idleScheduled, status },
          { automationMode: 'heartbeat', heartbeatInterval: 1800 },
        ),
      ).toBeNull();
    }
    expect(
      heartbeatIntervalToArmOnColumnWrite(
        { ...idleScheduled, archivedAt: new Date() },
        { automationMode: 'heartbeat', heartbeatInterval: 1800 },
      ),
    ).toBeNull();
  });

  it('does not arm when the same request pauses the task', () => {
    expect(
      heartbeatIntervalToArmOnColumnWrite(
        idleScheduled,
        { automationMode: 'heartbeat', heartbeatInterval: 1800 },
        'paused',
      ),
    ).toBeNull();
    expect(
      heartbeatIntervalToArmOnColumnWrite(
        idleScheduled,
        { automationMode: 'heartbeat', heartbeatInterval: 1800 },
        'scheduled',
      ),
    ).toBe(1800);
  });

  it('does not arm when the write clears the mode or the interval', () => {
    expect(
      heartbeatIntervalToArmOnColumnWrite(idleScheduled, {
        automationMode: null,
        heartbeatInterval: 1800,
      }),
    ).toBeNull();
    expect(
      heartbeatIntervalToArmOnColumnWrite(idleScheduled, {
        automationMode: 'heartbeat',
        heartbeatInterval: 0,
      }),
    ).toBeNull();
  });
});
