import { randomUUID } from 'node:crypto';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { DelegatedTransport } from './delegatedTransport';

const operationId = 'op_go_' + 'a'.repeat(32);
const makeTransport = () =>
  new DelegatedTransport({
    argsDigest: 'a'.repeat(64),
    deviceId: 'test-device',
    dispatchId: 'dispatch-1',
    operationId,
    sessionId: randomUUID(),
    getAuth: () => ({
      serverUrl: 'http://127.0.0.1:18799',
      token: 'local-test',
      tokenType: 'apiKey',
    }),
  });
const frame = (data: Record<string, unknown>, type = 'stream_chunk') =>
  JSON.stringify({ type, data, operationId, stepIndex: 0, timestamp: 1 });
type Item = {
  sourceSeq: number;
  eventKey: string;
  event: { data: Record<string, unknown>; type: string };
};
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('delegated transcript recovery', () => {
  it('keeps child failure and interruption local and treats only a new assistant as a reset', async () => {
    const transport = makeTransport();
    const subagent = { parentToolCallId: 'subagent-call' };
    await transport.append(frame({ subagent }, 'error'));
    await transport.append(frame({ finishReason: 'interrupted', subagent }, 'agent_runtime_end'));
    expect(transport.sawError).toBe(false);
    expect(transport.interrupted).toBe(false);
    await transport.append(frame({ messageId: 'msg-a' }, 'stream_start'));
    await transport.append(
      frame({ chunkType: 'text', content: 'abc', snapshotMode: 'replace', snapshotSeq: 1 }),
    );
    await transport.append(frame({ newStep: true, messageId: 'msg-a' }, 'stream_start'));
    const splice = frame({
      chunkType: 'text',
      content: 'd',
      snapshotMode: 'splice',
      snapshotOffset: 3,
      snapshotSeq: 2,
    });
    await expect(transport.append(splice)).resolves.toBeUndefined();
    await transport.append(frame({ newStep: true, messageId: 'msg-b' }, 'stream_start'));
    await expect(transport.append(splice)).rejects.toThrow('Provider snapshot gap');
    await transport.append(frame({}, 'error'));
    await transport.append(frame({ finishReason: 'cancelled' }, 'agent_runtime_end'));
    expect(transport.sawError).toBe(true);
    expect(transport.interrupted).toBe(true);
  });
  it('rebuilds only the missing main prefixes and retries byte-bounded batches with stable keys', async () => {
    const transport = makeTransport();
    const text = '文'.repeat(98_304);
    const reasoning = 'r'.repeat(270 * 1024);
    const accepted: Item[] = [];
    const payloads: string[] = [];
    const ids = new Map<number, string>();
    let repaired = false,
      failed = false;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: RequestInit) => {
        const raw = String(init.body);
        const body = JSON.parse(raw);
        if (body.mode === 'claim') return Response.json({ topicId: 'test', sourceSeq: 0 });
        if (body.mode === 'finish')
          return Response.json({ sourceSeq: body.sourceSeq, finishReason: body.finishReason });
        payloads.push(raw);
        const events: Item[] = body.events;
        for (const item of events) {
          if (ids.has(item.sourceSeq)) expect(ids.get(item.sourceSeq)).toEqual(item.eventKey);
          ids.set(item.sourceSeq, item.eventKey);
        }
        if (!repaired && events.some((e) => e.sourceSeq === 7)) {
          repaired = true;
          accepted.push(...events.filter((e) => e.sourceSeq < 7));
          return Response.json({ sourceSeq: 6, resyncSnapshots: ['text', 'reasoning'] });
        }
        if (repaired && !failed) {
          failed = true;
          return new Response('', { status: 503 });
        }
        accepted.push(...events);
        return Response.json({ sourceSeq: events.at(-1)!.sourceSeq });
      }),
    );
    await transport.claim();
    await transport.append(
      frame({ chunkType: 'text', content: text, snapshotMode: 'replace', snapshotSeq: 3 }),
    );
    await transport.flush();
    await transport.append(
      frame({ chunkType: 'reasoning', reasoning, snapshotMode: 'replace', snapshotSeq: 3 }),
    );
    await transport.flush();
    const subagent = { parentToolCallId: 'child', subagentMessageId: '1' };
    await transport.append(frame({ newStep: true, subagent }, 'stream_start'));
    await transport.append(
      frame({
        chunkType: 'text',
        content: 'private child',
        subagent,
        snapshotMode: 'replace',
        snapshotSeq: 4,
      }),
    );
    await transport.append(
      frame({
        chunkType: 'reasoning',
        reasoning: 'private chain',
        subagent,
        snapshotMode: 'replace',
        snapshotSeq: 4,
      }),
    );
    await transport.append(
      frame({ chunkType: 'text', content: 'stale', snapshotMode: 'replace', snapshotSeq: 2 }),
    );
    await transport.append(
      frame({
        chunkType: 'text',
        content: '!',
        snapshotMode: 'splice',
        snapshotOffset: text.length,
        snapshotSeq: 4,
      }),
    );
    await transport.append(
      frame({
        chunkType: 'reasoning',
        reasoning: '?',
        snapshotMode: 'splice',
        snapshotOffset: reasoning.length,
        snapshotSeq: 4,
      }),
    );
    for (let i = 1; i <= 6; i++)
      await transport.append(
        frame({
          chunkType: 'text',
          content: 'x',
          snapshotMode: 'splice',
          snapshotOffset: text.length + i,
          snapshotSeq: 4 + i,
        }),
      );
    await transport.append(frame({ toolCallId: 'lookup', content: '' }, 'tool_result'));
    await transport.flush();
    expect((await transport.seal('stop')).state).toMatchObject({
      sourceSeq: 15,
      finishReason: 'stop',
    });
    expect(payloads.every((raw) => Buffer.byteLength(raw) <= 512 * 1024)).toBe(true);
    expect(payloads[3]).toEqual(payloads[4]);
    expect(payloads.slice(3).some((raw) => raw.includes('private'))).toBe(false);
    expect(new Set(ids.values()).size).toBe(15);
    expect(accepted.map((e) => e.sourceSeq)).toEqual(Array.from({ length: 15 }, (_, i) => i + 1));
    expect(accepted[6].event.data).toMatchObject({ snapshotMode: 'replace', content: text + '!' });
    expect(accepted[7].event.data).toMatchObject({
      snapshotMode: 'replace',
      reasoning: reasoning + '?',
    });
    expect(accepted.slice(8, 14).every((item) => item.event.data.snapshotMode === 'splice')).toBe(
      true,
    );
    expect(
      accepted
        .slice(8, 14)
        .reduce(
          (value, { event }) =>
            value.slice(0, Number(event.data.snapshotOffset)) + String(event.data.content),
          String(accepted[6].event.data.content),
        ),
    ).toBe(text + '!xxxxxx');
    expect(accepted[14].event).toEqual({
      type: 'tool_result',
      data: { toolCallId: 'lookup', content: '' },
      operationId,
      stepIndex: 0,
      timestamp: 1,
    });
  });

  it('does not acknowledge or transmit a single repair that cannot fit in an envelope', async () => {
    const transport = makeTransport();
    const calls = vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      return Response.json(
        body.events[0].sourceSeq === 1
          ? { sourceSeq: 1 }
          : { sourceSeq: 1, resyncSnapshots: ['text'] },
      );
    });
    vi.stubGlobal('fetch', calls);
    const text = 'a'.repeat(300 * 1024);
    await transport.append(
      frame({ chunkType: 'text', content: text, snapshotMode: 'replace', snapshotSeq: 1 }),
    );
    await transport.flush();
    await transport.append(
      frame({
        chunkType: 'text',
        content: text,
        snapshotMode: 'splice',
        snapshotOffset: text.length,
        snapshotSeq: 2,
      }),
    );
    await expect(transport.flush()).rejects.toThrow('External event exceeds byte limit');
    expect(transport.sourceSeq).toBe(1);
    expect(calls).toHaveBeenCalledTimes(2);
  });
});
