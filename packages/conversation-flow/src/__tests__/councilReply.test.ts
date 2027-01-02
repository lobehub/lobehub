import { describe, expect, it } from 'vitest';

import { parse } from '../parse';
import { parseRunHistory } from '../runHistory';
import type { Message } from '../types';

/**
 * The server parents a broadcast's members to the SUPERVISOR assistant, the
 * per-member barrier anchors (`role: 'tool'`) to the broadcast's tool result,
 * and the supervisor's next step to that same tool result. The anchors stay
 * hidden; the step beside them must not.
 */
const message = (
  id: string,
  role: Message['role'],
  parentId: string | null,
  createdAt: number,
  extra: Partial<Message> = {},
): Message =>
  ({
    agentId: 'supervisor',
    content: id,
    createdAt,
    id,
    parentId,
    role,
    updatedAt: createdAt,
    ...extra,
  }) as Message;

const supervisor = { isSupervisor: true, orchestrationRole: 'supervisor' } as const;

const call = (apiName: string, id: string) => ({
  apiName,
  arguments: '{}',
  id,
  identifier: 'lobe-group-management',
  result_msg_id: `${id}-result`,
  type: 'builtin' as const,
});

/** One "everyone speaks" step: the call, its result, the members and their anchors. */
const broadcast = (id: string, parentId: string, at: number, members = ['a', 'b', 'c']) => [
  message(id, 'assistant', parentId, at, {
    metadata: supervisor,
    tools: [call('broadcast', `${id}-call`)],
  }),
  message(`${id}-call-result`, 'tool', id, at + 1, {
    metadata: { agentCouncil: true },
    tool_call_id: `${id}-call`,
  }),
  ...members.flatMap((member, index) => [
    message(`${id}-anchor-${member}`, 'tool', `${id}-call-result`, at + 2 + index, {
      agentId: member,
    }),
    message(`${id}-${member}`, 'assistant', id, at + 2 + index, {
      agentId: member,
      metadata: { orchestrationRole: 'member' },
    }),
  ]),
];

const summaryOf = (id: string, at: number, extra: Partial<Message> = {}) =>
  message(`${id}-summary`, 'assistant', `${id}-call-result`, at, {
    metadata: supervisor,
    ...extra,
  });

const councils = (messages: Message[]) =>
  parse(messages).flatList.flatMap((row) =>
    (row.children ?? []).flatMap((block) =>
      block.council?.length ? [block.council.map((member) => member.id)] : [],
    ),
  );

/** How often each stored message is shown, at any depth. */
const shownCounts = (messages: Message[]) => {
  const counts: Record<string, number> = {};
  const visit = (node: unknown) => {
    if (Array.isArray(node)) return node.forEach(visit);
    if (!node || typeof node !== 'object') return;
    const record = node as Record<string, unknown>;
    if (typeof record.id === 'string') counts[record.id] = (counts[record.id] ?? 0) + 1;
    for (const key of ['children', 'council', 'members']) visit(record[key]);
  };
  visit(parse(messages).flatList);
  return counts;
};

describe('supervisor reply under a broadcast result', () => {
  it('shows the summary after the council, and keeps the anchors hidden', () => {
    const messages = [
      message('user', 'user', null, 1),
      ...broadcast('first', 'user', 10),
      summaryOf('first', 20),
    ];
    const { flatList } = parse(messages);

    expect(flatList.map((row) => row.id)).toEqual(['user', 'first', 'first-summary']);
    expect(flatList.at(-1)?.role).toBe('supervisor');
    expect(councils(messages)).toEqual([['first-a', 'first-b', 'first-c']]);
    expect(flatList.some((row) => row.role === 'tool')).toBe(false);
  });

  it('shows the turns that follow the summary', () => {
    const { flatList } = parse([
      message('user', 'user', null, 1),
      ...broadcast('first', 'user', 10),
      summaryOf('first', 20),
      message('user-2', 'user', 'first-summary', 30),
      message('answer-2', 'assistant', 'user-2', 31, { metadata: supervisor }),
    ]);

    expect(flatList.map((row) => row.id)).toEqual([
      'user',
      'first',
      'first-summary',
      'user-2',
      'answer-2',
    ]);
  });

  // While the summary was hidden, the next question was stored under a member.
  it('shows the summary before a question that was stored under a member', () => {
    const messages = [
      message('user', 'user', null, 1),
      ...broadcast('first', 'user', 10),
      summaryOf('first', 20),
      message('user-2', 'user', 'first-c', 30),
      message('answer-2', 'assistant', 'user-2', 31, { metadata: supervisor }),
    ];
    const shown = ['user', 'first', 'first-summary', 'user-2', 'answer-2'];

    expect(parse(messages).flatList.map((row) => row.id)).toEqual(shown);
    // The supervisor reads its own summary again as well.
    expect(
      parseRunHistory(messages, { rowIds: ['answer-2'] }).flatList.map((row) => row.id),
    ).toEqual(shown);
  });

  it('shows the work the supervisor hands out after the summary', () => {
    const messages = [
      message('user', 'user', null, 1),
      ...broadcast('first', 'user', 10),
      summaryOf('first', 20, { tools: [call('speak', 'speak')] }),
      message('speak-result', 'tool', 'first-summary', 21, { tool_call_id: 'speak' }),
      message('speak-reply', 'assistant', 'first-summary', 22, {
        agentId: 'a',
        metadata: { orchestrationRole: 'member' },
      }),
      message('closing', 'assistant', 'speak-result', 23, { metadata: supervisor }),
    ];
    const counts = shownCounts(messages);

    expect(councils(messages)).toEqual([['first-a', 'first-b', 'first-c']]);
    expect(counts['first-summary']).toBeGreaterThan(0);
    expect(counts['speak-reply']).toBe(1);
    expect(counts.closing).toBe(1);
  });

  it('shows two broadcasts in a row, each with its own members, and the final summary', () => {
    const messages = [
      message('user', 'user', null, 1),
      ...broadcast('first', 'user', 10),
      ...broadcast('second', 'first-call-result', 20),
      summaryOf('second', 30),
    ];

    expect(parse(messages).flatList.map((row) => row.id)).toEqual([
      'user',
      'first',
      'second',
      'second-summary',
    ]);
    expect(councils(messages)).toEqual([
      ['first-a', 'first-b', 'first-c'],
      ['second-a', 'second-b', 'second-c'],
    ]);
  });

  it('shows the summary when the members used tools', () => {
    const messages = [
      message('user', 'user', null, 1),
      ...broadcast('first', 'user', 10).map((row) =>
        row.id === 'first-a' ? { ...row, tools: [call('search', 'search')] } : row,
      ),
      message('search-result', 'tool', 'first-a', 15, { agentId: 'a', tool_call_id: 'search' }),
      message('first-a-answer', 'assistant', 'search-result', 16, {
        agentId: 'a',
        metadata: { orchestrationRole: 'member' },
      }),
      summaryOf('first', 20),
    ];

    expect(parse(messages).flatList.map((row) => row.id)).toEqual([
      'user',
      'first',
      'first-summary',
    ]);
    expect(shownCounts(messages)['first-a-answer']).toBe(1);
  });
});
