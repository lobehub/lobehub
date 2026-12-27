import type { UIChatMessage } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import { heardFromGroup, memberMessages } from './memberMessages';

const state = { origin: {} } as never;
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
  (await memberMessages(async () => rows, state, { groupToolMessageId, operationId })).messages;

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

  it('is the whole conversation once a summary has the steps of the supervisor', async () => {
    const summary = row('summary', 'compressedGroup', null);
    const rows = [
      summary,
      row('goes on', 'assistant', 'supervisor', by('one')),
      row('other', 'assistant', 'supervisor', by('two')),
    ];
    const whole = { messages: rows.map(({ id }) => ({ id })), wholeAt: expect.any(Number) };
    const member = { groupToolMessageId: 'speak', operationId: 'two' };
    expect(await memberMessages(async () => rows, state, member)).toMatchObject(whole);
    expect(await heardFromGroup(async () => rows, state, 'speak')).toMatchObject(whole);

    // An older summary changes nothing.
    const later = [summary, ...start(), row('answer', 'assistant', 'supervisor', by('two'))];
    const heard = await memberMessages(async () => later, state, member);
    expect(heard).toEqual({ messages: [expect.objectContaining({ id: 'answer' })] });
    expect(await heardFromGroup(async () => later, state, 'speak')).toBeUndefined();
  });
});
