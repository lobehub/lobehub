import { createHash } from 'node:crypto';

import type { StepSnapshot } from '@lobechat/agent-tracing';
import { MODEL_GENERATION_KEYS } from '@lobechat/agent-tracing/modelPayload';
import type { AgentTraceSegmentEntry } from '@lobechat/types';
import { z } from 'zod';

type Context = NonNullable<StepSnapshot['contextEngine']>;
export const digest = (bytes: Uint8Array | string) =>
  createHash('sha256').update(bytes).digest('hex');

const isRef = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= 256;
const ref = z.custom<string>(isRef);
const maxInputs = 1024;
const maxValues = 65536;

// Zod's default record parser skips the "__proto__" entry. Trace dictionaries
// are serialized data, so validate every own key, even a built-in property name.
function validDictionary(value: unknown, inputs: boolean) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const keys = Object.keys(value);
  return (
    keys.length <= (inputs ? maxInputs : maxValues) &&
    keys.every((key) => isRef(key) && (!inputs || isRef((value as Record<string, unknown>)[key])))
  );
}

function mapOwn<T, R>(source: Record<string, T>, project: (value: T) => R): Record<string, R> {
  const result: Record<string, R> = Object.create(null);
  for (const [key, value] of Object.entries(source)) result[key] = project(value);
  return result;
}

const hash = z.string().regex(/^[a-f0-9]{64}$/);
const list = z.object({ base: ref.optional(), refs: z.array(ref).max(65536) });
export const contextSchema = z.looseObject({
  inputRefs: z.custom<Record<string, string>>((value) => validDictionary(value, true)).optional(),
  outputRef: ref.optional(),
  pool: z.custom<Record<string, unknown>>((value) => validDictionary(value, false)).optional(),
});
const manifest = z.object({
  entries: z.array(z.tuple([hash, hash])),
  inputs: z.array(hash),
  list: z.object({ base: hash.optional(), refs: z.array(hash) }).optional(),
  output: hash.optional(),
  version: z.literal(1),
});

export class PoolIntegrityError extends Error {
  constructor() {
    super('Incomplete or conflicting trace context references');
  }
}

const broken = (): never => {
  throw new PoolIntegrityError();
};

// The index contains hashes and list edges only. In particular, a new
// message or tool definition stays in its original private segment.
export function indexContext(ce?: Context) {
  if (!ce?.pool && !ce?.inputRefs && !ce?.outputRef) return null;
  if (
    Object.keys(ce.pool ?? {}).length > maxValues ||
    Object.keys(ce.inputRefs ?? {}).length > maxInputs
  )
    return broken();
  const entries = Object.entries(ce.pool ?? {}).map(([name, value]) => [
    digest(name),
    digest(JSON.stringify(value)),
  ]);
  const inputs = Object.values(ce.inputRefs ?? {}).map((key) => digest(key));
  const output = ce.outputRef === undefined ? undefined : digest(ce.outputRef);
  const node =
    ce.outputRef && Object.hasOwn(ce.pool ?? {}, ce.outputRef)
      ? list.parse(ce.pool![ce.outputRef])
      : undefined;
  return {
    entries,
    inputs,
    output,
    version: 1,
    list: node && { base: node.base && digest(node.base), refs: node.refs.map((id) => digest(id)) },
  };
}

// One tuple per step. The range [start, seq] joins consecutive list
// nodes whose message values are local. Earlier message and parameter
// owners are direct pointers, not their own unrelated list histories.
export type PoolLink = [start: number, parent: number, values: number[], inputs: number[]];

export type ValueLocation = AgentTraceSegmentEntry & { objectKey: string; seq: number };
type Owner = { digest: string; location: ValueLocation };
export type FrozenPlan = { inputs?: Record<string, string>; messages?: string[] };

/** Apply the immutable prefix in step order, irrespective of batch arrival order. */
export class TracePool {
  private owners = new Map<string, Owner>();
  private lists = new Map<string, { base?: string; refs: string[]; seq: number; link: PoolLink }>();

  add(
    row: ValueLocation & { poolIndex?: unknown },
    mode: 'all' | 'list' | 'values' = 'all',
  ): PoolLink {
    const { seq, objectKey, objectOffset, sizeBytes, digest: stepDigest } = row;
    const parsed = manifest.safeParse(row.poolIndex);
    if (!parsed.success) return broken();
    const { entries, inputs, output, list: node } = parsed.data;
    // Preserve only the authenticated slice, never the whole leaf. Value
    // resolution must still verify the segment, step and value digests.
    const location = { seq, objectKey, objectOffset, sizeBytes, digest: stepDigest };
    for (const [key, hash] of entries) {
      const previous = this.owners.get(key);
      if (previous && previous.digest !== hash) return broken();
      if (!previous) this.owners.set(key, { digest: hash, location });
    }
    const sources = (keys: string[]) =>
      [...new Set(keys.map((key) => this.owner(key).location.seq))].filter((id) => id !== seq);
    const link: PoolLink = [seq, 0, [], mode === 'all' ? sources(inputs) : []];
    if (mode === 'values') return link;
    if (node) {
      if (!output) return broken();
      this.owner(output);
      link[2] = sources(node.refs);
      if (node.base) {
        const parent = this.lists.get(node.base);
        if (!parent) return broken();
        if (!link[2].length && !parent.link[2].length && parent.seq === seq - 1) {
          link[0] = parent.link[0];
          link[1] = parent.link[1];
        } else {
          link[1] = parent.seq;
        }
      }
      this.lists.set(output, { ...node, seq, link });
    } else if (output) {
      const source = this.lists.get(output);
      if (!source) return broken();
      link[1] = source.seq;
    }
    return link;
  }

  owner(key: string): Owner {
    return this.owners.get(key) ?? broken();
  }

  plan(ce: Context): FrozenPlan {
    const result: FrozenPlan = {};
    if (ce.inputRefs) result.inputs = mapOwn(ce.inputRefs, digest);
    if (ce.outputRef) {
      let cursor: string | undefined = digest(ce.outputRef);
      const chain: string[][] = [];
      while (cursor) {
        const node = this.lists.get(cursor);
        if (!node || chain.length >= this.lists.size) return broken();
        chain.push(node.refs);
        cursor = node.base;
      }
      result.messages = chain.reverse().flat();
    }
    return result;
  }
}

function withPayload<T extends StepSnapshot>(
  step: T,
  input: Record<string, unknown>,
  tools?: unknown[],
) {
  const ctx = step.context ?? { phase: step.stepType };
  const payload: Record<string, unknown> = {
    ...(ctx.payload && typeof ctx.payload === 'object' ? ctx.payload : {}),
  };
  for (const key of MODEL_GENERATION_KEYS) if (Object.hasOwn(input, key)) payload[key] = input[key];
  if (tools !== undefined) payload.tools = tools;
  return { ...step, context: { ...ctx, payload } };
}

export function expandStep<T extends StepSnapshot>(
  step: T,
  plan: FrozenPlan,
  values: Map<string, unknown>,
): T {
  if (!step.contextEngine || (!plan.inputs && !plan.messages)) return step;
  const { inputRefs: _inputs, outputRef: _output, pool: _pool, ...ce } = step.contextEngine;
  const resolve = (id: string) => (values.has(id) ? values.get(id) : broken());
  const input = mapOwn(plan.inputs ?? {}, resolve);
  if (plan.inputs) ce.input = input;
  if (plan.messages) ce.output = plan.messages.map(resolve);
  return withPayload(
    { ...step, contextEngine: ce },
    input,
    Array.isArray(input.tools) ? input.tools : undefined,
  );
}

// Legacy CLI readers use context.payload for generation parameters and
// inherit the last recorded tools array. Keep the pooled messages intact
// and only repeat definitions when they change, including an explicit reset.
export function legacyCalls(
  coldRead: (seq: number, ids: string[]) => Promise<Map<string, unknown>>,
) {
  const parameters = new Map<string, unknown>();
  let previousTools: string | undefined;
  return async <T extends StepSnapshot>(step: T): Promise<T> => {
    const ce = step.contextEngine;
    if (!ce?.inputRefs) return step;
    // Different request keys may share one interned value (e.g. 0). Keep
    // input parameters only, never the growing list of message bodies.
    for (const id of Object.values(ce.inputRefs)) {
      if (Object.hasOwn(ce.pool ?? {}, id)) parameters.set(id, ce.pool![id]);
    }
    const refs = ce.inputRefs;
    const keys = [...MODEL_GENERATION_KEYS, 'tools'].filter((key) => Object.hasOwn(refs, key));
    const missing = new Set(keys.map((key) => refs[key]).filter((id) => !parameters.has(id)));
    if (missing.size) {
      const extra = await coldRead(step.stepIndex + 1, [...missing]);
      for (const id of missing) {
        if (!extra.has(id)) return broken();
        parameters.set(id, extra.get(id));
      }
    }
    const input: Record<string, unknown> = Object.create(null);
    for (const key of keys) input[key] = parameters.get(refs[key]);
    const id = Object.hasOwn(ce.inputRefs, 'tools') ? ce.inputRefs.tools : undefined;
    const changed = id !== previousTools;
    previousTools = id;
    if (id && !Array.isArray(input.tools)) return broken();
    return withPayload(
      step,
      input,
      changed ? ((input.tools as unknown[] | undefined) ?? []) : undefined,
    );
  };
}
