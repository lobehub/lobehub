import { describe, expect, it } from 'vitest';

import { AGENT_RUN_EXIT_CODES, classifyRunStatus, readOperationStatus } from './agentRunOutcome';

describe('the end of a run', () => {
  it('fails the command for a run the platform gave up', () => {
    const { status } = readOperationStatus({ currentState: { status: 'abandoned' } });
    const outcome = classifyRunStatus(status);

    expect(outcome).toBe('failed');
    expect(AGENT_RUN_EXIT_CODES[outcome as 'failed']).toBe(1);
  });
});
