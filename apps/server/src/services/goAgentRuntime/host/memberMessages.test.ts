import type { UIChatMessage } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import { memberMessages } from './memberMessages';

let time = 0;
const row = (id: string, role: string, parentId: string | null, more: object = {}) =>
  ({
    content: id,
    createdAt: (time += 1),
    id,
    parentId,
    role,
    updatedAt: time,
    ...more,
  }) as unknown as UIChatMessage;

const calls = (...ids: string[]) => ({
  tools: ids.map((id) => ({ apiName: 'a', arguments: '{}', id, identifier: 'i', type: 'builtin' })),
});
const by = (operationId: string, agentId = operationId) => ({
  agentId,
  metadata: { operationId, orchestrationRole: 'member' },
});

const said = async (rows: UIChatMessage[], operationId: string, groupToolMessageId = 'speak') =>
  memberMessages(async () => rows, { origin: {} } as never, { groupToolMessageId, operationId });

describe('what a member said', () => {
  const start = () => [
    row('question', 'user', null),
    row('supervisor', 'assistant', 'question', { agentId: 'chief', ...calls('c1') }),
    row('speak', 'tool', 'supervisor', { agentId: 'chief', tool_call_id: 'c1' }),
  ];

  it('is its answer with whose it is, before and after the supervisor goes on', async () => {
    const rows = [...start(), row('answer', 'assistant', 'supervisor', by('one'))];
    const expected = [
      expect.objectContaining({
        agentId: 'one',
        createdAt: expect.any(Number),
        id: 'answer',
        metadata: expect.objectContaining({ orchestrationRole: 'member' }),
        parentId: 'supervisor',
      }),
    ];
    expect(await said(rows, 'one')).toEqual(expected);
    rows.push(row('next', 'assistant', 'speak', { agentId: 'chief' }));
    expect(await said(rows, 'one')).toEqual(expected);
  });

  it('is one message with its tools, also when it went on after an approval', async () => {
    const rows = [
      ...start(),
      row('asks', 'assistant', 'supervisor', { ...by('one'), ...calls('m1') }),
      row('result', 'tool', 'asks', { agentId: 'one', tool_call_id: 'm1' }),
      // The approval started another turn, and that is the one that ended.
      row('answer', 'assistant', 'result', by('two', 'one')),
    ];
    const [message, ...others] = await said(rows, 'two');
    expect(others).toEqual([]);
    expect(message).toMatchObject({ id: 'asks', role: 'assistantGroup' });
    expect((message as any).children.map(({ id }: { id: string }) => id)).toEqual([
      'asks',
      'answer',
    ]);
  });

  it('has nothing of other members, and nothing when no row is left', async () => {
    const rows = [
      ...start(),
      row('first', 'assistant', 'supervisor', by('one')),
      row('second', 'assistant', 'speak', { agentId: 'chief', ...calls('c2') }),
      row('speak2', 'tool', 'second', { agentId: 'chief', tool_call_id: 'c2' }),
      row('other', 'assistant', 'second', by('two')),
    ];
    expect((await said(rows, 'two', 'speak2')).map(({ id }) => id)).toEqual(['other']);
    expect((await said(rows, 'one')).map(({ id }) => id)).toEqual(['first']);
    expect(await said(rows, 'gone')).toEqual([]);
  });
});
