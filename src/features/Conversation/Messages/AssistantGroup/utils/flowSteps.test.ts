import { describe, expect, it } from 'vitest';

import { continuesFlowRun } from './flowSteps';

const call = (id: string, runId?: string, apiName = 'runFlowStep') => ({
  apiName,
  arguments: '{}',
  id,
  identifier: 'builtin-group-management',
  result: { content: '', id: `m-${id}`, state: runId ? { flow: { runId, stepId: id } } : {} },
  type: 'builtin' as const,
});

describe('continuesFlowRun', () => {
  const first = { content: 'Here we go', id: 'a', tools: [call('1', 'run-1')] };
  const second = { content: '', id: 'b', tools: [call('2', 'run-1')] };

  it('is the next step of a run the turn already shows', () => {
    expect(continuesFlowRun(second as any, [first, second] as any)).toBe(true);
  });

  it('is not the first step, nor a step the leader says something about', () => {
    expect(continuesFlowRun(first as any, [first, second] as any)).toBe(false);
    const talking = { ...second, content: 'The draft is in.' };
    expect(continuesFlowRun(talking as any, [first, talking] as any)).toBe(false);
  });

  it('is not the start of another run, nor a call without a run', () => {
    const other = { content: '', id: 'b', tools: [call('2', 'run-2')] };
    expect(continuesFlowRun(other as any, [first, other] as any)).toBe(false);
    const refused = { content: '', id: 'b', tools: [call('2')] };
    expect(continuesFlowRun(refused as any, [first, refused] as any)).toBe(false);
  });
});
