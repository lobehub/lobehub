import {
  handExecCredentialSpawnEnv,
  type HandExecEnvPayload,
  MASKED_ENV,
} from '@lobechat/device-control/run-credentials';
import { sanitizeDeviceAgentEnv } from '@lobechat/heterogeneous-agents/protocol';
import {
  type ExecHost,
  type ExecStart,
  type Frame,
  Refusal,
  StatusCode,
  type StreamContext,
  type StreamHandler,
} from 'boxide';

export const RUN_ENV_EXTENSION = 'lobehub.run-env-v1';

const MARKER = Buffer.from('[redacted]', 'utf8');
/** Shorter values match ordinary text, so masking them would garble output. */
const MIN_SECRET_LENGTH = 6;
/** Names the account a secret belongs to, not the secret: often an ordinary word. */
const PUBLIC_ENV_NAME = /(?:^|_)(?:USERNAME|CLIENT_ID|TENANT_ID)$/;
const DEFAULT_CACHE_TTL_MS = 5 * 60_000;
const DEFAULT_MAX_CACHE_ENTRIES = 64;
const MAX_TICKET_LENGTH = 128;

export interface RunEnvExtensionRequest {
  ticket: string;
}

export const encodeRunEnvRequest = (request: RunEnvExtensionRequest): Uint8Array =>
  Buffer.from(JSON.stringify({ ticket: request.ticket }), 'utf8');

export const decodeRunEnvRequest = (raw: Uint8Array): RunEnvExtensionRequest | undefined => {
  try {
    const parsed = JSON.parse(Buffer.from(raw).toString('utf8')) as { ticket?: unknown };
    if (
      typeof parsed?.ticket !== 'string' ||
      parsed.ticket.length === 0 ||
      parsed.ticket.length > MAX_TICKET_LENGTH
    )
      return undefined;
    return { ticket: parsed.ticket };
  } catch {
    return undefined;
  }
};

/**
 * Byte-oriented streaming masker for Hand exec stdout/stderr:
 * replaces secret values (including JSON-escaped forms) even when split across
 * pipe chunks, without corrupting non-matching binary bytes.
 */
export class BufferSecretMasker {
  private held: Buffer = Buffer.alloc(0);
  private readonly longest: number;
  private readonly patterns: Buffer[];

  constructor(values: string[]) {
    const unique = [
      ...new Set(values.flatMap((value) => [value, JSON.stringify(value).slice(1, -1)])),
    ].filter((value) => value.length >= MIN_SECRET_LENGTH);
    this.patterns = unique
      .map((value) => Buffer.from(value, 'utf8'))
      .sort((a, b) => b.length - a.length);
    this.longest = this.patterns[0]?.length ?? 0;
  }

  get active(): boolean {
    return this.patterns.length > 0;
  }

  push(chunk: Uint8Array): Uint8Array {
    if (!this.active || chunk.length === 0) return chunk;
    const input =
      this.held.length > 0
        ? Buffer.concat([this.held, Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength)])
        : Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
    this.held = Buffer.alloc(0);

    const { held, ready } = this.scan(input);
    this.held = held;
    return ready;
  }

  flush(): Uint8Array {
    if (this.held.length === 0) return Buffer.alloc(0);
    const tail = this.held;
    this.held = Buffer.alloc(0);
    if (
      this.patterns.some(
        (pattern) =>
          tail.length * 2 > pattern.length && pattern.subarray(0, tail.length).equals(tail),
      )
    ) {
      return MARKER;
    }
    return this.replaceAll(tail);
  }

  private replaceAll(input: Buffer): Buffer {
    let current = input;
    for (const pattern of this.patterns) {
      let idx = current.indexOf(pattern);
      if (idx === -1) continue;
      const parts: Buffer[] = [];
      let cursor = 0;
      while (idx !== -1) {
        if (idx > cursor) parts.push(current.subarray(cursor, idx));
        parts.push(MARKER);
        cursor = idx + pattern.length;
        idx = current.indexOf(pattern, cursor);
      }
      if (cursor < current.length) parts.push(current.subarray(cursor));
      current = Buffer.concat(parts);
    }
    return current;
  }

  private scan(input: Buffer): { held: Buffer; ready: Buffer } {
    const readyParts: Buffer[] = [];
    let index = 0;

    while (index < input.length) {
      let next = input.length;
      let match: Buffer | undefined;
      for (const pattern of this.patterns) {
        const found = input.indexOf(pattern, index);
        if (found !== -1 && found < next) {
          next = found;
          match = pattern;
        }
      }

      // Check whether a trailing suffix before `next` could be the start of a longer pattern.
      const tailStart = Math.max(index, input.length - this.longest + 1);
      for (let at = tailStart; at <= next; at++) {
        const rest = input.subarray(at);
        if (
          rest.length > 0 &&
          this.patterns.some(
            (pattern) =>
              pattern.length > rest.length && pattern.subarray(0, rest.length).equals(rest),
          )
        ) {
          if (at > index) readyParts.push(input.subarray(index, at));
          return {
            held: Buffer.from(rest),
            ready: readyParts.length > 0 ? Buffer.concat(readyParts) : Buffer.alloc(0),
          };
        }
      }

      if (!match || next === input.length) {
        if (index < input.length) readyParts.push(input.subarray(index));
        return {
          held: Buffer.alloc(0),
          ready: readyParts.length > 0 ? Buffer.concat(readyParts) : Buffer.alloc(0),
        };
      }

      if (next > index) readyParts.push(input.subarray(index, next));
      readyParts.push(MARKER);
      index = next + match.length;
    }

    return {
      held: Buffer.alloc(0),
      ready: readyParts.length > 0 ? Buffer.concat(readyParts) : Buffer.alloc(0),
    };
  }
}

export interface BuiltHandExecEnv {
  agentEnv: Record<string, string>;
  credentialEnv: Record<string, string>;
  maskedValues: string[];
}

/**
 * Computes the sanitized agent env, credential spawn env (including GitHub
 * `GH_TOKEN` and in-memory `GIT_CONFIG_*` credential helper), and output-masking
 * values for one Hand exec command.
 */
export const buildHandExecEnv = (
  payload: HandExecEnvPayload,
  inheritedEnv: Record<string, string | undefined> = process.env,
): BuiltHandExecEnv => {
  const agentEnv = sanitizeDeviceAgentEnv(payload.agentEnv) ?? {};
  const rawCredEnv = handExecCredentialSpawnEnv(payload.credentials, inheritedEnv);
  const { [MASKED_ENV]: _maskedNames, ...credentialEnv } = rawCredEnv;

  const maskedValues = Object.entries(payload.credentials ?? {}).flatMap(([name, value]) =>
    PUBLIC_ENV_NAME.test(name) || value.length < MIN_SECRET_LENGTH ? [] : [value],
  );

  return { agentEnv, credentialEnv, maskedValues };
};

/**
 * Wraps an RBEP `StreamContext` so `stdout` and `stderr` chunks from `ExecHost`
 * have redeemed secret values masked on the Hand before bytes leave the machine.
 */
export const wrapExecContextWithMasker = (
  context: StreamContext,
  maskedValues: string[],
): StreamContext => {
  if (maskedValues.length === 0) return context;
  const stdoutMasker = new BufferSecretMasker(maskedValues);
  const stderrMasker = new BufferSecretMasker(maskedValues);
  if (!stdoutMasker.active) return context;

  const sendFlushed = async (channel: 'stdout' | 'stderr', masker: BufferSecretMasker) => {
    const rest = masker.flush();
    if (rest.length === 0) return;
    await context.send({
      case: 'execOutput',
      value: {
        body: { case: channel, value: rest },
      },
    });
  };

  return {
    close: (code, message) => context.close(code, message),
    get extensions() {
      return context.extensions;
    },
    get granted() {
      return context.granted;
    },
    get id() {
      return context.id;
    },
    get ownFrameLimit() {
      return context.ownFrameLimit;
    },
    get peerFrameLimit() {
      return context.peerFrameLimit;
    },
    send: async (body, extensions) => {
      if (!body || body.case !== 'execOutput') {
        return context.send(body, extensions);
      }
      const out = body.value as
        | {
            body?:
              | { case: 'exited'; value: unknown }
              | { case: 'stderr'; value: Uint8Array }
              | { case: 'stdout'; value: Uint8Array }
              | { case: string; value?: unknown };
          }
        | undefined;
      const outBody = out?.body;
      if (!outBody) return context.send(body, extensions);

      if (outBody.case === 'stdout' && outBody.value instanceof Uint8Array) {
        const masked = stdoutMasker.push(outBody.value);
        if (masked.length === 0) return;
        return context.send(
          { case: 'execOutput', value: { body: { case: 'stdout', value: masked } } },
          extensions,
        );
      }
      if (outBody.case === 'stderr' && outBody.value instanceof Uint8Array) {
        const masked = stderrMasker.push(outBody.value);
        if (masked.length === 0) return;
        return context.send(
          { case: 'execOutput', value: { body: { case: 'stderr', value: masked } } },
          extensions,
        );
      }
      if (outBody.case === 'exited') {
        await sendFlushed('stdout', stdoutMasker);
        await sendFlushed('stderr', stderrMasker);
      }
      return context.send(body, extensions);
    },
  };
};

export type HandExecEnvResolver = (ticket: string) => Promise<HandExecEnvPayload | undefined>;

export interface CachedRunEnvResolver {
  clear: () => void;
  resolve: HandExecEnvResolver;
}

/**
 * Per-session in-memory cache for redeemed Hand exec env payloads, keyed by
 * opaque ticket. Avoids repeating server round-trips across multiple
 * `lh device exec` commands within one run and clears cleanly on session close.
 */
export const createCachedRunEnvResolver = (
  redeem: HandExecEnvResolver,
  options?: { maxEntries?: number; ttlMs?: number },
): CachedRunEnvResolver => {
  const ttlMs = options?.ttlMs ?? DEFAULT_CACHE_TTL_MS;
  const maxEntries = options?.maxEntries ?? DEFAULT_MAX_CACHE_ENTRIES;
  const cache = new Map<string, { expiresAt: number; payload: HandExecEnvPayload }>();
  const inflight = new Map<string, Promise<HandExecEnvPayload | undefined>>();

  const resolve: HandExecEnvResolver = async (ticket) => {
    const now = Date.now();
    const cached = cache.get(ticket);
    if (cached && cached.expiresAt > now) return cached.payload;
    if (cached) cache.delete(ticket);

    const existing = inflight.get(ticket);
    if (existing) return existing;

    const pending = redeem(ticket)
      .then((payload) => {
        if (payload) {
          if (cache.size >= maxEntries) {
            const oldestKey = cache.keys().next().value;
            if (oldestKey !== undefined) cache.delete(oldestKey);
          }
          cache.set(ticket, { expiresAt: Date.now() + ttlMs, payload });
        }
        return payload;
      })
      .catch(() => undefined)
      .finally(() => {
        inflight.delete(ticket);
      });

    inflight.set(ticket, pending);
    return pending;
  };

  return {
    clear: () => {
      cache.clear();
      inflight.clear();
    },
    resolve,
  };
};

/**
 * Opens an RBEP exec stream on the Hand device, redeeming and injecting
 * run-scoped `agentEnv` + Vault credentials when the caller attached
 * `lobehub.run-env-v1`. Returns synchronously and buffers any early client
 * frames while redemption completes.
 */
export const openExecWithRunEnv = (
  execHost: ExecHost,
  start: ExecStart,
  context: StreamContext,
  resolveRunEnv?: HandExecEnvResolver,
  inheritedEnv: Record<string, string | undefined> = process.env,
): StreamHandler => {
  const raw = start.extensions?.[RUN_ENV_EXTENSION];
  if (!raw || !resolveRunEnv) return execHost.open(start, context);

  const decoded = decodeRunEnvRequest(raw);
  if (!decoded) return execHost.open(start, context);

  let delegate: StreamHandler | undefined;
  let closedReason: { code: StatusCode; message: string } | undefined;
  const bufferedFrames: Frame[] = [];

  void resolveRunEnv(decoded.ticket)
    .catch(() => undefined)
    .then((payload) => {
      if (closedReason) return;

      let effectiveStart = start;
      let effectiveContext = context;
      if (payload) {
        const { agentEnv, credentialEnv, maskedValues } = buildHandExecEnv(payload, inheritedEnv);
        effectiveStart = {
          ...start,
          env: {
            ...agentEnv,
            ...start.env,
            ...credentialEnv,
          },
        };
        effectiveContext = wrapExecContextWithMasker(context, maskedValues);
      }

      try {
        delegate = execHost.open(effectiveStart, effectiveContext);
      } catch (err) {
        const code = err instanceof Refusal ? err.code : StatusCode.INTERNAL;
        const message = err instanceof Error ? err.message : String(err);
        context.close(code, message);
        return;
      }

      for (const frame of bufferedFrames.splice(0)) {
        delegate.frame(frame);
      }
      if (closedReason) {
        delegate.closed(closedReason);
      }
    });

  return {
    closed: (reason) => {
      closedReason = reason;
      delegate?.closed(reason);
    },
    frame: (frame) => {
      if (delegate) {
        delegate.frame(frame);
      } else if (!closedReason) {
        bufferedFrames.push(frame);
      }
    },
  };
};
