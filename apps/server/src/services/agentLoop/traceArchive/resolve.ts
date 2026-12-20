import type { AgentTraceSegmentEntry } from '@lobechat/types';
import { TRPCError } from '@trpc/server';
import { and, asc, eq, gt, inArray, isNotNull, lte } from 'drizzle-orm';
import pMap from 'p-map';

import { agentLoopTraceSteps as steps } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';

import { selectStep, type Step, type TraceObjects } from './codec';
import { indexedPool, needsDirectory, PoolDirectory } from './directory';
import { readPublishedSegment } from './health';
import { digest, expandStep, PoolIntegrityError, TracePool } from './pool';

// Read only immutable reference metadata. Tool steps without a model call
// carry no pool, so they never need to be downloaded to reconstruct a call.
export async function readPool(
  db: LobeChatDatabase,
  operationId: string,
  end: number,
  seal = false,
) {
  const pool = new TracePool();
  const directory = seal && needsDirectory(end) ? new PoolDirectory() : undefined;
  let after = 0;
  while (after < end) {
    const page = await db
      .select({ index: steps.poolIndex, seq: steps.seq })
      .from(steps)
      .where(
        and(
          eq(steps.operationId, operationId),
          gt(steps.seq, after),
          lte(steps.seq, end),
          isNotNull(steps.poolIndex),
        ),
      )
      .orderBy(asc(steps.seq))
      .limit(128);
    for (const row of page) {
      const link = pool.add(row.seq, row.index);
      directory?.add(row.seq, link);
    }
    if (page.length < 128) break;
    after = page.at(-1)!.seq;
  }
  await directory?.publish(db, operationId);
  return pool;
}

export const segmentColumns = {
  digest: steps.digest,
  objectKey: steps.objectKey,
  objectOffset: steps.objectOffset,
  seq: steps.seq,
  sizeBytes: steps.sizeBytes,
};

function segmentLoader(
  db: LobeChatDatabase,
  storage: TraceObjects,
  operationId: string,
  root: string,
) {
  const cache = new Map<string, Buffer>();
  // Only keep the selected segments. A 500-step prefix may involve hundreds
  // of other segments, all of which can be released immediately after use.
  return async (seqs: number[], visit: (seq: number, step: Step) => void, pin = false) => {
    type Entry = AgentTraceSegmentEntry & { objectKey: string; seq: number };
    const groups = new Map<string, Entry[]>();
    for (let offset = 0; offset < seqs.length; offset += 512) {
      const ids = seqs.slice(offset, offset + 512);
      const entries = await db
        .select(segmentColumns)
        .from(steps)
        .where(and(eq(steps.operationId, operationId), inArray(steps.seq, ids)));
      if (entries.length !== ids.length) throw new PoolIntegrityError();
      for (const entry of entries) {
        const group = groups.get(entry.objectKey) ?? [];
        group.push(entry);
        groups.set(entry.objectKey, group);
      }
    }
    // Metadata pages and producer batch boundaries need not coincide.
    // Group before GET, then cap in-flight decompressed segments.
    await pMap(
      groups,
      async ([key, entries]) => {
        const bytes =
          cache.get(key) ?? (await readPublishedSegment(db, storage, operationId, key, root));
        if (pin) cache.set(key, bytes);
        for (const entry of entries) visit(entry.seq, selectStep(entry, bytes));
      },
      { concurrency: 3 },
    );
  };
}

async function loadValues(
  load: ReturnType<typeof segmentLoader>,
  pool: TracePool,
  keys: string[],
  requested = new Map<number, Step>(),
) {
  const wanted = new Map<number, Set<string>>();
  const uses = new Map<string, number>();
  for (const key of keys) {
    const { seq } = pool.owner(key);
    const ids = wanted.get(seq) ?? new Set<string>();
    ids.add(key);
    wanted.set(seq, ids);
    uses.set(key, (uses.get(key) ?? 0) + 1);
  }
  const values = new Map<string, unknown>();
  let expanded = 0;
  const collect = (seq: number, step: Step) => {
    const ids = wanted.get(seq)!;
    for (const [name, value] of Object.entries(step.contextEngine?.pool ?? {})) {
      const key = digest(name);
      if (!ids.delete(key)) continue;
      const encoded = JSON.stringify(value);
      if (digest(encoded) !== pool.owner(key).digest) throw new PoolIntegrityError();
      expanded += Buffer.byteLength(encoded) * uses.get(key)!;
      if (expanded > 32 * 1024 * 1024)
        throw new TRPCError({
          code: 'PAYLOAD_TOO_LARGE',
          message: 'Use the streaming trace export for large contexts',
        });
      values.set(key, value);
    }
    if (ids.size) throw new PoolIntegrityError();
  };
  const remaining: number[] = [];
  for (const seq of wanted.keys()) {
    const step = requested.get(seq);
    if (step) collect(seq, step);
    else remaining.push(seq);
  }
  await load(remaining, collect);
  return values;
}

// Legacy dictionaries can publish a parameter before its first use. Resolve
// only the missing values. Never materialize the step's output message chain.
export function archivedParameters(
  db: LobeChatDatabase,
  storage: TraceObjects,
  operationId: string,
  root: string,
) {
  const load = segmentLoader(db, storage, operationId, root);
  return async (seq: number, ids: string[]) => {
    const pool =
      (await indexedPool(db, operationId, [seq])) ?? (await readPool(db, operationId, seq));
    const keys = ids.map((id) => digest(id));
    const values = await loadValues(load, pool, keys);
    return new Map(ids.map((id, i) => [id, values.get(keys[i])]));
  };
}

export async function frozenSteps(
  db: LobeChatDatabase,
  storage: TraceObjects,
  operationId: string,
  root: string,
  selected: number[],
) {
  const load = segmentLoader(db, storage, operationId, root);
  const requested = new Map<number, Step>();
  await load([...new Set(selected)], (seq, step) => requested.set(seq, step), true);
  const raw = selected.map((seq) => requested.get(seq)!);
  if (!raw.some(({ contextEngine: ce }) => ce?.inputRefs || ce?.outputRef)) return raw;
  const roots = selected.filter(
    (_, i) => raw[i].contextEngine?.inputRefs || raw[i].contextEngine?.outputRef,
  );
  const pool =
    (await indexedPool(db, operationId, roots)) ??
    (await readPool(db, operationId, Math.max(...roots)));
  const plans = raw.map(({ contextEngine }) => pool.plan(contextEngine ?? {}));
  const keys = plans.flatMap((plan) => [
    ...Object.values(plan.inputs ?? {}),
    ...(plan.messages ?? []),
  ]);
  const values = await loadValues(load, pool, keys, requested);
  return raw.map((step, i) => expandStep(step, plans[i], values));
}
