import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildPreInitState } from '../operationInitSlots';

const baseParams = {
  agentConfig: {},
  modelRuntimeConfig: { model: 'gpt-test', provider: 'openai' },
  operationId: 'op-1',
  userId: 'user-1',
} as any;

describe('buildPreInitState time limit', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-30T10:00:00.000Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('fixes the deadline when the run is created', () => {
    const state = buildPreInitState({ ...baseParams, timeLimitMs: 30 * 60 * 1000 }, {});

    expect(state.timeLimit).toEqual({
      deadline: '2026-11-30T10:30:00.000Z',
      timeoutMs: 30 * 60 * 1000,
    });
  });

  it('leaves a run without a time limit unbounded', () => {
    expect(buildPreInitState(baseParams, {}).timeLimit).toBeUndefined();
    expect(buildPreInitState({ ...baseParams, timeLimitMs: 0 }, {}).timeLimit).toBeUndefined();
  });
});
