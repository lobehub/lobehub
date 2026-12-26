import { describe, expect, it } from 'vitest';

import { parse } from '../parse';
import type { Message } from '../types/shared';

/**
 * A reply must never render above the message it answers. The flat list ends
 * with a `createdAt` sort, and rows carry times from different clocks: the
 * optimistic user row the client's (a Windows machine is often minutes off),
 * the server's rows its own. When a reply's time lands before its parent's,
 * a plain time sort filed the answer above the question it answers.
 */
const T0 = Date.UTC(2026, 11, 14, 0, 0, 0);
const MIN = 60_000;

const row = (overrides: Partial<Message> & { id: string }): Message =>
  ({ content: '', createdAt: T0, role: 'user', updatedAt: T0, ...overrides }) as Message;

const ids = (messages: Message[]) => parse(messages).flatList.map((message) => message.id);

describe('reply ordering against its parent', () => {
  it('keeps a reply stamped before its question below that question', () => {
    expect(
      ids([
        row({ content: 'q1', createdAt: T0, id: 'u1' }),
        row({ content: 'a1', createdAt: T0 + MIN, id: 'a1', parentId: 'u1', role: 'assistant' }),
        // The client clock ran ahead: the question carries a later time than the answer.
        row({ content: 'q2', createdAt: T0 + 10 * MIN, id: 'u2', parentId: 'a1' }),
        row({
          content: 'a2',
          createdAt: T0 + 8 * MIN,
          id: 'a2',
          parentId: 'u2',
          role: 'assistant',
        }),
      ]),
    ).toEqual(['u1', 'a1', 'u2', 'a2']);
  });

  it('keeps a skewed tool-using reply group below its question', () => {
    const tool = {
      apiName: 'search',
      arguments: '{}',
      id: 'call_1',
      identifier: 'web',
      type: 'builtin' as const,
    };

    const flatList = parse([
      row({ content: 'q1', createdAt: T0 + 10 * MIN, id: 'u1' }),
      row({
        content: 'step',
        createdAt: T0 + 8 * MIN,
        id: 'a1',
        parentId: 'u1',
        role: 'assistant',
        tools: [tool],
      }),
      row({
        content: 'out',
        createdAt: T0 + 8 * MIN + 1000,
        id: 't1',
        parentId: 'a1',
        plugin: tool,
        role: 'tool',
        tool_call_id: 'call_1',
      }),
      row({
        content: 'done',
        createdAt: T0 + 9 * MIN,
        id: 'a2',
        parentId: 't1',
        role: 'assistant',
      }),
    ]).flatList;

    expect(flatList.map((message) => message.role)).toEqual(['user', 'assistantGroup']);
  });

  it('keeps a different-agent continuation below the skewed group it continues', () => {
    const tool = {
      apiName: 'search',
      arguments: '{}',
      id: 'call_1',
      identifier: 'web',
      type: 'builtin' as const,
    };

    const flatList = parse([
      row({ content: 'q1', createdAt: T0 + 10 * MIN, id: 'u1' }),
      row({
        agentId: 'agent-a',
        content: 'step',
        createdAt: T0 + 8 * MIN,
        id: 'a1',
        parentId: 'u1',
        role: 'assistant',
        tools: [tool],
      }),
      row({
        content: 'out',
        createdAt: T0 + 8 * MIN + 1000,
        id: 't1',
        parentId: 'a1',
        plugin: tool,
        role: 'tool',
        tool_call_id: 'call_1',
      }),
      // Another agent picks up from the tool result absorbed into a1's group.
      row({
        agentId: 'agent-b',
        content: 'continued',
        createdAt: T0 + 9 * MIN,
        id: 'a2',
        parentId: 't1',
        role: 'assistant',
      }),
    ]).flatList;

    expect(flatList.map((message) => message.id)).toEqual(['u1', expect.any(String), 'a2']);
    expect(flatList[1].role).toBe('assistantGroup');
  });

  it('still orders unrelated rows by time', () => {
    expect(
      ids([
        row({ content: 'q1', createdAt: T0, id: 'u1' }),
        row({ content: 'a1', createdAt: T0 + MIN, id: 'a1', parentId: 'u1', role: 'assistant' }),
        row({ content: 'q2', createdAt: T0 + 2 * MIN, id: 'u2', parentId: 'a1' }),
        row({
          content: 'a2',
          createdAt: T0 + 3 * MIN,
          id: 'a2',
          parentId: 'u2',
          role: 'assistant',
        }),
      ]),
    ).toEqual(['u1', 'a1', 'u2', 'a2']);
  });
});
