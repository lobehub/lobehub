import { describe, expect, it } from 'vitest';

import { parse } from '../parse';
import type { Message } from '../types/shared';

/**
 * Every step and tool result of an assistant group is its own row with its own
 * `createdAt`. The group node keeps the first row's time; each child block and
 * tool result must keep the time of the row it came from, or a consumer that
 * flattens the group (the context engine's GroupMessageFlattenProcessor) can
 * only stamp every row with the group's start.
 */
const T0 = Date.UTC(2026, 11, 4, 11, 22, 6);
const MIN = 60_000;

const toolCall = (id: string) => ({
  apiName: 'runCommand',
  arguments: '{"command":"dir"}',
  id,
  identifier: 'lobe-local-system',
  type: 'builtin' as const,
});

const messages = [
  { content: 'go', createdAt: T0 - MIN, id: 'u1', role: 'user' },
  {
    content: 'step 1',
    createdAt: T0,
    id: 'a1',
    parentId: 'u1',
    role: 'assistant',
    tools: [toolCall('call_1')],
  },
  {
    content: 'output 1',
    createdAt: T0 + 3 * MIN,
    id: 't1',
    parentId: 'a1',
    plugin: toolCall('call_1'),
    role: 'tool',
    tool_call_id: 'call_1',
  },
  {
    content: 'step 2',
    createdAt: T0 + 4 * MIN,
    id: 'a2',
    parentId: 't1',
    role: 'assistant',
    tools: [toolCall('call_2')],
  },
  {
    content: 'output 2',
    createdAt: T0 + 9 * MIN,
    id: 't2',
    parentId: 'a2',
    plugin: toolCall('call_2'),
    role: 'tool',
    tool_call_id: 'call_2',
  },
] as Message[];

describe('assistant group row timestamps', () => {
  it('keeps each child block and tool result on its own row createdAt', () => {
    const { flatList } = parse(messages);
    const group = flatList.find((message) => message.role === 'assistantGroup');

    expect(group?.createdAt).toBe(T0);
    expect(
      group?.children?.map((block) => ({
        createdAt: block.createdAt,
        id: block.id,
        results: block.tools?.map((tool) => [tool.result?.id, tool.result?.createdAt]),
      })),
    ).toEqual([
      { createdAt: T0, id: 'a1', results: [['t1', T0 + 3 * MIN]] },
      { createdAt: T0 + 4 * MIN, id: 'a2', results: [['t2', T0 + 9 * MIN]] },
    ]);
  });
});
