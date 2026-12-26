import type { AgentStreamEvent } from '@lobechat/heterogeneous-agents/spawn';
import { applyTextSnapshot } from '@lobechat/heterogeneous-agents/textSnapshot';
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

  it('drain rethrows once uploads have stalled so the CLI can finish(result: error)', async () => {
    const ingest = vi.fn(async () => {
      throw new Error('server down');
    });
    const ingester = new CoalescingBatchIngester({ finish: vi.fn(), ingest });

    ingester.push(toolEvent(1));
    const drained = ingester.drain();
    const assertion = expect(drained).rejects.toThrow('server down');
    // Back-off schedule: 500 + 1000 + 2000 + 4000 + 8000 ms per round, rounds
    // 30 s apart, until the five-minute stall timeout.
    await vi.advanceTimersByTimeAsync(7 * 60_000);
    await assertion;
  });

  it('preserves snapshots and ordered events when the server recovers after a failed round', async () => {
    const ingest = vi.fn<IngestSink['ingest']>().mockRejectedValue(new Error('server down'));
    const ingester = new CoalescingBatchIngester({ finish: vi.fn(), ingest });
    ingester.push(toolEvent(1));
    await vi.advanceTimersByTimeAsync(20_000);
    expect(ingest).toHaveBeenCalledTimes(6);

    ingest.mockResolvedValue(undefined);
    ingester.push(textEvent('Recovered '));
    ingester.push(textEvent('response'));
    ingester.push(toolEvent(2));
    const drained = ingester.drain();
    await vi.advanceTimersByTimeAsync(30_000);
    await drained;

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

  describe('heartbeat', () => {
    const heartbeatEvent = () => makeEvent('step_complete', { phase: 'operation_heartbeat' });

    it('rides the queue while uploads go through', async () => {
      const { batches, sink } = createSink();
      const ingester = new CoalescingBatchIngester(sink);

      ingester.push(toolEvent(1));
      ingester.heartbeat(heartbeatEvent());
      await ingester.drain();

      expect(batches).toHaveLength(1);
      expect(batches[0].map((event) => event.type)).toEqual(['tool_start', 'step_complete']);
    });

    it('goes in a request of its own while the head batch keeps failing', async () => {
      // Queued, the heartbeat waited behind a batch the edge kept refusing, and
      // the server declared the run dead after an hour without one.
      const ingest = vi.fn<IngestSink['ingest']>(async (events) => {
        if (events.some((event) => event.type === 'tool_start')) throw new Error('HTTP 403');
        return { accepted: true };
      });
      const ingester = new CoalescingBatchIngester({ finish: vi.fn(), ingest });

      ingester.push(toolEvent(1));
      await vi.advanceTimersByTimeAsync(20_000);
      const before = ingest.mock.calls.length;

      ingester.heartbeat(heartbeatEvent());
      await vi.advanceTimersByTimeAsync(0);

      expect(ingest).toHaveBeenCalledTimes(before + 1);
      expect(ingest.mock.calls.at(-1)![0].map((event) => event.type)).toEqual(['step_complete']);
    });
  });

  describe('text-splice snapshots', () => {
    const spliceAck = { accepted: true, capabilities: ['text-splice'] };
    /** A sink whose server round trip takes 400 ms and answers with `ack`. */
    const createRoundTripSink = (ack: Record<string, unknown> | undefined, roundTripMs = 400) => {
      const batches: AgentStreamEvent[][] = [];
      const sink: IngestSink = {
        finish: vi.fn(async () => {}),
        ingest: vi.fn(async (events: AgentStreamEvent[]) => {
          batches.push([...events]);
          if (roundTripMs > 0) await new Promise((resolve) => setTimeout(resolve, roundTripMs));
          return ack as any;
        }),
      };
      return { batches, sink };
    };
    const streamWords = async (ingester: CoalescingBatchIngester, words: number) => {
      for (let i = 0; i < words; i++) {
        ingester.push(textEvent(`w${i} `));
        await vi.advanceTimersByTimeAsync(30);
      }
    };
    const chunks = (batches: AgentStreamEvent[][]) =>
      batches.flat().map((e) => e.data as Record<string, any>);
    const fullText = (n: number) => Array.from({ length: n }, (_, i) => `w${i} `).join('');

    it('sends only the new text once the server advertises it, starting with a whole snapshot', async () => {
      const { batches, sink } = createRoundTripSink(spliceAck);
      const ingester = new CoalescingBatchIngester(sink);
      await streamWords(ingester, 100);
      const drained = ingester.drain();
      await vi.advanceTimersByTimeAsync(1000);
      await drained;

      const snapshots = chunks(batches);
      expect(snapshots.length).toBeGreaterThan(5);
      expect(snapshots[0]).toMatchObject({ snapshotMode: 'replace', snapshotSeq: 1 });
      expect(snapshots[0].snapshotOffset).toBeUndefined();
      // The first ack arrives after the first snapshot; later ones are suffixes.
      expect(snapshots[1].snapshotMode).toBe('splice');
      const sent = snapshots.reduce((n, s) => n + s.content.length, 0);
      expect(sent).toBeLessThan(fullText(100).length * 1.2);

      // Applying them in order rebuilds the answer, and applying the whole
      // sequence a second time (a redelivered batch) changes nothing.
      let text = '';
      for (const s of snapshots)
        text = applyTextSnapshot(text, {
          content: s.content,
          mode: s.snapshotMode,
          offset: s.snapshotOffset,
        });
      expect(text).toBe(fullText(100));
      // Each splice starts exactly where the snapshot before it ended.
      let end = snapshots[0].content.length;
      for (const s of snapshots.slice(1)) {
        expect(s.snapshotOffset).toBe(end);
        end = s.snapshotOffset + s.content.length;
      }
      let replayed = text;
      for (const s of snapshots.slice(-3))
        replayed = applyTextSnapshot(replayed, {
          content: s.content,
          mode: s.snapshotMode,
          offset: s.snapshotOffset,
        });
      expect(replayed).toBe(text);
    });

    it('keeps sending whole snapshots, spaced out, to a server that does not advertise it', async () => {
      const { batches, sink } = createRoundTripSink({ accepted: true });
      const ingester = new CoalescingBatchIngester(sink);
      await streamWords(ingester, 400);
      const drained = ingester.drain();
      await vi.advanceTimersByTimeAsync(1000);
      await drained;

      const snapshots = chunks(batches);
      expect(snapshots.every((s) => s.snapshotMode === 'replace')).toBe(true);
      expect(snapshots.at(-1)!.content).toBe(fullText(400));
      // 12 s of streaming, ~2 KB: bytes stay a small multiple of the answer, not quadratic.
      const sent = snapshots.reduce((n, s) => n + s.content.length, 0);
      expect(sent).toBeLessThan(fullText(400).length * 6);
      expect(snapshots.length).toBeLessThan(40);
    });

    it('returns to whole snapshots when a later ack no longer advertises it', async () => {
      const acks = [spliceAck, spliceAck, { accepted: true }, { accepted: true }];
      const batches: AgentStreamEvent[][] = [];
      const sink: IngestSink = {
        finish: vi.fn(async () => {}),
        ingest: vi.fn(async (events: AgentStreamEvent[]) => {
          batches.push([...events]);
          return (acks.shift() ?? { accepted: true }) as any;
        }),
      };
      const ingester = new CoalescingBatchIngester(sink);
      const modes: string[] = [];
      for (let i = 0; i < 6; i++) {
        ingester.push(textEvent(`w${i} `));
        await ingester.drain();
        modes.push(chunks(batches).at(-1)!.snapshotMode);
      }
      expect(modes.slice(0, 3)).toEqual(['replace', 'splice', 'splice']);
      expect(modes[4]).toBe('replace');
    });

    it('redelivers a failed batch with the same splice, which applies once', async () => {
      const calls: AgentStreamEvent[][] = [];
      let failNext = false;
      const sink: IngestSink = {
        finish: vi.fn(async () => {}),
        ingest: vi.fn(async (events: AgentStreamEvent[]) => {
          calls.push([...events]);
          if (failNext) {
            failNext = false;
            throw new Error('lost response');
          }
          return spliceAck as any;
        }),
      };
      const ingester = new CoalescingBatchIngester(sink);
      ingester.push(textEvent('Hello '));
      await ingester.drain();
      failNext = true;
      ingester.push(textEvent('world'));
      const drained = ingester.drain();
      await vi.advanceTimersByTimeAsync(2000);
      await drained;

      const [first, failed, retried] = calls;
      expect(retried).toEqual(failed);
      expect(failed[0].data).toMatchObject({
        content: 'world',
        snapshotMode: 'splice',
        snapshotOffset: 6,
        snapshotSeq: 2,
      });
      let text = '';
      for (const batch of [first, failed, retried])
        for (const e of batch) {
          const d = e.data as Record<string, any>;
          text = applyTextSnapshot(text, {
            content: d.content,
            mode: d.snapshotMode,
            offset: d.snapshotOffset,
          });
        }
      expect(text).toBe('Hello world');
    });

    it('caps the legacy gap at 3 s however long the answer is', async () => {
      const { batches, sink } = createRoundTripSink({ accepted: true }, 0);
      const ingester = new CoalescingBatchIngester(sink);
      ingester.push(textEvent('x'.repeat(20_000)));
      await vi.advanceTimersByTimeAsync(150);
      expect(batches).toHaveLength(1);
      ingester.push(textEvent('y'));
      await vi.advanceTimersByTimeAsync(2800);
      expect(batches).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(400);
      expect(batches).toHaveLength(2);
    });

    it('leaves no deferred wake-up behind after drain', async () => {
      const { sink } = createRoundTripSink({ accepted: true }, 0);
      const ingester = new CoalescingBatchIngester(sink);
      ingester.push(textEvent('x'.repeat(2000)));
      await vi.advanceTimersByTimeAsync(150);
      ingester.push(textEvent('y'));
      await vi.advanceTimersByTimeAsync(150);
      expect(vi.getTimerCount()).toBeGreaterThan(0);
      await ingester.drain();
      expect(vi.getTimerCount()).toBe(0);
    });

    describe('resync acks', () => {
      /** Answers each call from `script`; `undefined` entries (and beyond) mean a plain splice ack. */
      const scriptedSink = (script: Array<Record<string, unknown> | undefined>) => {
        const batches: AgentStreamEvent[][] = [];
        const sink: IngestSink = {
          finish: vi.fn(async () => {}),
          ingest: vi.fn(async (events: AgentStreamEvent[]) => {
            batches.push([...events]);
            return (script.shift() ?? spliceAck) as any;
          }),
        };
        return { batches, sink };
      };
      const resync = { ...spliceAck, resyncSnapshots: ['text'] };

      it('resends the same batch whole before it counts as delivered, and drain resolves when it was the last ack', async () => {
        const { batches, sink } = scriptedSink([spliceAck, resync]);
        const ingester = new CoalescingBatchIngester(sink);
        ingester.push(textEvent('Hello '));
        await ingester.drain();
        ingester.push(textEvent('world'));
        await ingester.drain();

        // [0] whole, [1] splice refused, [2] the same batch resent whole.
        expect(batches).toHaveLength(3);
        expect(chunks(batches)[1]).toMatchObject({ content: 'world', snapshotMode: 'splice' });
        expect(chunks(batches)[2]).toMatchObject({
          content: 'Hello world',
          snapshotMode: 'replace',
          snapshotSeq: chunks(batches)[1].snapshotSeq,
        });
        expect(chunks(batches)[2].snapshotOffset).toBeUndefined();
      });

      it('resends the first message whole ahead of the next message when the batch crosses a boundary', async () => {
        const { batches, sink } = scriptedSink([spliceAck, resync]);
        const ingester = new CoalescingBatchIngester(sink);
        ingester.push(textEvent('Hello '));
        await ingester.drain();
        ingester.push(textEvent('world'));
        ingester.push(makeEvent('stream_start', { newStep: true }));
        ingester.push(textEvent('Next'));
        await ingester.drain();

        const resent = batches[2];
        expect(resent.map((e) => e.type)).toEqual(['stream_chunk', 'stream_start', 'stream_chunk']);
        expect(resent[0].data).toMatchObject({ content: 'Hello world', snapshotMode: 'replace' });
        expect(resent[2].data).toMatchObject({ content: 'Next', snapshotMode: 'replace' });
      });

      it('gives up after a bounded number of resends and fails the stream at once, without the retry loop', async () => {
        const { batches, sink } = scriptedSink([spliceAck]);
        (sink.ingest as any).mockImplementation(async (events: AgentStreamEvent[]) => {
          batches.push([...events]);
          return resync as any;
        });
        const onFatal = vi.fn();
        const ingester = new CoalescingBatchIngester(sink, onFatal);
        ingester.push(textEvent('Hello '));
        const assertion = expect(ingester.drain()).rejects.toThrow(/whole snapshot/);
        await vi.advanceTimersByTimeAsync(60_000);
        await assertion;
        // Initial send + 2 resends, and no BatchIngester retries of the batch.
        expect(batches).toHaveLength(3);
        expect(onFatal).toHaveBeenCalledTimes(1);
      });

      it('does not defer the whole snapshot of a channel in resync on a splice-capable server', async () => {
        // The resync names `reasoning` although the batch carries only text, so
        // the reasoning channel stays in resync on a server that supports splice.
        const { batches, sink } = scriptedSink([
          spliceAck,
          { ...spliceAck, resyncSnapshots: ['reasoning'] },
        ]);
        const ingester = new CoalescingBatchIngester(sink);
        ingester.push(reasoningEvent('abc'));
        await ingester.drain();
        ingester.push(textEvent('x'));
        await ingester.drain();
        const before = batches.length;
        ingester.push(reasoningEvent('def'));
        await vi.advanceTimersByTimeAsync(150);
        expect(batches).toHaveLength(before + 1);
        expect(batches.at(-1)![0].data).toMatchObject({
          reasoning: 'abcdef',
          snapshotMode: 'replace',
        });
      });

      it('goes back to splices once a whole resend was acknowledged', async () => {
        const { batches, sink } = scriptedSink([spliceAck, resync]);
        const ingester = new CoalescingBatchIngester(sink);
        ingester.push(textEvent('a '));
        await ingester.drain();
        ingester.push(textEvent('b '));
        await ingester.drain();
        ingester.push(textEvent('c '));
        await ingester.drain();

        const modes = chunks(batches).map((c) => c.snapshotMode);
        expect(modes).toEqual(['replace', 'splice', 'replace', 'splice']);
        expect(chunks(batches)[3]).toMatchObject({ content: 'c ', snapshotOffset: 4 });
      });
    });

    it('turns a queued splice into a whole snapshot when the capability is lost before it leaves', async () => {
      const acks: any[] = [spliceAck, { accepted: true }];
      const batches: AgentStreamEvent[][] = [];
      let release!: () => void;
      const sink: IngestSink = {
        finish: vi.fn(async () => {}),
        ingest: vi.fn(async (events: AgentStreamEvent[]) => {
          batches.push([...events]);
          if (batches.length === 2) await new Promise<void>((r) => (release = r));
          return acks.shift() ?? { accepted: true };
        }),
      };
      const ingester = new CoalescingBatchIngester(sink);
      ingester.push(textEvent('Hello '));
      await ingester.drain();
      // Queued as a splice (capability still true) ...
      ingester.push(textEvent('wor'));
      ingester.push(toolEvent(1));
      const first = ingester.drain();
      await vi.advanceTimersByTimeAsync(0);
      expect(chunks(batches).at(-2)).toMatchObject({ snapshotMode: 'splice' });
      release();
      await first;
      // ... then the ack drops it; the next batch re-decides at send time.
      ingester.push(textEvent('ld'));
      await ingester.drain();
      const last = chunks(batches).at(-1)!;
      expect(last).toMatchObject({ content: 'Hello world', snapshotMode: 'replace' });
      expect(last.snapshotOffset).toBeUndefined();
    });

    it('re-decides a retried splice when the capability was lost in between', async () => {
      const calls: AgentStreamEvent[][] = [];
      let n = 0;
      const sink: IngestSink = {
        finish: vi.fn(async () => {}),
        ingest: vi.fn(async (events: AgentStreamEvent[]) => {
          calls.push([...events]);
          n++;
          if (n === 2) {
            // The failed attempt coincides with the capability disappearing.
            (ingester as any).spliceSupported = false;
            throw new Error('lost response');
          }
          return spliceAck as any;
        }),
      };
      const ingester: CoalescingBatchIngester = new CoalescingBatchIngester(sink);
      ingester.push(textEvent('Hello '));
      await ingester.drain();
      ingester.push(textEvent('world'));
      const drained = ingester.drain();
      await vi.advanceTimersByTimeAsync(2000);
      await drained;
      expect(calls[1][0].data).toMatchObject({ snapshotMode: 'splice' });
      expect(calls[2][0].data).toMatchObject({ content: 'Hello world', snapshotMode: 'replace' });
    });

    it('splices reasoning too, and restarts at the next message', async () => {
      const { batches, sink } = createRoundTripSink(spliceAck, 0);
      const ingester = new CoalescingBatchIngester(sink);
      ingester.push(reasoningEvent('think '));
      await ingester.drain();
      ingester.push(reasoningEvent('more'));
      await ingester.drain();
      ingester.push(makeEvent('stream_end'));
      ingester.push(reasoningEvent('fresh'));
      await ingester.drain();
      await vi.advanceTimersByTimeAsync(2000);

      const reasoning = chunks(batches).filter((d) => d.chunkType === 'reasoning');
      expect(reasoning[0]).toMatchObject({ reasoning: 'think ', snapshotMode: 'replace' });
      expect(reasoning[1]).toMatchObject({
        reasoning: 'more',
        snapshotMode: 'splice',
        snapshotOffset: 6,
      });
      expect(reasoning[2]).toMatchObject({ reasoning: 'fresh', snapshotMode: 'replace' });
      expect(reasoning[2].snapshotOffset).toBeUndefined();
    });

    it('does not queue a snapshot for a delta that adds no text', async () => {
      const { batches, sink } = createRoundTripSink(spliceAck, 0);
      const ingester = new CoalescingBatchIngester(sink);
      ingester.push(textEvent('abc'));
      await ingester.drain();
      ingester.push(textEvent(''));
      await ingester.drain();
      expect(chunks(batches)).toHaveLength(1);
    });
  });
});
