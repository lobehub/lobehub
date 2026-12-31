// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';

import { toRows, USER_ID, writeFiles } from './account';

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

describe('writeFiles', () => {
  it('makes the folders first, since a file is not written without them', async () => {
    const api = vi.fn();
    await writeFiles(api, { 'notes/a.md': 'A', 'notes/b.md': 'B', 'plan.md': 'P' }, 'agt_1');
    expect(api.mock.calls.map(([, procedure, input]) => [procedure, input.path])).toEqual([
      ['agentDocument.mkdirDocumentByPath', './notes'],
      ['agentDocument.writeDocumentByPath', './notes/a.md'],
      ['agentDocument.writeDocumentByPath', './notes/b.md'],
      ['agentDocument.writeDocumentByPath', './plan.md'],
    ]);
  });
});
