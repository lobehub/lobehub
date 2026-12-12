import { afterEach, describe, expect, it, vi } from 'vitest';

import { createPhaseTimer } from '@/server/utils/phaseTimer';

import { logSlowStepPhases } from './slowStepLog';

const timerWith = async (phases: Record<string, number>) => {
  let now = 0;
  const timer = createPhaseTimer(() => now);
  for (const [name, ms] of Object.entries(phases)) {
    await timer.time(name, () => {
      now += ms;
    });
  }
  return timer;
};

describe('logSlowStepPhases', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('logs when the phases outside runStep take a second or more', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    logSlowStepPhases(
      'op_1',
      3,
      await timerWith({ loadAgentState: 400, runStep: 9000, saveAndPublish: 700 }),
      0.934,
    );

    expect(warn).toHaveBeenCalledWith(
      '[%s][%d] slow step phases: own=%dms elu=%s %s',
      'op_1',
      3,
      1100,
      '0.93',
      'loadAgentState=400ms runStep=9000ms saveAndPublish=700ms',
    );
  });

  it('ignores a step that only waited on the LLM', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    logSlowStepPhases('op_1', 3, await timerWith({ loadAgentState: 100, runStep: 30_000 }), 0.1);

    expect(warn).not.toHaveBeenCalled();
  });
});
