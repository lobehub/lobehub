import { getRedisConfig } from '@/envs/redis';
import {
  createRedisWithPrefix,
  type RedisKeyScope,
  RedisKeyScopeNamespace,
  tryInitializeRedisWithPrefix,
} from '@/server/modules/Redis';
import { isRedisReplyError } from '@/server/modules/Redis/conditionalGet';
import type { BaseRedisProvider } from '@/server/modules/Redis/types';

// The send-path caches are an optimization layered on a hot path, so a send
// must never wait long on Redis. This namespace opts into short provider
// timeouts and bounds the wait for the shared client; a run of failures opens
// a per-scope circuit so an outage degrades every send straight to its
// fallback instead of re-paying the connect or a command timeout each time.
const ACQUIRE_TIMEOUT_MS = 1500;
const CONNECT_TIMEOUT_MS = 1000;
const COMMAND_TIMEOUT_MS = 1000;

/**
 * When a scope's circuit opens, and for how long.
 *
 * A single failed command is no outage: a 1s command timeout also fires when this process's
 * event loop stalls for over a second (the reply sits unread in the socket while the timer
 * fires first), or when one round trip to a hosted Redis over the public internet is slow.
 * Opening on one such failure switched the whole scope off for 30s and failed every caller
 * that needs Redis. The circuit therefore opens only on a run of failures, and recovers by
 * probing instead of waiting out a fixed 30s.
 */
export interface RedisCircuitPolicy {
  /** How long the circuit stays open the first time. */
  cooldownMs: number;
  /**
   * Failed commands, with no successful one in between, within {@link failureWindowMs}
   * that open the circuit. A command Redis answers, even with an error, ends the run.
   */
  failureThreshold: number;
  /** How far back failures count towards {@link failureThreshold}. */
  failureWindowMs: number;
  /**
   * Once open time runs out the circuit is half-open: callers get the client again; the
   * first success closes it, the first failure reopens it for twice the previous cooldown,
   * up to this bound.
   */
  maxCooldownMs: number;
}

/**
 * Defaults for every scope.
 *
 * - `failureThreshold: 5` in `failureWindowMs: 10_000`: a stall or one slow round trip fails
 *   only the commands in flight at that moment — no new command is sent while the event loop
 *   is blocked, and one is in flight for milliseconds — so one or two at a time. A real outage
 *   fails every command: at production traffic five come within a second (a hetero run's
 *   steer poll alone sends one or two every 1.5s), so detection waits at most a few
 *   one-second timeouts, which every caller already tolerates.
 * - `cooldownMs: 5_000` up to `maxCooldownMs: 30_000`: a false trip costs 5s instead of 30s,
 *   while an outage that persists through three half-open probes (5s, 10s, 20s) is back at
 *   the former 30s and costs one timeout per probe.
 */
export const DEFAULT_REDIS_CIRCUIT_POLICY: Readonly<RedisCircuitPolicy> = Object.freeze({
  cooldownMs: 5000,
  failureThreshold: 5,
  failureWindowMs: 10_000,
  maxCooldownMs: 30_000,
});

/** Per-scope overrides of {@link DEFAULT_REDIS_CIRCUIT_POLICY}; none needs one today. */
const REDIS_CIRCUIT_POLICIES: Partial<Record<RedisKeyScope, Partial<RedisCircuitPolicy>>> = {};

const policyOf = (scope: RedisKeyScope): RedisCircuitPolicy => ({
  ...DEFAULT_REDIS_CIRCUIT_POLICY,
  ...REDIS_CIRCUIT_POLICIES[scope],
});

interface CircuitState {
  /** The cooldown the next open uses: doubles on each reopen from half-open. */
  nextCooldownMs: number;
  /** When the circuit opened from closed, for the recovery log. */
  openedAt?: number;
  /** Times this process opened the circuit, reopens included. */
  opens: number;
  /** `Date.now()` until which the circuit is open; once past, it is half-open. */
  openUntil?: number;
  /** When the current run of failures happened, oldest first. */
  recentFailures: number[];
}

/**
 * Circuit state per scope, so an outage seen by one domain does not switch off another
 * domain's Redis.
 */
const circuits = new Map<RedisKeyScope, CircuitState>();

const circuitOf = (scope: RedisKeyScope): CircuitState => {
  let circuit = circuits.get(scope);
  if (!circuit) {
    circuit = { nextCooldownMs: policyOf(scope).cooldownMs, opens: 0, recentFailures: [] };
    circuits.set(scope, circuit);
  }
  return circuit;
};

/** Whether `scope`'s circuit is open now; half-open counts as closed. */
const isCircuitOpen = (scope: RedisKeyScope) => Date.now() < (circuits.get(scope)?.openUntil ?? 0);

interface FailedCommand {
  /** The provider method, e.g. `eval`; never its arguments. */
  command: string;
  durationMs: number;
  error: unknown;
}

/** The error's class and message, never the keys or values of the command. */
const describeError = (error: unknown) => {
  if (!(error instanceof Error)) return { errorName: typeof error };
  const code = (error as { code?: unknown }).code;
  return {
    ...(typeof code === 'string' && { errorCode: code }),
    // ioredis connection and timeout errors carry no command data ("Command timed out",
    // "Connection is closed."); bounded anyway, as the line is meant for a log search.
    errorMessage: error.message.slice(0, 200),
    errorName: error.name,
  };
};

const openCircuit = (scope: RedisKeyScope, cause: FailedCommand, reopen: boolean) => {
  const circuit = circuitOf(scope);
  const policy = policyOf(scope);
  const cooldownMs = circuit.nextCooldownMs;
  const now = Date.now();
  if (!reopen) circuit.openedAt = now;
  circuit.openUntil = now + cooldownMs;
  circuit.nextCooldownMs = Math.min(cooldownMs * 2, policy.maxCooldownMs);
  circuit.opens += 1;
  const failures = circuit.recentFailures.length;
  circuit.recentFailures = [];

  console.warn(
    JSON.stringify({
      command: cause.command,
      cooldownMs,
      durationMs: Math.round(cause.durationMs),
      ...describeError(cause.error),
      event: 'redis.circuit_open',
      // The run of failures that opened it; 1 on a reopen from half-open.
      failures,
      opens: circuit.opens,
      reopen,
      scope,
    }),
  );
};

/** A command failed without Redis answering it (a timeout, a dropped connection). */
const recordFailure = (scope: RedisKeyScope, cause: FailedCommand) => {
  const circuit = circuitOf(scope);
  const now = Date.now();
  // Already open: a command sent before it opened is no new evidence.
  if (now < (circuit.openUntil ?? 0)) return;

  // Half-open: the probe failed, Redis is still out.
  if (circuit.openUntil !== undefined) {
    circuit.recentFailures = [now];
    openCircuit(scope, cause, true);
    return;
  }

  const policy = policyOf(scope);
  circuit.recentFailures = [
    ...circuit.recentFailures.filter((at) => now - at < policy.failureWindowMs),
    now,
  ];
  if (circuit.recentFailures.length >= policy.failureThreshold) openCircuit(scope, cause, false);
};

/** Redis answered a command, so it is reachable: a run of failures ends, half-open closes. */
const recordSuccess = (scope: RedisKeyScope) => {
  const circuit = circuits.get(scope);
  if (!circuit) return;
  const now = Date.now();
  // An answer to a command sent before the circuit opened proves nothing about now.
  if (now < (circuit.openUntil ?? 0)) return;

  circuit.recentFailures = [];
  if (circuit.openUntil === undefined) return;

  console.info(
    JSON.stringify({
      event: 'redis.circuit_closed',
      // Since it opened from closed, reopens and half-open included.
      openMs: Math.round(now - (circuit.openedAt ?? now)),
      opens: circuit.opens,
      scope,
    }),
  );
  circuit.openUntil = undefined;
  circuit.openedAt = undefined;
  circuit.nextCooldownMs = policyOf(scope).cooldownMs;
};

/**
 * A failed acquisition opens the circuit at once, unlike a failed command: the provider
 * could not connect (or not within {@link ACQUIRE_TIMEOUT_MS}), and every caller would pay
 * that again. It is rare — the client is memoized once connected — and half-open lets the
 * next caller retry after the cooldown.
 */
const openOnFailedAcquisition = (scope: RedisKeyScope, durationMs: number) => {
  // Concurrent callers share one acquisition: the first to see it fail opened the circuit.
  if (isCircuitOpen(scope)) return;
  const circuit = circuitOf(scope);
  circuit.recentFailures.push(Date.now());
  openCircuit(
    scope,
    {
      command: 'connect',
      durationMs,
      error: new Error('Redis client unavailable'),
    },
    circuit.openUntil !== undefined,
  );
};

const withDeadline = async <T>(work: Promise<T>, ms: number): Promise<T | null> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
};

/**
 * Report every command's outcome to the circuit. A memoized client can outlive Redis:
 * without this, acquisition keeps returning it and — unlike a failed connect — nothing
 * would trip the circuit, so each send would pay the command timeout before falling back.
 */
const observeOutcomes = (client: BaseRedisProvider, scope: RedisKeyScope): BaseRedisProvider =>
  new Proxy(client, {
    get(target, property, receiver) {
      const value = Reflect.get(target, property, receiver);
      if (typeof value !== 'function') return value;

      return (...args: unknown[]) => {
        const startedAt = performance.now();
        const result = value.apply(target, args);
        return result instanceof Promise
          ? result.then(
              (answer) => {
                recordSuccess(scope);
                return answer;
              },
              (error) => {
                // A reply error means Redis answered, so it is no outage; a caller may still
                // handle it, as the conditional read falls back to MGET on a refused script.
                if (isRedisReplyError(error)) recordSuccess(scope);
                else
                  recordFailure(scope, {
                    command: String(property),
                    durationMs: performance.now() - startedAt,
                    error,
                  });
                throw error;
              },
            )
          : result;
      };
    },
  });
/**
 * The Redis service client for one {@link RedisKeys} scope, or `null` when Redis is
 * unavailable and the caller should fall back.
 *
 * The client's key prefix is the scope's namespace from {@link RedisKeyScopeNamespace},
 * composed under REDIS_PREFIX, so a domain reading `RedisKeys.<scope>` always writes under
 * that scope's own prefix. Never blocks for long: acquiring the client is bounded by
 * {@link ACQUIRE_TIMEOUT_MS}, and any failure (or a disabled Redis) returns `null`, as does
 * an open circuit (see {@link RedisCircuitPolicy}): a failed acquisition opens it at once, a
 * run of failed commands on the memoized client opens it too, so concurrent and later callers
 * degrade to their fallback.
 */
export const getRedisServiceClient = async (
  scope: RedisKeyScope,
): Promise<BaseRedisProvider | null> => {
  const config = getRedisConfig();
  if (!config.enabled || isCircuitOpen(scope)) return null;

  const namespace = RedisKeyScopeNamespace[scope];
  const startedAt = performance.now();
  const client = await withDeadline(
    tryInitializeRedisWithPrefix(
      { ...config, commandTimeoutMs: COMMAND_TIMEOUT_MS, connectTimeoutMs: CONNECT_TIMEOUT_MS },
      // Compose with REDIS_PREFIX rather than replace it: deployments sharing
      // one Redis isolate by prefix, and their user/device ids can collide.
      config.prefix ? `${config.prefix}:${namespace}` : namespace,
    ),
    ACQUIRE_TIMEOUT_MS,
  );

  if (!client) {
    openOnFailedAcquisition(scope, performance.now() - startedAt);
    return null;
  }

  return observeOutcomes(client, scope);
};

/** Command timeout of the {@link getPatientRedisServiceClient} connection. */
const PATIENT_COMMAND_TIMEOUT_MS = 4000;

/** One connection per scope, shared by every patient read of this instance. */
const patientClients = new Map<RedisKeyScope, Promise<BaseRedisProvider | null>>();

/**
 * A client on the same keys as {@link getRedisServiceClient} for a read that
 * must not be lost to its latency budget: it waits up to
 * {@link PATIENT_COMMAND_TIMEOUT_MS} per command, and neither obeys nor trips
 * the scope's circuit. The finalize read of a run's trace log is one case: it
 * runs once, off the request's critical path, and a missed read there costs
 * the run its cost and usage, whereas the per-batch appends are the traffic the
 * short timeout and circuit protect. The steer queue's reads that must not
 * answer "empty" without Redis (its snapshot, the deliveries a run holds) are
 * another; reads with a safe fallback go through {@link getRedisServiceReadClient}.
 *
 * It is a separate connection because the timeout is a property of the client
 * and the shared one is built with the short one.
 */
export const getPatientRedisServiceClient = async (
  scope: RedisKeyScope,
): Promise<BaseRedisProvider | null> => {
  const config = getRedisConfig();
  if (!config.enabled) return null;

  let pending = patientClients.get(scope);
  if (!pending) {
    const namespace = RedisKeyScopeNamespace[scope];
    pending = createRedisWithPrefix(
      { ...config, commandTimeoutMs: PATIENT_COMMAND_TIMEOUT_MS, connectTimeoutMs: 2000 },
      config.prefix ? `${config.prefix}:${namespace}` : namespace,
    )
      .then((client) => {
        // Nothing to reuse (no provider): do not pin the answer for the process.
        if (!client) patientClients.delete(scope);
        return client;
      })
      .catch(() => {
        // Forget the failure so the next read connects again.
        patientClients.delete(scope);
        return null;
      });
    patientClients.set(scope, pending);
  }
  return pending;
};

/**
 * The client for a command that only reads and whose caller has an answer without Redis
 * (nothing queued, a count of 0, unknown): the {@link getPatientRedisServiceClient}
 * connection, so a stall or a slow round trip that times out a 1s command still answers;
 * `null` while the scope's circuit is open, so in an outage the read degrades to that answer
 * at once, as it does through {@link getRedisServiceClient}. Like the patient client it never
 * trips the circuit: the writes on the shared client decide it.
 *
 * Only for a read whose fallback is safe. One where "no Redis" must not read as "empty" —
 * because the caller would then drop, re-deliver or skip what is still stored — calls
 * {@link getPatientRedisServiceClient} directly and so reads even while the circuit is open.
 */
export const getRedisServiceReadClient = async (
  scope: RedisKeyScope,
): Promise<BaseRedisProvider | null> => {
  if (isCircuitOpen(scope)) return null;
  return getPatientRedisServiceClient(scope);
};

/**
 * The private-network Redis at `INTERNAL_REDIS_URL`, a separate instance from the
 * `REDIS_URL` one above: its keys carry no `REDIS_PREFIX`, and a read failure throws
 * instead of returning `null`. `null` when the variable is not set.
 */
export { getInternalRedisClient } from '@/server/modules/Redis/internal';

/**
 * The Redis of the Go agent engine at `AGENT_RUNTIME_REDIS_URL`, with the same behavior: no
 * `REDIS_PREFIX`, failures throw, and `null` when the variable is not set. `agent:*` is the
 * engine's.
 */
export { getAgentRuntimeRedisClient } from '@/server/modules/Redis/agentRuntime';
