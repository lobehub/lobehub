import { equals } from '@bufbuild/protobuf';

import {
  type ModelMessage,
  ModelMessageSchema,
  type StreamModelRequest,
} from '@/server/modules/AgentLoop/proto/loop_pb';
import { type Plan, ToolCallSchema } from '@/server/modules/AgentLoop/proto/plan_pb';

import { sha256 } from './state';

// A transient sample shares the adapter's turn/epoch, TTL and memory limits.
// Never put a body, an endpoint, a signed attachment, or an SDK object into
// evidence. Keep the bytes out of normal object serialization as well.
const bodies = new WeakMap<PrefixSample, Buffer>();
const maxBodyBytes = 1024 * 1024;
const knownKeys = new Set([
  'model',
  'messages',
  'instructions',
  'input',
  'tools',
  'system',
  'temperature',
  'top_p',
  'user',
  'stream',
  'max_tokens',
  'max_output_tokens',
  'reasoning',
  'tool_choice',
  'stream_options',
  'prompt_cache_key',
  'previous_response_id',
]);

type Segments = { route: string; tools: string; system: string };
export type PrefixSample = {
  bytes: number;
  segments: Segments;
  scope: string;
};
type Baseline = { sample: PrefixSample; messages: ModelMessage[]; digest: string };

// Compare only the not-yet-checked region, at most twice the shorter length.
function commonBytes(a: Buffer, b: Buffer) {
  let low = 0;
  let high = Math.min(a.length, b.length);
  while (low < high) {
    const mid = low + Math.ceil((high - low) / 2);
    if (a.compare(b, low, mid, low, mid) === 0) low = mid;
    else high = mid - 1;
  }
  return low;
}

// Only report names from the known outer protocol. A quoted string containing
// a look-alike field name is not a JSON key. Never expose arbitrary user keys.
function wireField(body: Buffer, offset: number) {
  let depth = 0;
  let key = 'other';
  let readKey = false;
  for (let i = 0; i <= offset && i < body.length; i++) {
    const ch = body[i];
    if (ch === 34) {
      const start = i + 1;
      for (;;) {
        const end = body.indexOf(34, i + 1);
        if (end < 0) return 'other';
        i = end;
        let slash = 0;
        while (body[i - slash - 1] === 92) slash++;
        if (slash % 2 === 0) break;
      }
      if (depth === 1 && readKey) {
        const name = i - start <= 40 ? body.toString('utf8', start, i) : '';
        key = knownKeys.has(name) ? name : 'other';
        readKey = false;
      }
    } else if (ch === 123 || ch === 91) {
      depth++;
      if (depth === 1) readKey = true;
    } else if (ch === 125 || ch === 93) depth--;
    else if (ch === 44 && depth === 1) readKey = true;
  }
  return key;
}

function messageField(previous: ModelMessage, current: ModelMessage) {
  for (const key of [
    'role',
    'content',
    'toolCallId',
    'signature',
    'reasoning',
    'name',
    'id',
    'parentId',
    'provider',
    'routeRef',
    'version',
  ] as const) {
    if (previous[key] !== current[key]) return key;
  }
  if (
    previous.toolCalls.length !== current.toolCalls.length ||
    previous.toolCalls.some((a, i) => !equals(ToolCallSchema, a, current.toolCalls[i]))
  )
    return 'toolCalls';
  return 'parts';
}

function compareNormalized(previous: Baseline, current: PrefixSample, messages: ModelMessage[]) {
  const changed = (commonSegments: number, firstChanged: string) => ({
    commonSegments,
    firstChanged,
  });
  let common = 0;
  for (const name of ['route', 'tools', 'system'] as const) {
    if (previous.sample.segments[name] !== current.segments[name]) return changed(common, name);
    common++;
  }
  const shared = Math.min(messages.length, previous.messages.length);
  for (let index = 0; index < shared; index++) {
    const a = previous.messages[index],
      b = messages[index];
    if (a !== b && !equals(ModelMessageSchema, a, b)) {
      return changed(common, 'messages[' + index + '].' + messageField(a, b));
    }
    common++;
  }
  return changed(
    common,
    messages.length === previous.messages.length ? 'none' : 'messages[' + shared + ']',
  );
}

export class PrefixComparison {
  readonly sample: PrefixSample;
  readonly fetch?: typeof fetch;
  #prior?: Baseline;
  #messages: ModelMessage[];
  #state: 'cold' | 'scope_changed' | 'warm';
  #wire = 'unavailable';
  #bytes?: number;
  #requests = 0;

  constructor(
    request: StreamModelRequest,
    plan: Plan,
    prior: Baseline | undefined,
    hasAttachment: boolean,
  ) {
    this.#messages = request.messages;
    const route = plan.route;
    const scope = sha256(
      JSON.stringify([
        plan.generation.toString(),
        plan.threadId,
        plan.groupId,
        route?.authorizationRef,
        route?.routeRef,
      ]),
    );
    this.#prior = prior?.sample.scope === scope ? prior : undefined;
    this.#state = this.#prior ? 'warm' : prior ? 'scope_changed' : 'cold';
    this.sample = {
      bytes: 0,
      scope,
      segments: {
        route: sha256(
          JSON.stringify([
            route?.routeRef,
            route?.protocol,
            request.plan?.route?.optionsJson || route?.optionsJson,
          ]),
        ),
        tools: sha256(
          JSON.stringify(request.plan?.tools.map((t) => [t.name, t.version.toString()]) ?? []),
        ),
        system: sha256(request.systemRole),
      },
    };
    if (hasAttachment) {
      this.#wire = 'attachment';
      return;
    }
    if (!['openai', 'anthropic'].includes(request.provider)) return;
    // Delegate to the live fetch reference at invocation time. This preserves
    // the runtime's endpoint policy and the SDK's own signal, headers and body.
    this.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const response = await globalThis.fetch(input, init);
      this.#requests++;
      const raw = init?.body;
      if (this.#requests !== 1) {
        bodies.delete(this.sample);
        this.#bytes = undefined;
        this.sample.bytes = 0;
        this.#wire = 'multiple';
      } else if (
        typeof raw === 'string' &&
        init?.method?.toUpperCase() === 'POST' &&
        /^\s*\{/.test(raw)
      ) {
        this.#bytes = Buffer.byteLength(raw);
        if (this.#bytes <= maxBodyBytes) {
          bodies.set(this.sample, Buffer.from(raw));
          this.sample.bytes = this.#bytes;
          this.#wire = 'measured';
        } else this.#wire = 'oversize';
      }
      return response;
    }) as typeof fetch;
  }
  get encodedBytes() {
    return this.#bytes;
  }
  report(projectionDigest?: string) {
    const bytes = bodies.get(this.sample);
    const prior = this.#prior;
    const older = prior && bodies.get(prior.sample);
    const common = bytes && older ? commonBytes(older, bytes) : undefined;
    return {
      baseline: this.#state,
      previousDigest: prior?.digest,
      segments: { ...this.sample.segments, history: projectionDigest },
      normalized: prior ? compareNormalized(prior, this.sample, this.#messages) : undefined,
      wire: {
        status: this.#wire,
        bytes: this.#bytes,
        commonBytes: common,
        firstChanged:
          common !== undefined && bytes && older
            ? common === bytes.length && common === older.length
              ? 'none'
              : wireField(common === bytes.length ? older : bytes, common)
            : undefined,
      },
    };
  }
}
