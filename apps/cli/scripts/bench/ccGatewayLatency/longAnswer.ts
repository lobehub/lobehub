/**
 * The `long` scenario: one long answer, measured for what it costs to carry
 * rather than how fast it starts. A text snapshot that resends the whole answer
 * on every ingest request grows the bytes with the square of the answer (2.88
 * MB for a 22 KB answer before splices), so this scenario gates the bytes the
 * device uploads and checks that what the user ends up reading is what Claude
 * Code wrote.
 */

/** One device → server request as `ingestProxy.ts` logged it. Bodies are never kept. */
export interface IngestLogRecord {
  /** Whether the server applied the batch (`accepted` in the ack). */
  accepted?: boolean;
  /** Events in the batch. */
  events?: number;
  method: string;
  /** Proxy round trip, ms. */
  ms: number;
  operationId?: string;
  path: string;
  /** Text snapshots sent whole. */
  replace?: number;
  /** UTF-8 bytes of the content of those whole snapshots. */
  replaceBytes?: number;
  reqBytes: number;
  resBytes: number;
  /** Channels the ack asked to resend whole (`resyncSnapshots`). */
  resyncs?: number;
  /** Text snapshots sent as a splice (prefix kept, tail replaced). */
  splice?: number;
  spliceBytes?: number;
  status: number;
  /** Epoch ms the request arrived. */
  t: number;
}

const INGEST_PATH = /aiAgent\.(heteroIngest|heteroFinish)/;

const utf8Bytes = (text: unknown) => (typeof text === 'string' ? Buffer.byteLength(text) : 0);

/** tRPC bodies are `{ json }`, or `{ "0": { json } }` when batched. */
const trpcInputs = (body: any): any[] => {
  if (!body || typeof body !== 'object') return [];
  if ('json' in body) return [body.json];
  return Object.values(body).map((entry: any) => entry?.json);
};

const trpcResults = (body: any): any[] =>
  (Array.isArray(body) ? body : [body]).map((entry) => entry?.result?.data?.json);

const parseJson = (text: string) => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

/**
 * The counts `ingestProxy.ts` logs for one request: its operation and how its
 * text snapshots were sent. Non-ingest requests only get their path and sizes.
 */
export const ingestRequestStats = (
  path: string,
  requestBody: string,
  responseBody: string,
): Partial<IngestLogRecord> => {
  if (!INGEST_PATH.test(path)) return {};
  const inputs = trpcInputs(parseJson(requestBody)).filter(Boolean);
  const stats = {
    events: 0,
    operationId: inputs[0]?.operationId as string | undefined,
    replace: 0,
    replaceBytes: 0,
    resyncs: 0,
    splice: 0,
    spliceBytes: 0,
  };
  for (const input of inputs) {
    for (const event of Array.isArray(input.events) ? input.events : []) {
      stats.events++;
      const data = event?.data;
      if (event?.type !== 'stream_chunk' || !data) continue;
      if (data.snapshotMode === 'replace') {
        stats.replace++;
        stats.replaceBytes += utf8Bytes(data.content);
      } else if (data.snapshotMode === 'splice') {
        stats.splice++;
        stats.spliceBytes += utf8Bytes(data.content);
      }
    }
  }
  const results = trpcResults(parseJson(responseBody)).filter(Boolean);
  const accepted = results.length > 0 ? results.every((r) => r.accepted !== false) : undefined;
  for (const result of results)
    if (Array.isArray(result.resyncSnapshots)) stats.resyncs += result.resyncSnapshots.length;
  return { ...stats, ...(accepted === undefined ? {} : { accepted }) };
};

export interface IngestStats {
  events: number;
  /** The largest single request body, bytes. */
  maxRequestBytes: number;
  /** Requests the server answered with an error or did not accept. */
  rejected: number;
  replace: number;
  replaceBytes: number;
  requestBytes: number;
  requests: number;
  resyncs: number;
  splice: number;
  spliceBytes: number;
}

export const parseIngestLog = (text: string): IngestLogRecord[] =>
  text
    .split('\n')
    .filter((line) => line.trim())
    .flatMap((line) => {
      const record = parseJson(line);
      return record && typeof record.path === 'string' ? [record as IngestLogRecord] : [];
    });

/** `heteroIngest` totals for one operation; `undefined` when the log has none. */
export const summarizeIngest = (
  records: IngestLogRecord[],
  operationId: string,
): IngestStats | undefined => {
  const mine = records.filter(
    (r) => r.operationId === operationId && /aiAgent\.heteroIngest/.test(r.path),
  );
  if (mine.length === 0) return undefined;
  const sum = (pick: (r: IngestLogRecord) => number | undefined) =>
    mine.reduce((total, r) => total + (pick(r) ?? 0), 0);
  return {
    events: sum((r) => r.events),
    maxRequestBytes: Math.max(...mine.map((r) => r.reqBytes)),
    rejected: mine.filter((r) => r.status !== 200 || r.accepted === false).length,
    replace: sum((r) => r.replace),
    replaceBytes: sum((r) => r.replaceBytes),
    requestBytes: sum((r) => r.reqBytes),
    requests: mine.length,
    resyncs: sum((r) => r.resyncs),
    splice: sum((r) => r.splice),
    spliceBytes: sum((r) => r.spliceBytes),
  };
};

/**
 * The text a Web client rebuilds from `stream_chunk` frames: a `replace` sets
 * the text, a `splice` keeps `snapshotOffset` characters and appends, and a
 * plain chunk appends. Each `stream_start` opens the next assistant message.
 */
export class WebTextReplica {
  readonly texts: string[] = [];
  replace = 0;
  splice = 0;
  /** Snapshot sequence numbers that skipped ahead (a lost snapshot). */
  seqGaps = 0;
  private lastSeq = 0;

  apply(type: string, data: Record<string, any> | undefined) {
    if (type === 'stream_start') {
      this.texts.push('');
      return;
    }
    if (type !== 'stream_chunk' || data?.chunkType !== 'text') return;
    if (this.texts.length === 0) this.texts.push('');
    const index = this.texts.length - 1;
    const content = typeof data.content === 'string' ? data.content : '';
    if (typeof data.snapshotSeq === 'number') {
      if (data.snapshotSeq > this.lastSeq + 1) this.seqGaps++;
      this.lastSeq = Math.max(this.lastSeq, data.snapshotSeq);
    }
    if (data.snapshotMode === 'replace') {
      this.replace++;
      this.texts[index] = content;
    } else if (data.snapshotMode === 'splice') {
      this.splice++;
      const kept = this.texts[index].slice(0, Math.max(0, Number(data.snapshotOffset) || 0));
      this.texts[index] = kept + content;
    } else {
      this.texts[index] += content;
    }
  }
}

export interface LongAnswerStats {
  /** UTF-8 bytes of Claude Code's answer (from the shim), else of the stored one. */
  answerBytes: number;
  /** Stored assistant text equals Claude Code's; `undefined` without the shim. */
  dbMatchesCc?: boolean;
  /** Absent without `--ingest-log`. */
  ingest?: IngestStats;
  /** The run's Redis trace log at its largest, before finish deletes it. */
  traceLog?: { peakBytes: number; peakEntries: number };
  web: { matchesCc?: boolean; replace: number; seqGaps: number; splice: number };
}

const joinTexts = (texts: string[]) => texts.filter((text) => text.length > 0).join('\n');

export const buildLongAnswerStats = (input: {
  ccTexts?: string[];
  dbTexts: string[];
  ingest?: IngestStats;
  traceLog?: LongAnswerStats['traceLog'];
  web: WebTextReplica;
}): LongAnswerStats => {
  const cc = input.ccTexts && joinTexts(input.ccTexts);
  const db = joinTexts(input.dbTexts);
  return {
    answerBytes: Buffer.byteLength(cc ?? db),
    dbMatchesCc: cc === undefined ? undefined : db === cc,
    ingest: input.ingest,
    traceLog: input.traceLog,
    web: {
      matchesCc: cc === undefined ? undefined : joinTexts(input.web.texts) === cc,
      replace: input.web.replace,
      seqGaps: input.web.seqGaps,
      splice: input.web.splice,
    },
  };
};

export interface LongAnswerBudget {
  /**
   * Ceiling on one ingest request. Set well above a batch of small splices
   * (a full 50-event batch is ~20 KB of envelopes) so a slow ack does not trip
   * it; what it catches is one request carrying the answer over and over.
   */
  maxIngestRequestBytes: number;
  /**
   * Ceiling on whole-snapshot bytes per answer byte. A splice stream sends the
   * text roughly once, plus a whole copy on each resync; resending it on every
   * request costs about half the request count instead (130× for the 22 KB
   * answer in production). Under 2 so that even a slow ack, which batches the
   * old stream into a few whole copies, fails: the pre-splice server sent 4 of
   * them for a 20 KB answer locally (2.4×), while a splice stream stays near 0.
   * Total request bytes are not gated: a fast local ack sends one request per
   * delta, so they track the ack speed more than the answer.
   */
  maxReplaceBytesPerAnswerByte: number;
  /** A shorter answer does not grow enough to tell the two apart. */
  minAnswerBytes: number;
}

export const LONG_ANSWER_BUDGET: LongAnswerBudget = {
  maxIngestRequestBytes: 64 * 1024,
  maxReplaceBytesPerAnswerByte: 1.5,
  minAnswerBytes: 8 * 1024,
};

/** Why a long turn fails its budget; empty when it passes. */
export const checkLongAnswer = (
  stats: LongAnswerStats,
  budget: LongAnswerBudget = LONG_ANSWER_BUDGET,
): string[] => {
  const problems: string[] = [];
  if (stats.dbMatchesCc === undefined)
    problems.push('stored text unverified: the device ran no Claude Code shim (see README)');
  else if (!stats.dbMatchesCc) problems.push("stored text differs from Claude Code's answer");
  if (stats.web.matchesCc === false) problems.push("streamed text differs from Claude Code's");
  if (stats.answerBytes < budget.minAnswerBytes)
    problems.push(`answer is ${stats.answerBytes} B, under the ${budget.minAnswerBytes} B needed`);

  const { ingest } = stats;
  if (!ingest) {
    problems.push('no ingest stats: run the device through ingestProxy.ts and pass --ingest-log');
    return problems;
  }
  if (ingest.maxRequestBytes > budget.maxIngestRequestBytes)
    problems.push(
      `largest ingest request ${ingest.maxRequestBytes} B > ${budget.maxIngestRequestBytes} B`,
    );
  const replaceCeiling = budget.maxReplaceBytesPerAnswerByte * stats.answerBytes;
  if (ingest.replaceBytes > replaceCeiling)
    problems.push(`whole-snapshot bytes ${ingest.replaceBytes} B > ${replaceCeiling} B`);
  if (ingest.rejected > 0) problems.push(`${ingest.rejected} ingest requests were not accepted`);
  return problems;
};
