import { createHash } from 'node:crypto';

import type { StepSnapshot } from '@lobechat/agent-tracing';
import { MODEL_GENERATION_KEYS } from '@lobechat/agent-tracing/modelPayload';
import { z } from 'zod';

import { TraceObjectLost } from './storage';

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
  /** Values that only the bodies of requests refer to. */
  requests: z.array(z.tuple([hash, hash])).optional(),
  version: z.literal(1),
});

export class PoolIntegrityError extends TraceObjectLost {
  constructor() {
    super('Incomplete or conflicting trace context references');
  }
}

const broken = (): never => {
  throw new PoolIntegrityError();
};

// One tuple per step. The range [start, seq] joins consecutive list
// nodes whose message values are local. Earlier message and parameter
// owners are direct pointers, not their own unrelated list histories.
export type PoolLink = [start: number, parent: number, values: number[], inputs: number[]];

/** Where a step lies in its uncompressed segment. */
export interface SegmentSlice {
  digest: string;
  objectOffset: number;
  sizeBytes: number;
}

export type ValueLocation = SegmentSlice & { objectKey: string; seq: number };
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
