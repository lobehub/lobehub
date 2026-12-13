import { ToolCallIdTooLongError } from '@lobechat/utils/toolCallIdIssue';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { TrpcClient } from '../api/client';
import { IngestTerminalError } from './BatchIngester';
import { TrpcIngestSink } from './TrpcIngestSink';

const setup = () => {
  const mutate = vi.fn();
  const ingestMutate = vi.fn();
  const client = {
    aiAgent: { heteroFinish: { mutate }, heteroIngest: { mutate: ingestMutate } },
  } as unknown as TrpcClient;
  return {
    ingestMutate,
    mutate,
    sink: new TrpcIngestSink(client, 'kimi-code', 'owned-op', 'owned-topic'),
  };
};
afterEach(() => vi.useRealTimers());

describe('heterogeneous completion delivery', () => {
  it('retries a backend outage using the identical completion receipt', async () => {
    vi.useFakeTimers();
    const { mutate, sink } = setup();
    mutate
      .mockRejectedValueOnce(new Error('fetch failed'))
      .mockResolvedValueOnce({ success: true });
    const completed = sink.finish({ result: 'success', sessionId: 'session' });
    const assertion = expect(completed).resolves.toBeUndefined();
    await vi.runAllTimersAsync();
    await assertion;
    expect(mutate).toHaveBeenCalledTimes(2);
    expect(mutate.mock.calls[0][0]).toEqual(mutate.mock.calls[1][0]);
    expect(mutate.mock.calls[1][0]).toMatchObject({
      operationId: 'owned-op',
      topicId: 'owned-topic',
      result: 'success',
    });
  });

  it('waits out an edge error page for minutes, not seconds', async () => {
    vi.useFakeTimers();
    const { mutate, sink } = setup();
    const htmlPage = new SyntaxError(`Unexpected token '<', "<!DOCTYPE "... is not valid JSON`);
    // Eight failures span ~43s — past the old 7-attempt cap, well inside the budget.
    for (let i = 0; i < 8; i++) mutate.mockRejectedValueOnce(htmlPage);
    mutate.mockResolvedValueOnce({ success: true });
    const completed = sink.finish({ result: 'success', sessionId: 'session' });
    const assertion = expect(completed).resolves.toBeUndefined();
    await vi.runAllTimersAsync();
    await assertion;
    expect(mutate).toHaveBeenCalledTimes(9);
  });

  it('gives up on an edge error page once the outage budget is spent', async () => {
    vi.useFakeTimers();
    const { mutate, sink } = setup();
    mutate.mockRejectedValue(
      new SyntaxError(`Unexpected token '<', "<!DOCTYPE "... is not valid JSON`),
    );
    const completed = sink.finish({ result: 'success' });
    const assertion = expect(completed).rejects.toThrow('is not valid JSON');
    await vi.advanceTimersByTimeAsync(4 * 60_000);
    await assertion;
    const calls = mutate.mock.calls.length;
    expect(calls).toBeGreaterThan(10);
    expect(calls).toBeLessThan(20);
  });

  it('explains a finished run whose output a server outage kept from uploading', () => {
    const { sink } = setup();
    const htmlPage = new SyntaxError(`Unexpected token '<', "<!DOCTYPE "... is not valid JSON`);
    const detail = sink.describeIngestFailure(htmlPage, true);
    expect(detail).toContain('The agent finished, but its output could not be uploaded');
    expect(detail).not.toContain('DOCTYPE');
    // A failing agent, or a failure that is not an outage, keeps its own message.
    expect(sink.describeIngestFailure(htmlPage, false)).toBe(htmlPage.message);
    expect(sink.describeIngestFailure(new Error('Denied'), true)).toBe('Denied');
  });

  it('does not retry an authorization rejection', async () => {
    const { mutate, sink } = setup();
    const error = Object.assign(new Error('Denied'), { data: { code: 'UNAUTHORIZED' } });
    mutate.mockRejectedValue(error);
    await expect(sink.finish({ result: 'error' })).rejects.toBe(error);
    expect(mutate).toHaveBeenCalledTimes(1);
  });

  it('passes on the wire features the server advertises, and none from an older server', async () => {
    const { ingestMutate, sink } = setup();

    ingestMutate.mockResolvedValueOnce({
      accepted: true,
      ack: true,
      capabilities: ['text-splice'],
    });
    await expect(sink.ingest([])).resolves.toMatchObject({ capabilities: ['text-splice'] });

    ingestMutate.mockResolvedValueOnce({ ack: true });
    expect((await sink.ingest([])).capabilities).toBeUndefined();
  });

  it('passes the channels the server asked to resync, ignoring unknown ones', async () => {
    const { ingestMutate, sink } = setup();
    ingestMutate.mockResolvedValueOnce({
      accepted: true,
      resyncSnapshots: ['text', 'bogus', 'reasoning'],
    });
    expect((await sink.ingest([])).resyncSnapshots).toEqual(['text', 'reasoning']);
    ingestMutate.mockResolvedValueOnce({ accepted: true });
    expect((await sink.ingest([])).resyncSnapshots).toBeUndefined();
  });

  it('reports the server verdict on an ingest batch, defaulting to accepted', async () => {
    const { ingestMutate, sink } = setup();

    // A server that predates the verdict answers `{ ack: true }` only.
    ingestMutate.mockResolvedValueOnce({ ack: true });
    await expect(sink.ingest([])).resolves.toEqual({ accepted: true, reason: undefined });

    ingestMutate.mockResolvedValueOnce({ accepted: false, ack: true, reason: 'stale-operation' });
    await expect(sink.ingest([])).resolves.toEqual({
      accepted: false,
      reason: 'stale-operation',
    });
  });

  it('surfaces exhausted transport retries instead of acknowledging delivery', async () => {
    vi.useFakeTimers();
    const { mutate, sink } = setup();
    mutate.mockRejectedValue(new Error('fetch failed'));
    const assertion = expect(sink.finish({ result: 'error' })).rejects.toThrow('fetch failed');
    await vi.runAllTimersAsync();
    await assertion;
    expect(mutate).toHaveBeenCalledTimes(7);
  });

  it('drops background tasks for the rest of the run once a server refuses them', async () => {
    const { ingestMutate, sink } = setup();
    const badRequest = Object.assign(new Error('Invalid input'), { data: { code: 'BAD_REQUEST' } });
    ingestMutate.mockRejectedValueOnce(badRequest).mockResolvedValue({ accepted: true });
    const chunk = {
      data: {},
      operationId: 'owned-op',
      stepIndex: 0,
      timestamp: 1,
      type: 'stream_chunk',
    };
    const task = { ...chunk, type: 'background_task' };

    await expect(sink.ingest([chunk, task] as any)).resolves.toEqual({ accepted: true });
    await sink.ingest([task, chunk] as any);

    expect(ingestMutate.mock.calls.map(([input]) => input.events.map((e: any) => e.type))).toEqual([
      ['stream_chunk', 'background_task'],
      ['stream_chunk'],
      ['stream_chunk'],
    ]);
  });

  it('keeps other refusals as they are', async () => {
    const { ingestMutate, sink } = setup();
    const badRequest = Object.assign(new Error('Invalid input'), { data: { code: 'BAD_REQUEST' } });
    ingestMutate.mockRejectedValue(badRequest);
    const chunk = {
      data: {},
      operationId: 'owned-op',
      stepIndex: 0,
      timestamp: 1,
      type: 'stream_chunk',
    };

    await expect(sink.ingest([chunk] as any)).rejects.toBe(badRequest);
    expect(ingestMutate).toHaveBeenCalledTimes(1);
  });

  it('ends the run instead of resending a batch whose tool call id the server cannot store', async () => {
    const { ingestMutate, sink } = setup();
    const tooLong = Object.assign(
      new ToolCallIdTooLongError(`call_1__thought__${'QUJD'.repeat(1500)}`),
      { data: { code: 'BAD_REQUEST' } },
    );
    ingestMutate.mockRejectedValue(tooLong);
    const chunk = {
      data: {},
      operationId: 'owned-op',
      stepIndex: 0,
      timestamp: 1,
      type: 'stream_chunk',
    };
    const task = { ...chunk, type: 'background_task' };

    const error = await sink.ingest([chunk, task] as any).catch((e: unknown) => e);

    // Terminal: BatchIngester fails the stream at once, and the drain error
    // (this message) becomes the run's error card.
    expect(error).toBeInstanceOf(IngestTerminalError);
    expect((error as Error).message).toBe(tooLong.message);
    // Not mistaken for an old server refusing background tasks either.
    expect(ingestMutate).toHaveBeenCalledTimes(1);
  });

  it('sends nothing for a batch of only background tasks once the server refused them', async () => {
    const { ingestMutate, sink } = setup();
    const badRequest = Object.assign(new Error('Invalid input'), { data: { code: 'BAD_REQUEST' } });
    ingestMutate.mockRejectedValueOnce(badRequest);
    const task = {
      data: {},
      operationId: 'owned-op',
      stepIndex: 0,
      timestamp: 1,
      type: 'background_task',
    };

    // The refused batch held only tasks: dropping them leaves nothing to send.
    await expect(sink.ingest([task] as any)).resolves.toEqual({ accepted: true });
    await expect(sink.ingest([task, task] as any)).resolves.toEqual({ accepted: true });

    expect(ingestMutate).toHaveBeenCalledTimes(1);
  });
});
