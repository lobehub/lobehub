import { createHash } from 'node:crypto';

import type { StepSnapshot } from '@lobechat/agent-tracing';
import { MODEL_GENERATION_KEYS } from '@lobechat/agent-tracing/modelPayload';
import { z } from 'zod';

type Context = NonNullable<StepSnapshot['contextEngine']>;
export const digest = (bytes: Uint8Array | string) =>
  createHash('sha256').update(bytes).digest('hex');

const ref = z.string().min(1).max(256);
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const list = z.object({ base: ref.optional(), refs: z.array(ref).max(65536) });
export const contextSchema = z.looseObject({
  inputRefs: z.record(ref, ref).optional(),
  outputRef: ref.optional(),
  pool: z.record(ref, z.unknown()).optional(),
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
  if (Object.keys(ce.pool ?? {}).length > 65536 || Object.keys(ce.inputRefs ?? {}).length > 1024)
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

type Owner = { digest: string; seq: number };
export type FrozenPlan = { inputs?: Record<string, string>; messages?: string[] };

/** Apply the immutable prefix in step order, irrespective of batch arrival order. */
export class TracePool {
  private owners = new Map<string, Owner>();
  private lists = new Map<string, { base?: string; refs: string[]; seq: number; link: PoolLink }>();

  add(seq: number, data: unknown, mode: 'all' | 'list' | 'values' = 'all'): PoolLink {
    const parsed = manifest.safeParse(data);
    if (!parsed.success) return broken();
    const { entries, inputs, output, list: node } = parsed.data;
    for (const [key, hash] of entries) {
      const previous = this.owners.get(key);
      if (previous && previous.digest !== hash) return broken();
      if (!previous) this.owners.set(key, { digest: hash, seq });
    }
    const sources = (keys: string[]) =>
      [...new Set(keys.map((key) => this.owner(key).seq))].filter((id) => id !== seq);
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
    if (ce.inputRefs)
      result.inputs = Object.fromEntries(
        Object.entries(ce.inputRefs).map(([k, v]) => [k, digest(v)]),
      );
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
  const input = Object.fromEntries(
    Object.entries(plan.inputs ?? {}).map(([k, id]) => [k, resolve(id)]),
  );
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
export function legacyCalls() {
  const parameters = new Map<string, unknown>();
  let previousTools: string | undefined;
  return <T extends StepSnapshot>(step: T): T => {
    const ce = step.contextEngine;
    if (!ce?.inputRefs) return step;
    // Different request keys may share one interned value (e.g. 0). Keep
    // input parameters only, never the growing list of message bodies.
    for (const id of Object.values(ce.inputRefs)) {
      if (Object.hasOwn(ce.pool ?? {}, id)) parameters.set(id, ce.pool![id]);
    }
    const input: Record<string, unknown> = {};
    for (const key of [...MODEL_GENERATION_KEYS, 'tools']) {
      const id = ce.inputRefs[key];
      if (!id) continue;
      if (!parameters.has(id)) return broken();
      input[key] = parameters.get(id);
    }
    const id = ce.inputRefs.tools;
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
