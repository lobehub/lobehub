import type { HeteroSessionImportMessage, HeteroSessionImportPayload } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import { splitImportPayload } from './chunkPayload';

const msg = (id: string, size = 10, parent?: string): HeteroSessionImportMessage => ({
  clientId: id,
  content: 'x'.repeat(size),
  parentClientId: parent ?? null,
  role: 'assistant',
});

const payload = (over: Partial<HeteroSessionImportPayload> = {}): HeteroSessionImportPayload => ({
  messages: [],
  sessionId: 's1',
  source: 'codex',
  sourceEndAt: '2026-01-01T00:00:00Z',
  topicClientId: 'codex-session-s1',
  workingDirectory: '/repo',
  ...over,
});

describe('splitImportPayload', () => {
  it('keeps a small session as one payload', () => {
    const input = payload({ messages: [msg('a'), msg('b')] });
    expect(splitImportPayload(input)).toEqual([input]);
  });

  it('still emits a payload for an empty session so its topic gets created', () => {
    expect(splitImportPayload(payload())).toHaveLength(1);
  });

  it('splits an oversized session into ordered chunks, each under the limit', () => {
    const messages = Array.from({ length: 10 }, (_, i) => msg(`m${i}`, 1000));
    const chunks = splitImportPayload(payload({ messages }), 3500);

    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(new TextEncoder().encode(JSON.stringify(chunk)).length).toBeLessThanOrEqual(3500);
    }
    expect(chunks.flatMap((c) => c.messages.map((m) => m.clientId))).toEqual(
      messages.map((m) => m.clientId),
    );
  });

  it('stamps sourceEndAt on the last chunk only', () => {
    const messages = Array.from({ length: 6 }, (_, i) => msg(`m${i}`, 1000));
    const chunks = splitImportPayload(payload({ messages }), 2500);

    expect(chunks.slice(0, -1).every((c) => c.sourceEndAt === undefined)).toBe(true);
    expect(chunks.at(-1)?.sourceEndAt).toBe('2026-01-01T00:00:00Z');
    expect(chunks.every((c) => c.topicClientId === 'codex-session-s1')).toBe(true);
  });

  it('sends main-chain messages before thread messages and keeps thread identity per chunk', () => {
    const thread = {
      clientId: 't1',
      messages: [msg('t-a', 1000), msg('t-b', 1000), msg('t-c', 1000)],
      sourceMessageClientId: 'm0',
      title: 'sub',
      type: 'standalone' as const,
    };
    const chunks = splitImportPayload(
      payload({ messages: [msg('m0', 1000), msg('m1', 1000)], threads: [thread] }),
      2800,
    );

    const order = chunks.flatMap((c) => [
      ...c.messages.map((m) => m.clientId),
      ...(c.threads ?? []).flatMap((t) => t.messages.map((m) => m.clientId)),
    ]);
    expect(order).toEqual(['m0', 'm1', 't-a', 't-b', 't-c']);
    for (const t of chunks.flatMap((c) => c.threads ?? [])) {
      expect(t.clientId).toBe('t1');
      expect(t.title).toBe('sub');
    }
  });

  it('sends a single message larger than the limit on its own instead of dropping it', () => {
    const chunks = splitImportPayload(
      payload({ messages: [msg('a', 10), msg('big', 5000), msg('c', 10)] }),
      1500,
    );
    expect(chunks.flatMap((c) => c.messages.map((m) => m.clientId))).toEqual(['a', 'big', 'c']);
  });
});
