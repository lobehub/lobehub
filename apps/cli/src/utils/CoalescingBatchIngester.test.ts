import type { AgentStreamEvent } from '@lobechat/heterogeneous-agents/spawn';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { IngestSink } from './BatchIngester';
import { CoalescingBatchIngester } from './CoalescingBatchIngester';

const makeEvent = (type: string, data: Record<string, unknown> = {}): AgentStreamEvent =>
  ({ data, operationId: 'op-1', stepIndex: 0, timestamp: 1, type }) as AgentStreamEvent;

const textEvent = (content: string, extra: Record<string, unknown> = {}) =>
  makeEvent('stream_chunk', { chunkType: 'text', content, ...extra });

const reasoningEvent = (reasoning: string, extra: Record<string, unknown> = {}) =>
  makeEvent('stream_chunk', { chunkType: 'reasoning', reasoning, ...extra });

const toolEvent = (i: number) => makeEvent('tool_start', { toolCallId: `tc-${i}` });

const createSink = () => {
  const batches: AgentStreamEvent[][] = [];
  const ingest = vi.fn(async (events: AgentStreamEvent[]) => {
    batches.push([...events]);
  });
  const sink: IngestSink = { finish: vi.fn(async () => {}), ingest };
  return { batches, ingest, sink };
};

describe('CoalescingBatchIngester', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('batches a tool-heavy run into ≤50-event calls instead of one call per event', async () => {
    // Regression for the serial single-event ingester (#15197 → this change):
    // a 178-command Codex run produced ~700 events, each a separate serial
    // tRPC round-trip — the upload queue kept draining for ~13 minutes AFTER
    // the agent had already finished. Batching must collapse call count by
    // ~MAX_BATCH while preserving completeness and order.
    const { batches, ingest, sink } = createSink();
    const ingester = new CoalescingBatchIngester(sink);

    const events = Array.from({ length: 120 }, (_, i) => toolEvent(i));
    for (const event of events) ingester.push(event);
    await ingester.drain();

    expect(ingest).toHaveBeenCalledTimes(3); // 50 + 50 + 20, NOT 120
    expect(batches.map((batch) => batch.length)).toEqual([50, 50, 20]);
    expect(batches.flat().map((event) => (event.data as any).toolCallId)).toEqual(
      events.map((event) => (event.data as any).toolCallId),
    );
  });

  it('coalesces main-agent text deltas into one replace snapshot ordered before the next event', async () => {
    const { batches, ingest, sink } = createSink();
    const ingester = new CoalescingBatchIngester(sink);

    ingester.push(textEvent('hello '));
    ingester.push(textEvent('world'));
    ingester.push(makeEvent('stream_chunk', { chunkType: 'tools_calling', toolsCalling: [] }));
    await ingester.drain();

    // One batch: [snapshot, tools_calling] — the snapshot must not be
    // overtaken by the event that followed it (the server processes a batch
    // sequentially, so within-batch order IS the wire order).
    expect(ingest).toHaveBeenCalledTimes(1);
    const [batch] = batches;
    expect(batch.map((event) => (event.data as any).chunkType)).toEqual(['text', 'tools_calling']);
    expect(batch[0].data).toMatchObject({
      content: 'hello world',
      snapshotMode: 'replace',
      snapshotSeq: 1,
    });
  });

  it('forwards every tool-state snapshot unchanged and after preceding text', async () => {
    const { batches, sink } = createSink();
    const ingester = new CoalescingBatchIngester(sink);

    ingester.push(textEvent('before state'));
    ingester.push(
      makeEvent('stream_chunk', {
        chunkType: 'tool_state',
        pluginState: { version: 1 },
        snapshotMode: 'replace',
        snapshotSeq: 1,
        toolCallId: 'todo-1',
      }),
    );
    ingester.push(
      makeEvent('stream_chunk', {
        chunkType: 'tool_state',
        pluginState: { version: 2 },
        snapshotMode: 'replace',
        snapshotSeq: 2,
        toolCallId: 'todo-1',
      }),
    );
    await ingester.drain();

    const batch = batches.flat();
    expect(batch.map((event) => (event.data as any).chunkType)).toEqual([
      'text',
      'tool_state',
      'tool_state',
    ]);
    expect(batch[1].data).toMatchObject({
      pluginState: { version: 1 },
      snapshotMode: 'replace',
      snapshotSeq: 1,
      toolCallId: 'todo-1',
    });
    expect(batch[2].data).toMatchObject({
      pluginState: { version: 2 },
      snapshotMode: 'replace',
      snapshotSeq: 2,
      toolCallId: 'todo-1',
    });
  });

  it('sends a pending snapshot after the idle window without needing a following event', async () => {
    const { batches, ingest, sink } = createSink();
    const ingester = new CoalescingBatchIngester(sink);

    ingester.push(textEvent('streaming…'));
    await vi.advanceTimersByTimeAsync(100);

    expect(ingest).toHaveBeenCalledTimes(1);
    expect(batches[0][0].data).toMatchObject({
      content: 'streaming…',
      snapshotMode: 'replace',
      snapshotSeq: 1,
    });
  });

  it('streams a long answer while it is being written instead of holding it until a pause', async () => {
    // Regression: the snapshot debounce restarted on every delta, and Claude
    // Code streams a delta every few tens of ms, so nothing of a long answer
    // left the device until the answer was finished.
    const batches: AgentStreamEvent[][] = [];
    const sink: IngestSink = {
      finish: vi.fn(async () => {}),
      ingest: vi.fn(async (events: AgentStreamEvent[]) => {
        batches.push([...events]);
        await new Promise((resolve) => setTimeout(resolve, 400)); // server round trip
        return { accepted: true };
      }),
    };
    const ingester = new CoalescingBatchIngester(sink);

    for (let i = 0; i < 100; i++) {
      ingester.push(textEvent(`w${i} `));
      await vi.advanceTimersByTimeAsync(30);
    }
    const sentWhileStreaming = batches.length;
    const drained = ingester.drain();
    await vi.advanceTimersByTimeAsync(1000);
    await drained;

    // 3s of streaming at one request per 400ms round trip.
    expect(sentWhileStreaming).toBeGreaterThanOrEqual(6);
    // Every request carries one snapshot: the text as it stood when it left.
    const snapshots = batches.map((batch) => {
      expect(batch).toHaveLength(1);
      return batch[0].data as { content: string; snapshotSeq: number };
    });
    expect(snapshots.map((s) => s.snapshotSeq)).toEqual(snapshots.map((_, i) => i + 1));
    for (let i = 1; i < snapshots.length; i++)
      expect(snapshots[i].content.startsWith(snapshots[i - 1].content)).toBe(true);
    expect(snapshots.at(-1)!.content).toBe(
      Array.from({ length: 100 }, (_, i) => `w${i} `).join(''),
    );
  });

  describe('message-id stream_start', () => {
    const messageIdStart = () =>
      makeEvent('stream_start', { messageId: 'msg_1', provider: 'claude-code' });

    // Regression: it left alone ~0.3s before the first output, which then
    // waited a full round trip behind it (one request in flight at a time).
    it('leaves in the same request as the first output that follows it', async () => {
      const { batches, ingest, sink } = createSink();
      const ingester = new CoalescingBatchIngester(sink);

      ingester.push(messageIdStart());
      await vi.advanceTimersByTimeAsync(300);
      expect(ingest).not.toHaveBeenCalled();

      ingester.push(makeEvent('stream_chunk', { chunkType: 'tools_calling', toolsCalling: [] }));
      await vi.advanceTimersByTimeAsync(100);

      expect(batches).toHaveLength(1);
      expect(batches[0].map((event) => event.type)).toEqual(['stream_start', 'stream_chunk']);
    });

    it('goes before a text snapshot of its own message', async () => {
      const { batches, sink } = createSink();
      const ingester = new CoalescingBatchIngester(sink);

      ingester.push(textEvent('previous'));
      ingester.push(messageIdStart());
      ingester.push(textEvent('hello'));
      await vi.advanceTimersByTimeAsync(100);

      expect(batches).toHaveLength(1);
      expect(batches[0].map((event) => [event.type, (event.data as any).content])).toEqual([
        ['stream_chunk', 'previous'],
        ['stream_start', undefined],
        ['stream_chunk', 'hello'],
      ]);
      expect(batches[0][2].data).toMatchObject({ snapshotMode: 'replace', snapshotSeq: 2 });
    });

    // Regression: a tool call's input took the model up to 1.7s to stream, past
    // the previous 1s hold, so the stream_start left alone just before it.
    it('waits up to 3s for the event after it, then still goes out', async () => {
      const { batches, ingest, sink } = createSink();
      const ingester = new CoalescingBatchIngester(sink);

      ingester.push(messageIdStart());
      await vi.advanceTimersByTimeAsync(2000);
      expect(ingest).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1100);

      expect(ingest).toHaveBeenCalledTimes(1);
      expect(batches[0].map((event) => event.type)).toEqual(['stream_start']);
    });

    // Regression: when a request returned while it was held, the next batch
    // was cut with it alone, and the first output waited a round trip behind.
    it('is not sent alone when a request in flight returns', async () => {
      const batches: AgentStreamEvent[][] = [];
      const sink: IngestSink = {
        finish: vi.fn(async () => {}),
        ingest: vi.fn(async (events: AgentStreamEvent[]) => {
          batches.push([...events]);
          await new Promise((resolve) => setTimeout(resolve, 1000)); // server round trip
          return { accepted: true };
        }),
      };
      const ingester = new CoalescingBatchIngester(sink);

      ingester.push(makeEvent('step_complete'));
      await vi.advanceTimersByTimeAsync(100); // in flight until 1100
      ingester.push(messageIdStart());
      await vi.advanceTimersByTimeAsync(1500); // the request returned at 1100
      ingester.push(makeEvent('stream_chunk', { chunkType: 'tools_calling', toolsCalling: [] }));
      await vi.advanceTimersByTimeAsync(100);

      expect(batches.map((batch) => batch.map((event) => event.type))).toEqual([
        ['step_complete'],
        ['stream_start', 'stream_chunk'],
      ]);
    });

    it('joins a batch that leaves meanwhile, after the events queued before it', async () => {
      const batches: AgentStreamEvent[][] = [];
      const sink: IngestSink = {
        finish: vi.fn(async () => {}),
        ingest: vi.fn(async (events: AgentStreamEvent[]) => {
          batches.push([...events]);
          await new Promise((resolve) => setTimeout(resolve, 1000));
          return { accepted: true };
        }),
      };
      const ingester = new CoalescingBatchIngester(sink);

      ingester.push(makeEvent('step_complete'));
      await vi.advanceTimersByTimeAsync(100); // in flight until 1100
      ingester.push(makeEvent('tool_end'));
      ingester.push(messageIdStart());
      await vi.advanceTimersByTimeAsync(1100);

      expect(batches.map((batch) => batch.map((event) => event.type))).toEqual([
        ['step_complete'],
        ['tool_end', 'stream_start'],
      ]);
    });

    it('is sent by drain', async () => {
      const { batches, sink } = createSink();
      const ingester = new CoalescingBatchIngester(sink);

      ingester.push(messageIdStart());
      await ingester.drain();

      expect(batches.flat().map((event) => event.type)).toEqual(['stream_start']);
    });

    it('does not hold a step-opening or id-less stream_start', async () => {
      const { batches, sink } = createSink();
      const ingester = new CoalescingBatchIngester(sink);

      ingester.push(makeEvent('stream_start', { messageId: 'msg_2', newStep: true }));
      await vi.advanceTimersByTimeAsync(100);
      ingester.push(makeEvent('stream_start', { provider: 'claude-code' }));
      await vi.advanceTimersByTimeAsync(100);

      expect(batches.map((batch) => batch.length)).toEqual([1, 1]);
    });
  });

  describe('permission producer ACK', () => {
    const producerAck = () =>
      makeEvent('agent_intervention_response', { producerAck: true, toolCallId: 'perm-1' });
    const toolResult = () => makeEvent('tool_result', { toolCallId: 'tool-1' });

    // Regression: after Allow, the ACK left alone 100ms after the answer
    // arrived, and the approved tool's result (written ~0.2s later) waited a
    // full round trip behind it.
    it('leaves in the same request as the tool result that follows it', async () => {
      const { batches, ingest, sink } = createSink();
      const ingester = new CoalescingBatchIngester(sink);

      ingester.push(producerAck());
      await vi.advanceTimersByTimeAsync(300);
      expect(ingest).not.toHaveBeenCalled();

      ingester.push(toolResult());
      await vi.advanceTimersByTimeAsync(100);

      expect(batches).toHaveLength(1);
      expect(batches[0].map((event) => event.type)).toEqual([
        'agent_intervention_response',
        'tool_result',
      ]);
    });

    it('goes out after 500ms when the tool is still running, so the card stops resolving', async () => {
      const { batches, ingest, sink } = createSink();
      const ingester = new CoalescingBatchIngester(sink);

      ingester.push(producerAck());
      await vi.advanceTimersByTimeAsync(499);
      expect(ingest).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(101);

      expect(batches.map((batch) => batch.map((event) => event.type))).toEqual([
        ['agent_intervention_response'],
      ]);
    });

    it('does not hold the server-side delivery leg', async () => {
      const { batches, sink } = createSink();
      const ingester = new CoalescingBatchIngester(sink);

      ingester.push(
        makeEvent('agent_intervention_response', { producerAck: false, toolCallId: 'perm-1' }),
      );
      await vi.advanceTimersByTimeAsync(100);

      expect(batches).toHaveLength(1);
    });
  });

  it('resets the per-message accumulator at stream boundaries (no cross-message duplication)', async () => {
    const { batches, sink } = createSink();
    const ingester = new CoalescingBatchIngester(sink);

    ingester.push(textEvent('first message'));
    ingester.push(makeEvent('stream_end'));
    ingester.push(makeEvent('stream_start', { newStep: true }));
    ingester.push(textEvent('second message'));
    await ingester.drain();

    const batch = batches.flat();
    expect(batch.map((event) => event.type)).toEqual([
      'stream_chunk',
      'stream_end',
      'stream_start',
      'stream_chunk',
    ]);
    // Second snapshot carries ONLY its own message, with a fresh seq.
    expect(batch[0].data).toMatchObject({ content: 'first message', snapshotSeq: 1 });
    expect(batch[3].data).toMatchObject({ content: 'second message', snapshotSeq: 2 });
  });

  it('coalesces reasoning deltas into a replace snapshot ordered before the text snapshot', async () => {
    // Reasoning gets the same snapshot treatment as text: `replace` is
    // idempotent under batch redelivery, whereas raw deltas re-append and
    // durably duplicate the thinking content on a cold-replica retry.
    const { batches, ingest, sink } = createSink();
    const ingester = new CoalescingBatchIngester(sink);

    ingester.push(reasoningEvent('thinking '));
    ingester.push(reasoningEvent('hard'));
    ingester.push(textEvent('the answer'));
    ingester.push(makeEvent('stream_chunk', { chunkType: 'tools_calling', toolsCalling: [] }));
    await ingester.drain();

    expect(ingest).toHaveBeenCalledTimes(1);
    const [batch] = batches;
    // Emission order preserved: reasoning → text → tools.
    expect(batch.map((event) => (event.data as any).chunkType)).toEqual([
      'reasoning',
      'text',
      'tools_calling',
    ]);
    expect(batch[0].data).toMatchObject({
      reasoning: 'thinking hard',
      snapshotMode: 'replace',
      snapshotSeq: 1,
    });
    expect(batch[1].data).toMatchObject({
      content: 'the answer',
      snapshotMode: 'replace',
      snapshotSeq: 1, // per-kind counters are independent
    });
  });

  it('resets the reasoning accumulator at stream boundaries', async () => {
    const { batches, sink } = createSink();
    const ingester = new CoalescingBatchIngester(sink);

    ingester.push(reasoningEvent('first thought'));
    ingester.push(makeEvent('stream_end'));
    ingester.push(makeEvent('stream_start', { newStep: true }));
    ingester.push(reasoningEvent('second thought'));
    await ingester.drain();

    const batch = batches.flat();
    expect(batch[0].data).toMatchObject({ reasoning: 'first thought', snapshotSeq: 1 });
    expect(batch[3].data).toMatchObject({ reasoning: 'second thought', snapshotSeq: 2 });
  });

  it('forwards subagent reasoning verbatim without snapshot conversion', async () => {
    const { batches, sink } = createSink();
    const ingester = new CoalescingBatchIngester(sink);

    const subagent = { parentToolCallId: 'task-1', subagentMessageId: 'msg-sub-1' };
    ingester.push(reasoningEvent('main think '));
    ingester.push(reasoningEvent('sub think', { subagent }));
    await ingester.drain();

    const batch = batches.flat();
    expect(batch[0].data).toMatchObject({ reasoning: 'main think ', snapshotMode: 'replace' });
    expect(batch[1].data).toMatchObject({ reasoning: 'sub think', subagent });
    expect((batch[1].data as any).snapshotMode).toBeUndefined();
  });

  it('forwards subagent text verbatim — no snapshot conversion, no accumulator pollution', async () => {
    const { batches, sink } = createSink();
    const ingester = new CoalescingBatchIngester(sink);

    const subagent = { parentToolCallId: 'task-1', subagentMessageId: 'msg-sub-1' };
    ingester.push(textEvent('main '));
    ingester.push(textEvent('I checked the files.', { subagent }));
    await ingester.drain();

    const batch = batches.flat();
    // Main snapshot flushed first (order preserved), untainted by the block.
    expect(batch[0].data).toMatchObject({ content: 'main ', snapshotMode: 'replace' });
    // Subagent block passes through untouched: same content, no snapshot
    // fields (the server's subagent path appends — replace semantics would
    // duplicate content there).
    expect(batch[1].data).toMatchObject({ content: 'I checked the files.', subagent });
    expect((batch[1].data as any).snapshotMode).toBeUndefined();
    expect((batch[1].data as any).snapshotSeq).toBeUndefined();
  });

  it('retries a failed batch with an identical payload, then keeps delivering later events', async () => {
    // Same-batch redelivery contract: `HeterogeneousPersistenceHandler.ingest`
    // marks events processed only on success and dedupes redelivered ones, so
    // the producer MUST re-send the failed batch as-is. The serial ingester
    // had dropped this retry entirely — one transient failure discarded every
    // subsequent event of the run.
    const batches: AgentStreamEvent[][] = [];
    const ingest = vi
      .fn(async (events: AgentStreamEvent[]) => {
        batches.push([...events]);
      })
      .mockRejectedValueOnce(new Error('ECONNRESET'));
    const ingester = new CoalescingBatchIngester({ finish: vi.fn(), ingest });

    ingester.push(toolEvent(1));
    ingester.push(toolEvent(2));
    const drained = ingester.drain();
    await vi.advanceTimersByTimeAsync(500); // first retry back-off
    await drained;

    expect(ingest).toHaveBeenCalledTimes(2);
    expect(ingest.mock.calls[1][0]).toEqual(ingest.mock.calls[0][0]);

    ingester.push(toolEvent(3));
    await ingester.drain();
    expect(batches.flat().map((event) => (event.data as any).toolCallId)).toEqual([
      'tc-1',
      'tc-2',
      'tc-3',
    ]);
  });

  it('drain rethrows once retries are exhausted so the CLI can finish(result: error)', async () => {
    const ingest = vi.fn(async () => {
      throw new Error('server down');
    });
    const ingester = new CoalescingBatchIngester({ finish: vi.fn(), ingest });

    ingester.push(toolEvent(1));
    const drained = ingester.drain();
    const assertion = expect(drained).rejects.toThrow('server down');
    // Back-off schedule: 500 + 1000 + 2000 + 4000 + 8000 ms.
    await vi.advanceTimersByTimeAsync(20_000);
    await assertion;

    expect(ingest).toHaveBeenCalledTimes(6); // initial + 5 retries
  });

  it('preserves snapshots and ordered events when the server recovers after the retry window', async () => {
    const ingest = vi.fn<IngestSink['ingest']>().mockRejectedValue(new Error('server down'));
    const ingester = new CoalescingBatchIngester({ finish: vi.fn(), ingest });
    ingester.push(toolEvent(1));
    const assertion = expect(ingester.drain()).rejects.toThrow('server down');
    await vi.advanceTimersByTimeAsync(20_000);
    await assertion;

    ingest.mockResolvedValue(undefined);
    ingester.push(textEvent('Recovered '));
    ingester.push(textEvent('response'));
    ingester.push(toolEvent(2));
    await ingester.drain();

    const recovered = ingest.mock.calls.at(-1)![0];
    expect(recovered.map((event) => event.type)).toEqual([
      'tool_start',
      'stream_chunk',
      'tool_start',
    ]);
    expect(recovered[0].data?.toolCallId).toBe('tc-1');
    expect(recovered[1].data).toMatchObject({
      content: 'Recovered response',
      snapshotMode: 'replace',
      snapshotSeq: 1,
    });
    expect(recovered[2].data?.toolCallId).toBe('tc-2');
  });
});
