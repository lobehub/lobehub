import { describe, expect, it } from 'vitest';

import {
  buildLongAnswerStats,
  checkLongAnswer,
  type IngestLogRecord,
  ingestRequestStats,
  type IngestStats,
  LONG_ANSWER_BUDGET,
  parseIngestLog,
  summarizeIngest,
  WebTextReplica,
} from './longAnswer';

const INGEST = '/trpc/lambda/aiAgent.heteroIngest';

const chunk = (data: Record<string, unknown>) => ({
  data: { chunkType: 'text', ...data },
  type: 'stream_chunk',
});

describe('ingestRequestStats', () => {
  it('counts whole and spliced snapshots, resyncs and acceptance', () => {
    const body = JSON.stringify({
      json: {
        events: [
          chunk({ content: 'héllo', snapshotMode: 'replace' }),
          chunk({ content: ' world', snapshotMode: 'splice', snapshotOffset: 5 }),
          { data: {}, type: 'stream_start' },
        ],
        operationId: 'op-1',
      },
    });
    const ack = JSON.stringify({
      result: { data: { json: { accepted: true, resyncSnapshots: [{ channel: 'text' }] } } },
    });
    expect(ingestRequestStats(INGEST, body, ack)).toEqual({
      accepted: true,
      events: 3,
      operationId: 'op-1',
      replace: 1,
      replaceBytes: 6,
      resyncs: 1,
      splice: 1,
      spliceBytes: 6,
    });
  });

  it('reads batched bodies and leaves other paths alone', () => {
    const batched = JSON.stringify({
      '0': { json: { events: [chunk({ content: 'x' })], operationId: 'op' } },
    });
    expect(
      ingestRequestStats(INGEST, batched, '[{"result":{"data":{"json":{"accepted":false}}}}]'),
    ).toMatchObject({
      accepted: false,
      events: 1,
      operationId: 'op',
    });
    expect(ingestRequestStats('/trpc/lambda/message.getMessages', '{}', '{}')).toEqual({});
  });
});

describe('summarizeIngest', () => {
  const record = (partial: Partial<IngestLogRecord>): IngestLogRecord => ({
    method: 'POST',
    ms: 1,
    operationId: 'op',
    path: INGEST,
    reqBytes: 100,
    resBytes: 10,
    status: 200,
    t: 0,
    ...partial,
  });

  it("totals one operation's ingest requests only", () => {
    const log = [
      record({ replace: 1, replaceBytes: 50, reqBytes: 300 }),
      record({ resyncs: 1, splice: 2, spliceBytes: 20 }),
      record({ accepted: false }),
      record({ operationId: 'other', reqBytes: 9999 }),
      record({ path: '/trpc/lambda/aiAgent.heteroFinish', reqBytes: 9999 }),
    ];
    const parsed = parseIngestLog(`${log.map((r) => JSON.stringify(r)).join('\n')}\ntorn{`);
    expect(summarizeIngest(parsed, 'op')).toEqual({
      events: 0,
      maxRequestBytes: 300,
      rejected: 1,
      replace: 1,
      replaceBytes: 50,
      requestBytes: 500,
      requests: 3,
      resyncs: 1,
      splice: 2,
      spliceBytes: 20,
    });
    expect(summarizeIngest(parsed, 'none')).toBeUndefined();
  });
});

describe('WebTextReplica', () => {
  it('rebuilds text from replace, splice and plain chunks per message', () => {
    const web = new WebTextReplica();
    web.apply('stream_start', {});
    web.apply('stream_chunk', {
      chunkType: 'text',
      content: 'Hello wor',
      snapshotMode: 'replace',
      snapshotSeq: 1,
    });
    web.apply('stream_chunk', {
      chunkType: 'text',
      content: 'world!',
      snapshotMode: 'splice',
      snapshotOffset: 6,
      snapshotSeq: 2,
    });
    web.apply('stream_chunk', { chunkType: 'reasoning', content: 'ignored' });
    web.apply('stream_start', {});
    web.apply('stream_chunk', { chunkType: 'text', content: 'Bye' });
    expect(web.texts).toEqual(['Hello world!', 'Bye']);
    expect(web).toMatchObject({ replace: 1, seqGaps: 0, splice: 1 });
  });

  it('counts a skipped snapshot sequence', () => {
    const web = new WebTextReplica();
    web.apply('stream_chunk', {
      chunkType: 'text',
      content: 'a',
      snapshotMode: 'replace',
      snapshotSeq: 1,
    });
    web.apply('stream_chunk', {
      chunkType: 'text',
      content: 'c',
      snapshotMode: 'splice',
      snapshotOffset: 1,
      snapshotSeq: 3,
    });
    expect(web.seqGaps).toBe(1);
  });
});

describe('checkLongAnswer', () => {
  const answer = 'x'.repeat(16 * 1024);
  const ingest = (partial: Partial<IngestStats> = {}): IngestStats => ({
    events: 600,
    maxRequestBytes: 1500,
    rejected: 0,
    replace: 1,
    replaceBytes: 200,
    requestBytes: 270_000,
    requests: 570,
    resyncs: 0,
    splice: 560,
    spliceBytes: answer.length,
    ...partial,
  });
  const web = () => {
    const replica = new WebTextReplica();
    replica.apply('stream_chunk', { chunkType: 'text', content: answer, snapshotMode: 'replace' });
    return replica;
  };

  it('passes a splice stream whose stored and streamed text match Claude Code', () => {
    const stats = buildLongAnswerStats({
      ccTexts: [answer],
      dbTexts: [answer],
      ingest: ingest(),
      web: web(),
    });
    expect(stats).toMatchObject({
      answerBytes: answer.length,
      dbMatchesCc: true,
      web: { matchesCc: true },
    });
    expect(checkLongAnswer(stats)).toEqual([]);
  });

  it('catches the whole answer resent on every request', () => {
    // The old bug: 2.88 MB of whole snapshots for a 22 KB answer.
    const stats = buildLongAnswerStats({
      ccTexts: [answer],
      dbTexts: [answer],
      ingest: ingest({ maxRequestBytes: 30_000, replace: 560, replaceBytes: 2_880_000, splice: 0 }),
      web: web(),
    });
    expect(checkLongAnswer(stats)).toEqual([
      `whole-snapshot bytes 2880000 B > ${LONG_ANSWER_BUDGET.maxReplaceBytesPerAnswerByte * answer.length} B`,
    ]);
  });

  // The pre-splice server measured locally: a slow ack batched the stream
  // into 4 whole copies of a 20 KB answer, 2.4× its size.
  it('catches whole snapshots even when a slow ack batches them into a few requests', () => {
    const stats = buildLongAnswerStats({
      ccTexts: [answer],
      dbTexts: [answer],
      ingest: ingest({
        maxRequestBytes: 22_700,
        replace: 4,
        replaceBytes: Math.round(2.4 * answer.length),
        requests: 6,
        splice: 0,
      }),
      web: web(),
    });
    expect(checkLongAnswer(stats)).toEqual([
      `whole-snapshot bytes ${Math.round(2.4 * answer.length)} B > ${LONG_ANSWER_BUDGET.maxReplaceBytesPerAnswerByte * answer.length} B`,
    ]);
  });

  it('does not gate total bytes, which follow the ack speed', () => {
    const stats = buildLongAnswerStats({
      ccTexts: [answer],
      dbTexts: [answer],
      ingest: ingest({ requestBytes: 5_000_000, requests: 4000 }),
      web: web(),
    });
    expect(checkLongAnswer(stats)).toEqual([]);
  });

  it('reports a stored text that differs, an oversized request and missing evidence', () => {
    expect(
      checkLongAnswer(
        buildLongAnswerStats({
          ccTexts: [answer],
          dbTexts: [answer.slice(1)],
          ingest: ingest({ maxRequestBytes: 100_000, rejected: 2 }),
          web: web(),
        }),
      ),
    ).toEqual([
      "stored text differs from Claude Code's answer",
      `largest ingest request 100000 B > ${LONG_ANSWER_BUDGET.maxIngestRequestBytes} B`,
      '2 ingest requests were not accepted',
    ]);
    expect(
      checkLongAnswer(buildLongAnswerStats({ dbTexts: ['short'], web: new WebTextReplica() })),
    ).toEqual([
      'stored text unverified: the device ran no Claude Code shim (see README)',
      `answer is 5 B, under the ${LONG_ANSWER_BUDGET.minAnswerBytes} B needed`,
      'no ingest stats: run the device through ingestProxy.ts and pass --ingest-log',
    ]);
  });
});
