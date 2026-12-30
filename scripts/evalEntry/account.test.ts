// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { toRows, USER_ID } from './account';

describe('toRows', () => {
  it('gives rows to the account and fills in the agent that is asked', () => {
    const [task] = toRows(
      'tasks',
      [{ assigneeAgentId: '$AGENT', createdAt: '2026-07-01T12:00:00Z', createdByUserId: '$USER' }],
      'agt_1',
    );
    expect(task).toEqual({
      assigneeAgentId: 'agt_1',
      createdAt: new Date('2026-07-01T12:00:00Z'),
      createdByUserId: USER_ID,
    });

    const [agent] = toRows('agents', [{ id: 'agt_mail', title: 'Mail' }], 'agt_1');
    expect(agent).toEqual({ id: 'agt_mail', title: 'Mail', userId: USER_ID });
  });

  it('refuses what LobeHub does not have, instead of leaving it out', () => {
    expect(() => toRows('cronJobs', [], 'agt_1')).toThrow('LobeHub has no table "cronJobs".');
    expect(() => toRows('agents', [{ system_role: 'x' }], 'agt_1')).toThrow(
      'LobeHub\'s table "agents" has no column "system_role".',
    );
  });
});
