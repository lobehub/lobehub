import type { HeteroSessionImportMessage, HeteroSessionImportPayload } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import { takeNewMessages } from './newMessages';

const user = (id: string): HeteroSessionImportMessage => ({
  clientId: id,
  content: id,
  role: 'user',
});
const reply = (id: string, ...toolIds: string[]): HeteroSessionImportMessage => ({
  clientId: id,
  content: id,
  role: 'assistant',
  ...(toolIds.length > 0
    ? {
        tools: toolIds.map((toolId) => ({
          apiName: 'Bash',
          arguments: '{}',
          id: toolId,
          identifier: 'claude-code',
          type: 'default' as const,
        })),
      }
    : {}),
});
const result = (toolId: string): HeteroSessionImportMessage => ({
  clientId: `result-${toolId}`,
  content: 'ok',
  role: 'tool',
  toolCallId: toolId,
});

const payload = (
  messages: HeteroSessionImportMessage[],
  rest: Partial<HeteroSessionImportPayload> = {},
): HeteroSessionImportPayload => ({
  messages,
  sessionId: 's1',
  source: 'claude-code',
  sourceEndAt: '2026-12-29T00:00:00.000Z',
  topicClientId: 'claude-code-session-s1',
  ...rest,
});

const ids = (value?: HeteroSessionImportPayload) => value?.messages.map((m) => m.clientId);

describe('takeNewMessages', () => {
  it('takes everything first, then only what came after', () => {
    const first = takeNewMessages(payload([user('u1'), reply('a1')]));
    expect(ids(first.payload)).toEqual(['u1', 'a1']);
    expect(first).toMatchObject({ open: false, position: { main: 'a1' } });
    expect(first.payload?.sourceEndAt).toBeDefined();

    const grown = payload([user('u1'), reply('a1'), user('u2'), reply('a2')]);
    expect(ids(takeNewMessages(grown, first.position).payload)).toEqual(['u2', 'a2']);
    expect(takeNewMessages(grown, { main: 'a2' }).payload).toBeUndefined();
  });

  it('holds a running tool call back until its result is there', () => {
    const running = payload([user('u1'), reply('a1', 't1', 't2'), result('t1')]);
    const held = takeNewMessages(running);
    expect(ids(held.payload)).toEqual(['u1']);
    expect(held).toMatchObject({ open: true, position: { main: 'u1' } });
    // not a complete import, so it must not carry the mark of one
    expect(held.payload?.sourceEndAt).toBeUndefined();

    const done = payload([...running.messages, result('t2'), reply('a2')]);
    expect(ids(takeNewMessages(done, held.position).payload)).toEqual([
      'a1',
      'result-t1',
      'result-t2',
      'a2',
    ]);
  });

  it('holds back a reply that is only thinking so far', () => {
    const thinking = { ...reply('a1'), content: '', reasoning: { content: 'hm' } };
    expect(ids(takeNewMessages(payload([user('u1'), thinking])).payload)).toEqual(['u1']);
  });

  it('uploads an abandoned end, but still picks up a late result', () => {
    const abandoned = payload([user('u1'), reply('a1', 't1')]);
    const settled = takeNewMessages(abandoned, { main: 'u1' }, true);
    expect(ids(settled.payload)).toEqual(['a1']);
    expect(settled).toMatchObject({ open: false, position: { main: 'u1' } });

    const late = payload([...abandoned.messages, result('t1')]);
    expect(ids(takeNewMessages(late, settled.position).payload)).toEqual(['a1', 'result-t1']);
  });

  it('does not wait for a tool call of an earlier turn that never got a result', () => {
    const interrupted = payload([user('u1'), reply('a1', 't1'), user('u2'), reply('a2')]);
    expect(takeNewMessages(interrupted).open).toBe(false);
  });

  it('sends the whole branch when the person rewound past the position', () => {
    const rewound = payload([user('u1'), user('u2b'), reply('a2b')]);
    expect(ids(takeNewMessages(rewound, { main: 'a2' }).payload)).toEqual(['u1', 'u2b', 'a2b']);
  });

  it('follows every subagent thread on its own', () => {
    const thread = (messages: HeteroSessionImportMessage[]) => ({
      threads: [{ clientId: 'thread-1', messages, type: 'standalone' as const }],
    });
    const main = [user('u1'), reply('a1')];
    const first = takeNewMessages(payload(main, thread([user('su1'), reply('sa1', 's1')])));
    expect(first.payload?.threads?.[0].messages.map((m) => m.clientId)).toEqual(['su1']);
    expect(first).toMatchObject({ open: true, position: { threads: { 'thread-1': 'su1' } } });

    const second = takeNewMessages(
      payload(main, thread([user('su1'), reply('sa1', 's1'), result('s1')])),
      first.position,
    );
    expect(ids(second.payload)).toEqual([]);
    expect(second.payload?.threads?.[0].messages).toHaveLength(2);
  });
});
