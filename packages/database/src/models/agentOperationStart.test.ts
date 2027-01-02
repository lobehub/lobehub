import { describe, expect, it } from 'vitest';

import { operationStart } from './agentOperationStart';

describe('operationStart', () => {
  it('starts running now and stores absent references as null', () => {
    const before = Date.now();
    const values = operationStart({ operationId: 'op' }, 'user');

    expect(values).toMatchObject({
      agentId: null,
      chatGroupId: null,
      id: 'op',
      parentOperationId: null,
      status: 'running',
      taskId: null,
      threadId: null,
      topicId: null,
      userId: 'user',
      workspaceId: null,
    });
    expect(values.startedAt!.getTime()).toBeGreaterThanOrEqual(before);
    // An absent key leaves the metadata of a reserved row alone.
    expect(values).not.toHaveProperty('metadata');
  });

  it('keeps the given start time, metadata and an explicit null model', () => {
    const startedAt = new Date('2026-01-01T00:00:00Z');

    expect(
      operationStart(
        { metadata: { a: 1 }, model: null, operationId: 'op', startedAt },
        'user',
        'workspace',
      ),
    ).toMatchObject({ metadata: { a: 1 }, model: null, startedAt, workspaceId: 'workspace' });
  });

  it('refuses metadata keys the server owns', () => {
    expect(() =>
      operationStart({ metadata: { turn: 1 }, operationId: 'op' }, 'user'),
    ).toThrow('Operation metadata is server-owned');
  });
});
