import { expect, it } from 'vitest';

import type { heteroTraceLog as HeteroTraceLog } from './heteroTraceLog';

/**
 * The trace log's behaviour, shared by the in-memory run
 * (`heteroTraceLog.test.ts`) and the real-Redis run of its scripts
 * (`heteroTraceLog.realRedis.test.ts`), so the emulation cannot drift from them.
 */
export const defineHeteroTraceLogCases = (getLog: () => typeof HeteroTraceLog) => {
  let run = 0;
  // A fresh operation per case keeps a real Redis free of cross-case state.
  const nextOp = () => `op-${Date.now()}-${++run}`;
  const event = (i: number) => ({ data: { content: `chunk ${i}` }, stepIndex: 0, timestamp: i });

  it('reads back every appended event in order, across read pages', async () => {
    const log = getLog();
    const op = nextOp();
    // More batches than one read page, so the read has to page.
    const batches = Array.from({ length: 150 }, (_, i) => [event(2 * i), event(2 * i + 1)]);
    for (const batch of batches) await log.append(op, batch);

    expect(await log.read(op)).toEqual(batches.flat());
  });

  it('keeps a batch delivered twice twice, for the reader to drop', async () => {
    const log = getLog();
    const op = nextOp();
    await log.append(op, [event(1)]);
    await log.append(op, [event(1)]);

    expect(await log.read(op)).toEqual([event(1), event(1)]);
  });

  it('reads an unknown or removed log as empty', async () => {
    const log = getLog();
    const op = nextOp();
    expect(await log.read(op)).toEqual([]);

    await log.append(op, [event(1)]);
    await log.remove(op);
    expect(await log.read(op)).toEqual([]);
  });
};
