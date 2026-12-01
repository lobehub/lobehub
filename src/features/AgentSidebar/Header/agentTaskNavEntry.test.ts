import { describe, expect, it } from 'vitest';

import { resolveAgentTaskNavEntry } from './agentTaskNavEntry';

const base = '/agent/agt_1';

describe('resolveAgentTaskNavEntry', () => {
  it.each([
    [`${base}/tasks`, ''],
    [`${base}/tasks`, '?collection=all'],
    [`${base}/goals`, ''],
    [`${base}/goal/goal_1`, ''],
    [`${base}/task/task_1`, ''],
  ])('assigns %s%s to tasks and goals', (pathname, search) => {
    expect(resolveAgentTaskNavEntry({ pathname, search })).toBe('goalsAndTasks');
  });

  it('assigns the scheduled collection to the scheduled entry', () => {
    expect(
      resolveAgentTaskNavEntry({ pathname: `${base}/tasks`, search: '?collection=scheduled' }),
    ).toBe('scheduled');
  });

  it('keeps a task detail under tasks and goals', () => {
    expect(
      resolveAgentTaskNavEntry({
        pathname: `${base}/task/task_1`,
        search: '?collection=scheduled',
      }),
    ).toBe('goalsAndTasks');
  });

  it('leaves other routes to other entries', () => {
    expect(resolveAgentTaskNavEntry({ pathname: base, search: '' })).toBeUndefined();
  });
});
