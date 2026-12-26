import {
  isListNode,
  recordedRequests,
  requestValues,
  restoreRequest,
  type SentRequest,
} from '@lobechat/agent-tracing/modelRequest';
import { TRPCError } from '@trpc/server';
import pMap from 'p-map';

import { readSegment, selectStep, type Step } from './codec';
import { indexedPool } from './directory';
import type { TraceManifest } from './manifest';
import { digest, expandStep, PoolIntegrityError, TracePool, type ValueLocation } from './pool';
import { TraceObjectLost } from './storage';

/** What one answer may hold. Whole traces are downloaded instead. */
const maxExpanded = 32 * 1024 * 1024;
export const tooLarge = () =>
  new TRPCError({
    code: 'PAYLOAD_TOO_LARGE',
    message: 'This is too large to be read by step. Download the trace instead.',
  });

// Read only immutable reference metadata. Tool steps without a model call
// carry no pool, so they never need to be downloaded to reconstruct a call.
async function readPool(index: TraceManifest, end: number) {
  const pool = new TracePool();
  for (let start = 1; start <= end; start += 128)
    for (const row of await index.range(start, Math.min(end, start + 127))) {
      if (!row.poolIndex) continue;
      try {
        pool.add(row);
      } catch (error) {
        // It refers to a step that is lost. Later steps may not need either.
        if (!(error instanceof PoolIntegrityError)) throw error;
      }
    }
  return pool;
}

function segmentLoader({ objects, root }: TraceManifest) {
  const cache = new Map<string, Buffer>();
  // Only keep the selected segments. A 500-step prefix may involve hundreds
  // of other segments, all of which can be released immediately after use.
  return async (
    locations: ValueLocation[],
    visit: (seq: number, step: Step) => void,
    pin = false,
  ) => {
    // Metadata pages and producer batch boundaries need not coincide.
    // Group before GET, then cap in-flight decompressed segments.
    await pMap(
      Map.groupBy(locations, ({ objectKey }) => objectKey),
      async ([key, entries]) => {
        const bytes = cache.get(key) ?? (await readSegment(objects, key, root));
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
  const wanted = new Map<number, { ids: Set<string>; location: ValueLocation }>();
  const uses = new Map<string, number>();
  for (const key of keys) {
    const { location } = pool.owner(key);
    const group = wanted.get(location.seq) ?? { ids: new Set<string>(), location };
    group.ids.add(key);
    wanted.set(location.seq, group);
    uses.set(key, (uses.get(key) ?? 0) + 1);
  }
  const values = new Map<string, unknown>();
  let expanded = 0;
  const collect = (seq: number, step: Step) => {
    const { ids } = wanted.get(seq)!;
    for (const [name, value] of Object.entries(step.contextEngine?.pool ?? {})) {
      const key = digest(name);
      if (!ids.delete(key)) continue;
      const encoded = JSON.stringify(value);
      if (digest(encoded) !== pool.owner(key).digest) throw new PoolIntegrityError();
      expanded += Buffer.byteLength(encoded) * uses.get(key)!;
      if (expanded > maxExpanded) throw tooLarge();
      values.set(key, value);
    }
    if (ids.size) throw new PoolIntegrityError();
  };
  const remaining: ValueLocation[] = [];
  for (const { location } of wanted.values()) {
    const step = requested.get(location.seq);
    if (step) collect(location.seq, step);
    else remaining.push(location);
  }
  await load(remaining, collect);
  return values;
}

/** Reads steps with everything their model requests consisted of. */
export async function frozenSteps(index: TraceManifest, selected: number[]) {
  const load = segmentLoader(index);
  const requested = new Map<number, Step>();
  const targets = await index.selection([...new Set(selected)]);
  if (targets.some(({ sizeBytes }) => sizeBytes > maxExpanded)) throw tooLarge();
  await load(targets, (seq, step) => requested.set(seq, step), true);
  const raw = selected.map((seq) => index.withCompletion(requested.get(seq)!));
  const refers = ({ contextEngine: ce }: Step) => !!(ce?.inputRefs || ce?.outputRef);
  if (!raw.some(refers)) return raw;
  const roots = selected.filter((_, i) => refers(raw[i]));
  const pool = (await indexedPool(index, roots)) ?? (await readPool(index, Math.max(...roots)));
  const plans = raw.map(({ contextEngine }) => pool.plan(contextEngine ?? {}));
  const keys = plans.flatMap((plan) => [
    ...Object.values(plan.inputs ?? {}),
    ...(plan.messages ?? []),
  ]);
  const values = await loadValues(load, pool, keys, requested);
  return raw.map((step, i) => expandStep(step, plans[i], values));
}

/** Reads a step without what it refers to. */
export async function plainStep(index: TraceManifest, seq: number) {
  const [target] = await index.entries([seq]);
  if (!target) throw new TraceObjectLost();
  if (target.sizeBytes > maxExpanded) throw tooLarge();
  const step = selectStep(target, await readSegment(index.objects, target.objectKey, index.root));
  return index.withCompletion(step);
}

/**
 * The bodies of the requests of one step, as they were sent.
 *
 * A request only refers to values of its own or an earlier step, and a list
 * only continues an earlier one. So one pass backwards finds everything, and
 * the index tells which segments can be skipped.
 */
export async function stepRequests(index: TraceManifest, seq: number) {
  const requests = recordedRequests(await plainStep(index, seq));
  const values = new Map<string, unknown>();
  const wanted = new Map<string, string>();
  const lists = new Set<string>();
  let size = 0;

  const want = (ref: string, list = false) => {
    if (list) lists.add(ref);
    if (!values.has(ref)) wanted.set(ref, digest(ref));
    else if (list) follow(ref);
  };
  function follow(ref: string) {
    const node = values.get(ref);
    if (!isListNode(node)) return;
    for (const one of node.refs) want(one);
    if (node.base) want(node.base, true);
  }
  for (const [, { fields }] of requests)
    for (const [, ref, kind] of fields ?? []) want(ref, kind === 'list');

  const take = (step: Step) => {
    const pool = new Map(requestValues(step));
    // A list adds further names while this goes on, which this step may have too.
    for (const ref of wanted.keys()) {
      if (!pool.has(ref)) continue;
      wanted.delete(ref);
      values.set(ref, pool.get(ref));
      size += Buffer.byteLength(JSON.stringify(pool.get(ref)));
      if (size > maxExpanded) throw tooLarge();
      if (lists.has(ref)) follow(ref);
    }
  };

  let segment: { bytes: Buffer; key: string } | undefined;
  for (let end = seq; end >= 1 && wanted.size; end -= 128)
    for (const entry of (await index.range(Math.max(1, end - 127), end)).reverse()) {
      if (!wanted.size) break;
      const pools = entry.poolIndex as
        { entries: [string, string][]; requests?: [string, string][] } | undefined;
      const names = new Set(wanted.values());
      if (![...(pools?.entries ?? []), ...(pools?.requests ?? [])].some(([one]) => names.has(one)))
        continue;
      if (segment?.key !== entry.objectKey)
        segment = {
          bytes: await readSegment(index.objects, entry.objectKey, index.root),
          key: entry.objectKey,
        };
      take(selectStep(entry, segment.bytes));
    }

  return restoreAll(requests, (ref) => values.get(ref));
}

export function restoreAll(
  requests: ReturnType<typeof recordedRequests>,
  lookup: (ref: string) => unknown,
) {
  let size = 0;
  return requests.map(([llmCallId, request]): { llmCallId: string } & SentRequest => {
    const sent = restoreRequest(request, lookup);
    // Several requests of a step can share most of their values.
    size += sent.body?.length ?? 0;
    if (size > maxExpanded) throw tooLarge();
    return { llmCallId, ...sent };
  });
}
