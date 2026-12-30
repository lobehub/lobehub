import type { AgentStreamEvent } from '@lobechat/heterogeneous-agents/spawn';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  createOperationHeartbeat,
  DEFAULT_OPERATION_HEARTBEAT_MAX_IDLE_MS,
} from './OperationHeartbeat';

afterEach(() => {
  vi.useRealTimers();
});

const makeEvent = (
  type: AgentStreamEvent['type'],
  stepIndex = 1,
  data: Record<string, unknown> = {},
): AgentStreamEvent => ({
  data,
  operationId: 'op-test',
  stepIndex,
  timestamp: Date.now(),
  type,
});

describe('createOperationHeartbeat', () => {
  it('renews a silent operation using the latest observed step', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-08-21T08:00:00.000Z'));
    const events: AgentStreamEvent[] = [];
    const heartbeat = createOperationHeartbeat({
      intervalMs: 1000,
      operationId: 'op-test',
      send: (event) => events.push(event),
    });

    heartbeat.observe(makeEvent('stream_chunk', 4));
    vi.advanceTimersByTime(1000);

    expect(events).toEqual([
      {
        data: { phase: 'operation_heartbeat' },
        operationId: 'op-test',
        stepIndex: 4,
        timestamp: Date.now(),
        type: 'step_complete',
      },
    ]);

    heartbeat.stop();
    vi.advanceTimersByTime(1000);
    expect(events).toHaveLength(1);
  });

  it('stops sending heartbeats once idle reaches maxIdleMs and resumes on real activity', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-08-21T08:00:00.000Z'));
    const events: AgentStreamEvent[] = [];
    const heartbeat = createOperationHeartbeat({
      intervalMs: 1000,
      maxIdleMs: 3000,
      operationId: 'op-test',
      send: (event) => events.push(event),
    });

    // Beats at t=1s and t=2s; at t=3s idle reaches maxIdleMs so no beat is sent.
    vi.advanceTimersByTime(5000);
    expect(events).toHaveLength(2);

    // Observing a synthetic heartbeat must not reset the idle timer.
    heartbeat.observe(makeEvent('step_complete', 1, { phase: 'operation_heartbeat' }));
    vi.advanceTimersByTime(2000);
    expect(events).toHaveLength(2);

    // Real agent activity resets the idle window and resumes heartbeats.
    heartbeat.observe(makeEvent('stream_chunk', 2));
    vi.advanceTimersByTime(2000);
    expect(events).toHaveLength(4);
    expect(events.at(-1)?.stepIndex).toBe(2);

    heartbeat.stop();
  });

  it('keeps beating past maxIdleMs while waiting on an intervention or caller tool', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-08-21T08:00:00.000Z'));
    const events: AgentStreamEvent[] = [];
    const heartbeat = createOperationHeartbeat({
      intervalMs: 1000,
      maxIdleMs: 2000,
      operationId: 'op-test',
      send: (event) => events.push(event),
    });

    heartbeat.observe(makeEvent('agent_intervention_request', 3));
    vi.advanceTimersByTime(5000);
    expect(events).toHaveLength(5);

    // Once the user answers, normal idle capping applies again.
    heartbeat.observe(makeEvent('agent_intervention_response', 3));
    vi.advanceTimersByTime(4000);
    // Only t=+1s fires; t=+2s hits maxIdleMs.
    expect(events).toHaveLength(6);

    // Caller tool wait behaves the same way.
    heartbeat.observe(makeEvent('caller_tool_request', 4));
    vi.advanceTimersByTime(3000);
    expect(events).toHaveLength(9);

    heartbeat.stop();
  });

  it('defaults maxIdleMs to 30 minutes', () => {
    expect(DEFAULT_OPERATION_HEARTBEAT_MAX_IDLE_MS).toBe(30 * 60_000);
  });
});
