import { randomUUID } from 'node:crypto';

import {
  type AgentEvent,
  type AgentRuntimeContext,
  type AgentState,
  getLlmCallCount,
  hasNonPersistedMessage,
  normalizeAgentState,
} from '@lobechat/agent-runtime';
import type { FollowUpBehavior } from '@lobechat/types';
import debug from 'debug';
import { type Redis } from 'ioredis';

import { getServerFeatureFlagsStateFromRuntimeConfig } from '@/server/featureFlags';

import { getAgentRuntimeRedisClient } from './redis';
import { restoreSlimState, slimStateForPersist } from './slimAgentState';
import { attachStateParts, partHashesOf, splitStateParts, StatePartCache } from './stateParts';

const log = debug('lobe-server:agent-runtime:agent-state-manager');

const REFRESH_OWNED_LOCK_SCRIPT =
  "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('expire', KEYS[1], ARGV[2]) else return 0 end";
/**
 * Drop the inline envelope only while this worker still owns the operation lock.
 *
 * An unconditional DEL is unsafe: a redelivery can read envelope k, stall while
 * the active worker finishes k and parks k+1, then lose the lock race and be
 * told its step is stale. Clearing there would delete a live worker's newer
 * recovery pointer. Ownership of the lock is exactly the right predicate —
 * whoever holds it is the worker whose envelope this is.
 *
 * KEYS[1] = operation lock, KEYS[2] = inline resume envelope, ARGV[1] = owner.
 */
const CLEAR_OWNED_INLINE_RESUME_SCRIPT =
  "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[2]) else return 0 end";
const RELEASE_OWNED_LOCK_SCRIPT =
  "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end";
/**
 * Claim the lock, or re-enter it when this exact owner already holds it.
 *
 * Re-entry exists for the inline step loop, which runs several steps under one
 * lock. Owner ids carry a random UUID (see `createStepLockOwner`), so only the
 * invocation that took the lock can present its owner id — a redelivery from
 * the queue always mints a different one and still loses the race.
 */
const CLAIM_OR_REENTER_LOCK_SCRIPT = `
if redis.call('set', KEYS[1], ARGV[1], 'EX', ARGV[2], 'NX') then return 1 end
if redis.call('get', KEYS[1]) == ARGV[1] then
  redis.call('expire', KEYS[1], ARGV[2])
  return 1
end
return 0`;

/**
 * Process-local cache of each operation's serialized tool set, keyed by
 * operationId.
 *
 * The tool set is the heaviest thing on an AgentState (manifest schemas + tool
 * definitions, ~300–400 KB) and is immutable for the life of the operation —
 * nothing ever reassigns `state.operationToolSet` after creation. So rather
 * than re-serialize it into the state blob at every step (and re-download it at
 * every step entry), it lives in its own Redis key written once per process,
 * and this cache lets the inline step loop — which runs many steps in one
 * process under one lock — attach it on load without a second Redis round-trip.
 *
 * Bounded + TTL'd: the value is always re-fetchable from Redis, so eviction
 * only costs a re-read. The cached string is exactly what a normal blob parse
 * would have produced, so `JSON.parse(json)` on load yields the same fresh,
 * independent object the old inline path handed each reader.
 */
const TOOLSET_CACHE_MAX = 64;
const toolSetJsonCache = new Map<string, { expiresAt: number; json: string }>();

const readToolSetCache = (operationId: string): string | undefined => {
  const hit = toolSetJsonCache.get(operationId);
  if (!hit) return undefined;
  if (hit.expiresAt <= Date.now()) {
    toolSetJsonCache.delete(operationId);
    return undefined;
  }
  // Touch for LRU recency.
  toolSetJsonCache.delete(operationId);
  toolSetJsonCache.set(operationId, hit);
  return hit.json;
};

const writeToolSetCache = (operationId: string, json: string, ttlSeconds: number): void => {
  toolSetJsonCache.delete(operationId);
  toolSetJsonCache.set(operationId, { expiresAt: Date.now() + ttlSeconds * 1000, json });
  while (toolSetJsonCache.size > TOOLSET_CACHE_MAX) {
    const oldest = toolSetJsonCache.keys().next().value;
    if (oldest === undefined) break;
    toolSetJsonCache.delete(oldest);
  }
};

/**
 * State parts this process wrote or read (see `stateParts.ts`). Parts run up to ~500 KB and
 * operations of one agent share most of them, so the bound is in characters, not entries.
 */
const statePartCache = new StatePartCache(32 * 1024 * 1024);

/** Clear the state part cache (for testing). */
export const resetStatePartCache = () => {
  statePartCache.clear();
};

/** The JSON and the hashes of a state about to be saved. */
interface PreparedSave {
  /** Parts stored by hash; absent when the state is saved in the legacy layout. */
  parts?: Map<string, string>;
  serialized: string;
}

/** The blob this process saved last for an operation, and the metadata written with it. */
interface SavedBlob {
  lastActiveAt: string;
  serialized: string;
  stateRevision: string;
}

/** How a save lays out the persisted blob; both default off. */
interface PersistLayout {
  /**
   * Store the fixed parts by hash (see `stateParts.ts`): runtime flag
   * `agent_runtime_state_parts`, overridden by `AGENT_RUNTIME_STATE_PARTS`. A
   * flag of its own, so a deployment that already slims does not switch to a
   * layout an older instance cannot load while the new code rolls out.
   */
  parts: boolean;
  /**
   * Leave out the copies `slimStateForPersist` drops (see `slimAgentState.ts`):
   * runtime flag `agent_runtime_slim_state`, overridden by
   * `AGENT_RUNTIME_SLIM_STATE`.
   */
  slim: boolean;
}

/**
 * Each env override is `0` (kill switch) or `1` (force on). The load path
 * restores both layouts unconditionally, so flipping either flag is safe for
 * operations in flight, and turning one on only after every instance runs this
 * load path keeps an older instance from loading a blob it cannot read.
 *
 * The flags are resolved per operation owner and cached here for a few seconds
 * on top of the runtime-config provider's own snapshot cache, so a publish
 * still lands within seconds without a redeploy and a save pays no per-owner
 * lookup. If resolution fails, the blob keeps the legacy layout rather than
 * failing the save.
 */
const LAYOUT_CACHE_TTL_MS = 5000;
const LAYOUT_CACHE_MAX = 1024;

const LEGACY_LAYOUT: PersistLayout = { parts: false, slim: false };

const envOverride = (name: string): boolean | undefined => {
  const value = process.env[name];
  if (value === '0') return false;
  if (value === '1') return true;
  return undefined;
};

/**
 * Resolved values, keyed by owner ('' for the global value).
 *
 * `getMergedFeatureFlags` always reads the per-user override record when it is
 * given a user id, and that provider does not cache a missing record
 * (`cacheNullSnapshots: false`). Resolving with the owner on every save would
 * therefore put a Redis GET on the per-step write path for every operation
 * whose owner has no override. This cache bounds the lookup to once per owner
 * per TTL.
 */
const layoutCache = new Map<string, { expiresAt: number; value: PersistLayout }>();

/** Clear the persist-layout flag resolution cache (for testing). */
export const resetSlimAgentStateCache = () => {
  layoutCache.clear();
};

const resolveLayoutFlags = async (userId?: string): Promise<PersistLayout> => {
  // Owners without a user id all resolve the global value, so they share a key.
  const cacheKey = userId ?? '';
  const cached = layoutCache.get(cacheKey);
  if (cached) {
    if (cached.expiresAt > Date.now()) return cached.value;
    layoutCache.delete(cacheKey);
  }

  try {
    const flags = await getServerFeatureFlagsStateFromRuntimeConfig(userId);
    const value: PersistLayout = {
      parts: flags.enableAgentStateParts === true,
      slim: flags.enableSlimAgentState === true,
    };

    // Evict the oldest entry instead of growing with the number of owners.
    if (layoutCache.size >= LAYOUT_CACHE_MAX) {
      const oldestKey = layoutCache.keys().next().value;
      if (oldestKey !== undefined) layoutCache.delete(oldestKey);
    }
    layoutCache.set(cacheKey, { expiresAt: Date.now() + LAYOUT_CACHE_TTL_MS, value });

    return value;
  } catch (error) {
    // Deliberately not cached: a transient read failure must not pin the flags
    // off for a whole TTL.
    log('Failed to resolve agent state layout flags, keeping the legacy layout: %O', error);
    return LEGACY_LAYOUT;
  }
};

const resolveLayout = async (userId?: string): Promise<PersistLayout> => {
  const slim = envOverride('AGENT_RUNTIME_SLIM_STATE');
  const parts = envOverride('AGENT_RUNTIME_STATE_PARTS');
  if (slim !== undefined && parts !== undefined) return { parts, slim };
  const flags = await resolveLayoutFlags(userId);
  return { parts: parts ?? flags.parts, slim: slim ?? flags.slim };
};

/** What a save replaced. */
export interface SaveStateResult {
  /** The persisted status right before this save; absent when there was none. */
  previousStatus?: AgentState['status'];
}

/** The status `queueMetadata` read: the third reply from the end, before its HMSET and EXPIRE. */
const previousStatusOf = (replies: [Error | null, unknown][]) =>
  (replies.at(-3)?.[1] ?? undefined) as AgentState['status'] | undefined;

export interface StepResult {
  events?: AgentEvent[];
  executionTime: number;
  newState: AgentState;
  nextContext?: AgentRuntimeContext;
  stepIndex: number;
}

export interface AgentOperationMetadata {
  /**
   * The client that started this operation renders structured recovery cards
   * inside failed image-generation tool results (`image_tool_error_card`).
   * Stored in the small metadata hash so continuations and member runs can read
   * it without loading the full `agent_runtime_state` blob.
   */
  acceptsImageToolErrorCard?: boolean;
  /**
   * The client that started this operation handles `member_runtime_end`. Only
   * then does the Gateway stream notifier rename a mirrored group member's
   * terminal on this operation's channel; a client released before the rename
   * still gets the verbatim `agent_runtime_end` it retires member columns on.
   */
  acceptsMemberRuntimeEnd?: boolean;
  createdAt: string;
  lastActiveAt: string;
  /**
   * When set, the Gateway stream notifier mirrors this operation's stream events
   * onto the named operation's Gateway channel as well (single-connection
   * multiplexing). Used so a broadcast member's streaming events also flow down
   * the supervisor's existing WebSocket — the supervisor's own operationId —
   * instead of stranding on a member channel nobody subscribes to.
   */
  mirrorToOperationId?: string;
  modelRuntimeConfig?: any;
  status: AgentState['status'];
  /**
   * Gateway WS channel owner when it differs from the executing user. For
   * shared-agent visitor runs the operation EXECUTES as the creator
   * (`userId`), but only the visitor may subscribe to its stream — the
   * gateway registers the channel under this id and rejects other subs.
   */
  streamOwnerUserId?: string;
  totalCost: number;
  totalSteps: number;
  userId?: string;
  /**
   * Workspace the operation runs in (null/undefined = personal). Persisted so
   * queue workers (e.g. QStash `runStep`) can reconstruct a workspace-scoped
   * runtime; without it the runtime is personal-scoped and message/topic
   * lookups miss workspace-scoped rows.
   */
  workspaceId?: string;
}

/** Every field of the metadata hash that `getOperationMetadata` returns. */
const METADATA_FIELDS = [
  'acceptsImageToolErrorCard',
  'acceptsMemberRuntimeEnd',
  'createdAt',
  'lastActiveAt',
  'mirrorToOperationId',
  'modelRuntimeConfig',
  'status',
  'streamOwnerUserId',
  'totalCost',
  'totalSteps',
  'userId',
  'workspaceId',
] as const satisfies readonly (keyof AgentOperationMetadata)[];

export class AgentStateManager {
  private redis: Redis;
  private readonly STATE_PREFIX = 'agent_runtime_state';
  private readonly TOOLSET_PREFIX = 'agent_runtime_toolset';
  /** Fixed state parts by content hash, shared by every operation that holds the same content. */
  private readonly PART_PREFIX = 'agent_runtime_part';
  private readonly STEPS_PREFIX = 'agent_runtime_steps';
  private readonly METADATA_PREFIX = 'agent_runtime_meta';
  private readonly INTERRUPT_PREFIX = 'agent_runtime_interrupt';
  private readonly QUEUED_MESSAGES_PREFIX = 'agent_runtime_queued_messages';
  private readonly INLINE_RESUME_PREFIX = 'agent_runtime_inline_resume';
  private readonly DEFERRED_SHELL_MISS_PREFIX = 'agent_runtime_deferred_shell_miss';
  private readonly DEFAULT_TTL = 2 * 3600; // 2h
  /**
   * Step results saved here and not loaded back yet. The inline step loop loads each step's state
   * in the process that just saved it, so `loadAgentState` only asks Redis whether the blob is
   * still the one saved here. An entry lives from a step's save to the next load or lock release.
   */
  private readonly savedBlobs = new Map<string, SavedBlob>();

  constructor() {
    const redisClient = getAgentRuntimeRedisClient();
    if (!redisClient) {
      throw new Error('Redis is not available. Please configure REDIS_URL environment variable.');
    }
    this.redis = redisClient;
  }

  /**
   * Serialize an AgentState for Redis persistence, dropping the `messages`
   * array first.
   *
   * `messages` is the dominant size driver of the serialized state — long
   * topics inline tool results and base64 media, pushing the blob past
   * Upstash's 10MB single-request limit, which throws and drops the op
   * outright (StateStorePersistError). It is also fully reconstructible: the
   * canonical rows live in the DB and every step rehydrates `state.messages`
   * from there on entry (`AgentRuntimeService.rehydrateStateMessagesFromDB`),
   * while the few out-of-band readers fall back to a DB query. So we never
   * serialize it into the persisted blob.
   *
   * Keep this in sync with the stream-event strip in `StreamEventManager`
   * (`stripStateForStream`) and the `done`-event strip in
   * `OperationTraceRecorder` — all drop the same reconstructible payload.
   *
   * Exception: when the working set carries a non-persisted (ephemeral /
   * suppressed) message — one with no DB row — the array is NOT reconstructible
   * from a query, so persist it in full. These ops are rare and short-lived
   * (group-member supervisor turns); the size win is forgone to avoid losing
   * the prompt.
   */
  private serializeStateForPersist(state: AgentState, source: object): string {
    // `operationToolSet` is stored apart (by hash, or under the operation's own
    // key in the legacy layout; see `externalizeToolSet`) and re-attached on
    // load, so it never travels in the blob. It is immutable after creation,
    // so it is not re-serialized at every step.
    const { operationToolSet: _toolSet, ...withoutToolSet } = source as AgentState & {
      operationToolSet?: unknown;
    };
    const persistable = withoutToolSet as AgentState & { messages?: unknown };
    if (
      !state.origin?.agentId ||
      !state.origin.topicId ||
      hasNonPersistedMessage(persistable.messages)
    ) {
      return JSON.stringify(persistable);
    }
    const { messages: _messages, ...rest } = persistable;
    return JSON.stringify(rest);
  }

  private toolSetKey(operationId: string): string {
    return `${this.TOOLSET_PREFIX}:${operationId}`;
  }

  private partKey(hash: string): string {
    return `${this.PART_PREFIX}:${hash}`;
  }

  /**
   * Serialize `state` for a save. With `layout.parts` its fixed parts go by hash: a part this
   * process set or renewed within half a TTL is still in Redis; any other is renewed first, and
   * only a part Redis does not hold is uploaded, before the blob that refers to it is written.
   * The renewal is a few bytes per part where the upload is the part itself, and an identical
   * part of another operation of the same agent is never re-sent.
   */
  private async prepareSave(
    operationId: string,
    state: AgentState,
    layout: PersistLayout,
  ): Promise<PreparedSave> {
    // Copies of the tool set are dropped against the full state, before the tool set itself
    // becomes a part; `restoreSlimState` rebuilds them after the parts are attached on load.
    const source = layout.slim ? slimStateForPersist(state) : state;
    if (!layout.parts) {
      await this.externalizeToolSet(operationId, state);
      return { serialized: this.serializeStateForPersist(state, source) };
    }
    const { blob, parts } = splitStateParts(source);
    const freshAfter = Date.now() - (this.DEFAULT_TTL * 1000) / 2;
    const unconfirmed = [...parts.keys()].filter(
      (hash) => statePartCache.confirmedAt(hash) <= freshAfter,
    );
    if (unconfirmed.length) {
      // One round trip for every renewal. A failed or missing reply counts as not held.
      const renewals = this.redis.pipeline();
      for (const hash of unconfirmed) renewals.expire(this.partKey(hash), this.DEFAULT_TTL);
      const renewedAt = Date.now();
      const renewed = await renewals.exec();
      const unheld = new Map<string, string>();
      unconfirmed.forEach((hash, index) => {
        const [error, reply] = renewed?.[index] ?? [];
        if (error || reply !== 1) unheld.set(hash, parts.get(hash)!);
        else statePartCache.confirm(hash, parts.get(hash)!, renewedAt);
      });
      // Uploaded before the save's MULTI: a failed upload fails the save before any blob
      // refers to the part.
      await this.writeParts(unheld);
    }
    return { parts, serialized: this.serializeStateForPersist(state, blob) };
  }

  /** Set each part's key to a full TTL; throws unless every write succeeded. */
  private async writeParts(jsonByHash: Map<string, string>): Promise<void> {
    if (!jsonByHash.size) return;
    const pipeline = this.redis.pipeline();
    for (const [hash, json] of jsonByHash)
      pipeline.setex(this.partKey(hash), this.DEFAULT_TTL, json);
    const writtenAt = Date.now();
    const replies = await pipeline.exec();
    const failed = replies?.find(([error]) => error);
    if (!replies || failed) throw failed?.[0] ?? new Error('Agent state part write was aborted');
    for (const [hash, json] of jsonByHash) statePartCache.confirm(hash, json, writtenAt);
  }

  /**
   * Queue a prepared save's part renewals on `pipeline`, in the same MULTI as the blob. Every part
   * is renewed in lockstep with the blob, so it outlives every operation that refers to it. Call
   * it first on the MULTI: `settleSave` reads the part replies by position.
   */
  private queueParts(
    pipeline: ReturnType<Redis['multi']>,
    operationId: string,
    prepared: PreparedSave,
  ): void {
    if (!prepared.parts) {
      // Keep the legacy tool set alive in lockstep with the blob so a long run
      // never loads a stripped blob whose tool set has expired.
      pipeline.expire(this.toolSetKey(operationId), this.DEFAULT_TTL);
      return;
    }
    for (const hash of prepared.parts.keys()) pipeline.expire(this.partKey(hash), this.DEFAULT_TTL);
  }

  /**
   * Check a save's MULTI replies. ioredis resolves a MULTI whose commands fail one by one, and
   * Redis runs the rest, so the blob may already be stored when a part's renewal found no key:
   * Redis dropped it after this process last confirmed it. Such a part is written again before
   * anything else, so the stored blob refers to a missing part for one round trip at most. Then
   * any failed command fails the save.
   */
  private async settleSave(
    prepared: PreparedSave,
    replies: [Error | null, unknown][] | null,
    sentAt: number,
  ): Promise<[Error | null, unknown][]> {
    if (!replies) throw new Error('Agent state save transaction was aborted');

    // Parts are queued first, in map order (see `queueParts`).
    const dropped = new Map<string, string>();
    [...(prepared.parts ?? [])].forEach(([hash, json], index) => {
      if (replies[index]?.[1] === 1) statePartCache.confirm(hash, json, sentAt);
      else dropped.set(hash, json);
    });
    if (dropped.size) {
      log('Re-writing %d agent state part(s) Redis dropped', dropped.size);
      await this.writeParts(dropped);
    }

    const failed = replies.find(([error]) => error);
    if (failed) throw failed[0];
    return replies;
  }

  /**
   * Queue the status and totals of a saved state on `pipeline`. The old status is read in the same
   * MULTI, so a caller detecting a transition sees the status this save replaced. Every save writes
   * `lastActiveAt` and a fresh `stateRevision`, which is how a load tells that the blob is still
   * the one it has in memory: `lastActiveAt` also covers an instance that writes no revision.
   * Queued last on the MULTI: `previousStatusOf` reads the old status from the end.
   */
  private queueMetadata(
    pipeline: ReturnType<Redis['multi']>,
    operationId: string,
    state: AgentState,
  ): Omit<SavedBlob, 'serialized'> {
    // A MULTI can store the blob and still fail on the metadata, which would leave an older
    // entry's revision in place next to the new blob.
    this.savedBlobs.delete(operationId);
    const metaKey = `${this.METADATA_PREFIX}:${operationId}`;
    const lastActiveAt = new Date().toISOString();
    const stateRevision = randomUUID();
    const metadata: Partial<AgentOperationMetadata> = {
      lastActiveAt,
      status: state.status,
      totalCost: state.cost?.total || 0,
      totalSteps: getLlmCallCount(state),
    };
    pipeline.hget(metaKey, 'status');
    pipeline.hmset(metaKey, { ...metadata, stateRevision } as any);
    pipeline.expire(metaKey, this.DEFAULT_TTL);
    return { lastActiveAt, stateRevision };
  }

  /** The blob to load: the one saved here when Redis still holds it, else Redis' copy. */
  private async readBlob(operationId: string): Promise<string | null> {
    const saved = this.savedBlobs.get(operationId);
    if (saved) {
      this.savedBlobs.delete(operationId);
      const [lastActiveAt, stateRevision] = await this.redis.hmget(
        `${this.METADATA_PREFIX}:${operationId}`,
        'lastActiveAt',
        'stateRevision',
      );
      if (lastActiveAt === saved.lastActiveAt && stateRevision === saved.stateRevision)
        return saved.serialized;
    }
    return this.redis.get(`${this.STATE_PREFIX}:${operationId}`);
  }

  /**
   * Put the parts a loaded blob refers to back into it, reading from Redis only the ones this
   * process has not seen. The inline step loop loads its state in the process that saved it, so
   * after the first step it reads only the blob.
   */
  private async attachParts(blob: Record<string, unknown>): Promise<void> {
    const hashes = [...new Set(partHashesOf(blob))];
    if (!hashes.length) return;
    const jsonByHash = new Map<string, string>();
    const unseen: string[] = [];
    for (const hash of hashes) {
      const json = statePartCache.get(hash);
      if (json === undefined) unseen.push(hash);
      else jsonByHash.set(hash, json);
    }
    if (unseen.length) {
      const values = await this.redis.mget(...unseen.map((hash) => this.partKey(hash)));
      unseen.forEach((hash, index) => {
        const json = values[index];
        if (json == null) return;
        jsonByHash.set(hash, json);
        statePartCache.remember(hash, json);
      });
    }
    attachStateParts(blob, jsonByHash);
  }

  /**
   * Persist the operation's tool set to its own key, once per process.
   *
   * Write-once is guarded by the process cache: the first save in a process
   * writes the key and seeds the cache; every later save (each step of an
   * inline loop) finds the cache warm and skips the ~300–400 KB write
   * entirely — the save paths only refresh the key's TTL in lockstep with the
   * state blob. A queue redelivery lands in a fresh process and re-writes once,
   * which is negligible beside the per-step writes it removes.
   */
  private async externalizeToolSet(operationId: string, state: AgentState): Promise<void> {
    const toolSet = (state as { operationToolSet?: unknown }).operationToolSet;
    if (!toolSet) return;
    if (readToolSetCache(operationId)) return;
    const json = JSON.stringify(toolSet);
    await this.redis.setex(this.toolSetKey(operationId), this.DEFAULT_TTL, json);
    writeToolSetCache(operationId, json, this.DEFAULT_TTL);
  }

  /**
   * Re-attach the externalized tool set to a freshly loaded state. Served from
   * the process cache after the first read, so an inline loop reads it from
   * Redis at most once per process. A blob that still carries its tool set
   * inline — written by pre-externalization code during a rolling deploy — is
   * left untouched, and an operation whose key has genuinely gone degrades to
   * the same empty-tool-set fallback the selectors already apply.
   */
  private async rehydrateToolSet(operationId: string, state: AgentState): Promise<void> {
    if ((state as { operationToolSet?: unknown }).operationToolSet) return;
    let json = readToolSetCache(operationId);
    if (!json) {
      json = (await this.redis.get(this.toolSetKey(operationId))) ?? undefined;
      if (json) writeToolSetCache(operationId, json, this.DEFAULT_TTL);
    }
    if (json) {
      (state as { operationToolSet?: unknown }).operationToolSet = JSON.parse(json);
    }
  }

  /**
   * Save Agent state
   */
  async saveAgentState(operationId: string, state: AgentState): Promise<SaveStateResult> {
    const stateKey = `${this.STATE_PREFIX}:${operationId}`;

    try {
      const layout = await resolveLayout(state.origin?.userId);
      const prepared = await this.prepareSave(operationId, state, layout);
      // One MULTI, like `saveStepResult`: `loadAgentStatus` reads the status
      // from the metadata hash, so it must never disagree with the blob.
      const pipeline = this.redis.multi();
      this.queueParts(pipeline, operationId, prepared);
      pipeline.setex(stateKey, this.DEFAULT_TTL, prepared.serialized);
      this.queueMetadata(pipeline, operationId, state);
      const sentAt = Date.now();
      const replies = await this.settleSave(prepared, await pipeline.exec(), sentAt);

      // State change events are recorded through the events array in saveStepResult

      log('[%s] Saved state for step %d', operationId, state.stepCount);
      return { previousStatus: previousStatusOf(replies) };
    } catch (error) {
      console.error('Failed to save agent state:', error);
      throw error;
    }
  }

  /**
   * Load Agent state
   */
  async loadAgentState(operationId: string): Promise<AgentState | null> {
    try {
      const serializedState = await this.readBlob(operationId);

      if (!serializedState) {
        return null;
      }

      const blob = JSON.parse(serializedState) as Record<string, unknown>;
      // Unconditional, like slimming below: a blob saved with its parts by hash
      // loads the same whatever the flag says now.
      await this.attachParts(blob);
      // Blobs written before the typed `world` / `binding` slots existed carry
      // that context in `metadata`; lift it once here so readers see one shape.
      const state = normalizeAgentState(blob as unknown as AgentState);
      await this.rehydrateToolSet(operationId, state);
      // Unconditional, like the tool set: a blob saved with slimming on loads the
      // same whatever the flag says now.
      restoreSlimState(state);
      log('[%s] Loaded state (step %d)', operationId, state.stepCount);

      return state;
    } catch (error) {
      console.error('Failed to load agent state:', error);
      throw error;
    }
  }

  /**
   * Read only the persisted status. Both save paths write it to the metadata
   * hash in the same MULTI as the blob, so this is the blob's status without
   * downloading the blob, which can run to hundreds of KB. Falls back to the blob
   * only when the hash has no status field.
   */
  async loadAgentStatus(operationId: string): Promise<AgentState['status'] | null> {
    const status = await this.redis.hget(`${this.METADATA_PREFIX}:${operationId}`, 'status');
    if (status) return status as AgentState['status'];
    return (await this.loadAgentState(operationId))?.status ?? null;
  }

  /**
   * Set the interrupt sentinel. The full state blob can run to hundreds of
   * KB (tool manifests, user memory, …), so the step-abort poller checks
   * this tiny key instead of re-downloading the blob every interval — the
   * blob's `status: 'interrupted'` stays the authoritative record.
   */
  async markInterrupted(operationId: string): Promise<void> {
    await this.redis.setex(`${this.INTERRUPT_PREFIX}:${operationId}`, this.DEFAULT_TTL, '1');
  }

  /**
   * Check the interrupt sentinel without loading the state blob.
   */
  async isInterrupted(operationId: string): Promise<boolean> {
    const exists = await this.redis.exists(`${this.INTERRUPT_PREFIX}:${operationId}`);
    return exists === 1;
  }

  /** Whether the run was stopped: the sentinel, or a persisted `interrupted` status without it. */
  async isStopped(operationId: string): Promise<boolean> {
    const replies = await this.redis
      .pipeline()
      .exists(`${this.INTERRUPT_PREFIX}:${operationId}`)
      .hget(`${this.METADATA_PREFIX}:${operationId}`, 'status')
      .exec();
    if (!replies) throw new Error('Agent stop check returned no reply');
    const failed = replies.find(([error]) => error);
    if (failed) throw failed[0];
    const [[, sentinel], [, status]] = replies;
    if (sentinel === 1) return true;
    // A hash without a status field leaves the answer to the blob.
    return (status ?? (await this.loadAgentStatus(operationId))) === 'interrupted';
  }

  /**
   * Mirror the client's queued-messages flag into a tiny key beside the state,
   * for the same reason as the interrupt sentinel: the step boundary reads it
   * without loading the state blob. Clearing deletes the key.
   */
  async setQueuedMessages(
    operationId: string,
    pending: boolean,
    followUpMode?: FollowUpBehavior,
  ): Promise<void> {
    const key = `${this.QUEUED_MESSAGES_PREFIX}:${operationId}`;
    // `1`: an older client that named no behavior, so the setting decides.
    if (pending) await this.redis.setex(key, this.DEFAULT_TTL, followUpMode ?? '1');
    else await this.redis.del(key);
  }

  async getQueuedMessagesMode(operationId: string): Promise<FollowUpBehavior | undefined> {
    const value = await this.redis.get(`${this.QUEUED_MESSAGES_PREFIX}:${operationId}`);
    return value === 'queue' || value === 'steer' ? value : undefined;
  }

  async hasQueuedMessages(operationId: string): Promise<boolean> {
    const exists = await this.redis.exists(`${this.QUEUED_MESSAGES_PREFIX}:${operationId}`);
    return exists === 1;
  }

  /**
   * Save step execution result
   */
  async saveStepResult(operationId: string, stepResult: StepResult): Promise<SaveStateResult> {
    try {
      // Prepared before opening the pipeline; the inline loop warms the caches
      // on its first step and every later step skips the fixed-part writes.
      const layout = await resolveLayout(stepResult.newState.origin?.userId);
      const prepared = await this.prepareSave(operationId, stepResult.newState, layout);

      const pipeline = this.redis.multi();

      // Save latest state
      const stateKey = `${this.STATE_PREFIX}:${operationId}`;
      this.queueParts(pipeline, operationId, prepared);
      pipeline.setex(stateKey, this.DEFAULT_TTL, prepared.serialized);

      // Save step history
      const stepsKey = `${this.STEPS_PREFIX}:${operationId}`;
      const stepData = {
        context: stepResult.nextContext,
        cost: stepResult.newState.cost?.total || 0,
        executionTime: stepResult.executionTime,
        status: stepResult.newState.status,
        stepIndex: stepResult.stepIndex,
        timestamp: Date.now(),
      };

      pipeline.lpush(stepsKey, JSON.stringify(stepData));
      pipeline.ltrim(stepsKey, 0, 199); // Keep most recent 200 steps
      pipeline.expire(stepsKey, this.DEFAULT_TTL);

      // `stepResult.events` is intentionally NOT persisted: nothing ever read
      // the `agent_runtime_events` list back — the same events already reach
      // clients through the live stream and land durably in the operation
      // trace, so the list only duplicated every streamed byte into Redis.

      const fence = this.queueMetadata(pipeline, operationId, stepResult.newState);

      const sentAt = Date.now();
      const replies = await this.settleSave(prepared, await pipeline.exec(), sentAt);
      this.savedBlobs.set(operationId, { ...fence, serialized: prepared.serialized });

      log('[%s:%d] Saved step result', operationId, stepResult.stepIndex);
      return { previousStatus: previousStatusOf(replies) };
    } catch (error) {
      console.error('Failed to save step result:', error);
      throw error;
    }
  }

  /**
   * Get execution history
   */
  async getExecutionHistory(operationId: string, limit: number = 50): Promise<any[]> {
    const stepsKey = `${this.STEPS_PREFIX}:${operationId}`;

    try {
      const history = await this.redis.lrange(stepsKey, 0, limit - 1);
      return history.map((item) => JSON.parse(item)).reverse(); // Earliest first
    } catch (error) {
      console.error('Failed to get execution history:', error);
      return [];
    }
  }

  /**
   * Get operation metadata
   */
  async getOperationMetadata(
    operationId: string,
    options?: { throwOnError?: boolean },
  ): Promise<AgentOperationMetadata | null> {
    const metaKey = `${this.METADATA_PREFIX}:${operationId}`;

    try {
      // Named fields, not HGETALL: hashes written before `agentConfig` left the
      // metadata still carry it (up to ~400 KB), and every caller polls this.
      const values = await this.redis.hmget(metaKey, ...METADATA_FIELDS);
      if (values.every((value) => value === null)) return null;
      const metadata = Object.fromEntries(
        METADATA_FIELDS.map((field, index) => [field, values[index] ?? undefined]),
      ) as Record<(typeof METADATA_FIELDS)[number], string | undefined>;

      return {
        acceptsImageToolErrorCard: metadata.acceptsImageToolErrorCard === 'true' || undefined,
        acceptsMemberRuntimeEnd: metadata.acceptsMemberRuntimeEnd === 'true' || undefined,
        createdAt: metadata.createdAt as string,
        lastActiveAt: metadata.lastActiveAt as string,
        modelRuntimeConfig: metadata.modelRuntimeConfig
          ? JSON.parse(metadata.modelRuntimeConfig)
          : undefined,
        mirrorToOperationId: metadata.mirrorToOperationId || undefined,
        status: metadata.status as AgentState['status'],
        streamOwnerUserId: metadata.streamOwnerUserId || undefined,
        totalCost: parseFloat(metadata.totalCost ?? '') || 0,
        totalSteps: parseInt(metadata.totalSteps ?? '') || 0,
        userId: metadata.userId,
        workspaceId: metadata.workspaceId,
      };
    } catch (error) {
      // Callers deciding who may act on the operation must not read a failed
      // lookup as "no such operation".
      if (options?.throwOnError) throw error;
      console.error('Failed to get operation metadata:', error);
      return null;
    }
  }

  /**
   * Create new operation metadata
   */
  async createOperationMetadata(
    operationId: string,
    data: {
      acceptsImageToolErrorCard?: boolean;
      acceptsMemberRuntimeEnd?: boolean;
      mirrorToOperationId?: string;
      modelRuntimeConfig?: any;
      streamOwnerUserId?: string;
      userId?: string;
      workspaceId?: string;
    },
  ): Promise<void> {
    const metaKey = `${this.METADATA_PREFIX}:${operationId}`;

    try {
      const metadata: AgentOperationMetadata = {
        acceptsImageToolErrorCard: data.acceptsImageToolErrorCard,
        acceptsMemberRuntimeEnd: data.acceptsMemberRuntimeEnd,
        createdAt: new Date().toISOString(),
        lastActiveAt: new Date().toISOString(),
        mirrorToOperationId: data.mirrorToOperationId,
        modelRuntimeConfig: data.modelRuntimeConfig,
        status: 'idle',
        streamOwnerUserId: data.streamOwnerUserId,
        totalCost: 0,
        totalSteps: 0,
        userId: data.userId,
        workspaceId: data.workspaceId,
      };

      // Serialize complex objects
      const redisData: Record<string, string> = {
        createdAt: metadata.createdAt,
        lastActiveAt: metadata.lastActiveAt,
        status: metadata.status,
        totalCost: metadata.totalCost.toString(),
        totalSteps: metadata.totalSteps.toString(),
      };

      if (metadata.userId) redisData.userId = metadata.userId;
      if (metadata.streamOwnerUserId) redisData.streamOwnerUserId = metadata.streamOwnerUserId;
      if (metadata.workspaceId) redisData.workspaceId = metadata.workspaceId;
      if (metadata.mirrorToOperationId)
        redisData.mirrorToOperationId = metadata.mirrorToOperationId;
      if (metadata.acceptsImageToolErrorCard) redisData.acceptsImageToolErrorCard = 'true';
      if (metadata.acceptsMemberRuntimeEnd) redisData.acceptsMemberRuntimeEnd = 'true';
      if (metadata.modelRuntimeConfig)
        redisData.modelRuntimeConfig = JSON.stringify(metadata.modelRuntimeConfig);

      await this.redis.hmset(metaKey, redisData);
      await this.redis.expire(metaKey, this.DEFAULT_TTL);

      log('[%s] Created operation metadata', operationId);
    } catch (error) {
      console.error('Failed to create operation metadata:', error);
      throw error;
    }
  }

  /**
   * Delete all data for Agent operation
   */
  async deleteAgentOperation(operationId: string): Promise<void> {
    const keys = [
      `${this.STATE_PREFIX}:${operationId}`,
      this.toolSetKey(operationId),
      `${this.STEPS_PREFIX}:${operationId}`,
      `${this.METADATA_PREFIX}:${operationId}`,
      `${this.INTERRUPT_PREFIX}:${operationId}`,
      `${this.QUEUED_MESSAGES_PREFIX}:${operationId}`,
      `${this.INLINE_RESUME_PREFIX}:${operationId}`,
    ];

    try {
      toolSetJsonCache.delete(operationId);
      this.savedBlobs.delete(operationId);
      await this.redis.del(...keys);
      log('Deleted operation %s', operationId);
    } catch (error) {
      console.error('Failed to delete agent operation:', error);
      throw error;
    }
  }

  /**
   * Get all active operations
   */
  async getActiveOperations(): Promise<string[]> {
    try {
      const pattern = `${this.STATE_PREFIX}:*`;
      const keys = await this.redis.keys(pattern);
      return keys.map((key) => key.replace(`${this.STATE_PREFIX}:`, ''));
    } catch (error) {
      console.error('Failed to get active operations:', error);
      return [];
    }
  }

  /**
   * Clean up expired operation data
   */
  async cleanupExpiredOperations(): Promise<number> {
    try {
      const activeOperations = await this.getActiveOperations();
      let cleanedCount = 0;

      for (const operationId of activeOperations) {
        const metadata = await this.getOperationMetadata(operationId);

        if (metadata) {
          const lastActiveTime = new Date(metadata.lastActiveAt).getTime();
          const now = Date.now();
          const hoursSinceActive = (now - lastActiveTime) / (1000 * 60 * 60);

          // Clean up operations inactive for more than 2 hours
          if (hoursSinceActive > 2) {
            await this.deleteAgentOperation(operationId);
            cleanedCount++;
          }
        }
      }

      log('Cleaned up %d expired operations', cleanedCount);
      return cleanedCount;
    } catch (error) {
      console.error('Failed to cleanup expired operations:', error);
      return 0;
    }
  }

  /**
   * Get statistics
   */
  async getStats(): Promise<{
    activeOperations: number;
    completedOperations: number;
    errorOperations: number;
    totalOperations: number;
  }> {
    try {
      const operations = await this.getActiveOperations();
      const stats = {
        activeOperations: 0,
        completedOperations: 0,
        errorOperations: 0,
        totalOperations: operations.length,
      };

      for (const operationId of operations) {
        const metadata = await this.getOperationMetadata(operationId);

        if (metadata) {
          switch (metadata.status) {
            case 'running':
            case 'waiting_for_human': {
              stats.activeOperations++;
              break;
            }
            case 'done': {
              stats.completedOperations++;
              break;
            }
            case 'error':
            case 'interrupted': {
              stats.errorOperations++;
              break;
            }
          }
        }
      }

      return stats;
    } catch (error) {
      console.error('Failed to get stats:', error);
      return {
        activeOperations: 0,
        completedOperations: 0,
        errorOperations: 0,
        totalOperations: 0,
      };
    }
  }

  /**
   * The inline step loop's envelope for the step it is about to run. This is the
   * queue message that would otherwise be in flight — parked here instead, so a
   * redelivery arriving after the loop died can pick the operation back up from
   * where it actually stopped rather than from the delivered (older) step index.
   */
  async saveInlineResume(operationId: string, serialized: string): Promise<boolean> {
    try {
      await this.redis.setex(
        `${this.INLINE_RESUME_PREFIX}:${operationId}`,
        this.DEFAULT_TTL,
        serialized,
      );
      return true;
    } catch (error) {
      // Reported, never swallowed: the caller must fall back to the queue, or
      // it would run the next step with no recovery path behind it at all.
      console.error('Failed to save inline resume pointer:', error);
      return false;
    }
  }

  /**
   * Deliberately not wrapped in a try/catch. "No envelope" and "could not read
   * the envelope" have opposite consequences: the first means run the delivered
   * step, the second means an operation may be mid-loop with nothing queued
   * behind it. Swallowing the error would ACK that delivery as stale and strand
   * the run, so the failure propagates and the queue retries instead.
   */
  async loadInlineResume(operationId: string): Promise<null | string> {
    return this.redis.get(`${this.INLINE_RESUME_PREFIX}:${operationId}`);
  }

  /**
   * Owner-scoped, and best-effort on failure: a stale envelope is harmless. It
   * only ever resumes a step whose index is ahead of the delivered one, and the
   * next step to park overwrites it — worst case it expires with the
   * operation's TTL. Deleting someone else's envelope is not harmless, hence
   * the ownership check.
   */
  async clearInlineResume(operationId: string, ownerId: string): Promise<void> {
    try {
      await this.redis.eval(
        CLEAR_OWNED_INLINE_RESUME_SCRIPT,
        2,
        this.executionLockKey(operationId),
        `${this.INLINE_RESUME_PREFIX}:${operationId}`,
        ownerId,
      );
    } catch (error) {
      console.error('Failed to clear inline resume pointer:', error);
    }
  }

  private executionLockKey(operationId: string): string {
    return `agent_runtime_operation_lock:${operationId}`;
  }

  async tryClaimStep(
    operationId: string,
    _stepIndex: number,
    ttlSeconds: number = 35,
    ownerId: string = Date.now().toString(),
  ): Promise<boolean> {
    try {
      const result = await this.redis.eval(
        CLAIM_OR_REENTER_LOCK_SCRIPT,
        1,
        this.executionLockKey(operationId),
        ownerId,
        ttlSeconds.toString(),
      );

      return result === 1;
    } catch (error) {
      // Fail-open: on Redis error, allow execution to proceed
      console.error('Failed to acquire step lock:', error);
      return true;
    }
  }

  /**
   * Fail-open like `tryClaimStep`: on a Redis error report the lock as held, so
   * a caller deciding whether a step may still write something keeps waiting
   * rather than giving up on a step that is in fact running.
   */
  async isStepLockHeld(operationId: string): Promise<boolean> {
    try {
      return (await this.redis.exists(this.executionLockKey(operationId))) === 1;
    } catch (error) {
      console.error('Failed to read step lock:', error);
      return true;
    }
  }

  /**
   * Fail-open: on a Redis error the miss counts as the first one, which keeps
   * the completion asking for a resend — the behaviour before this bound.
   */
  async noteDeferredShellMiss(
    operationId: string,
    toolCallId: string,
    ttlSeconds: number,
  ): Promise<number> {
    const now = Date.now();
    const key = `${this.DEFERRED_SHELL_MISS_PREFIX}:${operationId}:${toolCallId}`;
    try {
      const set = await this.redis.set(key, String(now), 'EX', ttlSeconds, 'NX');
      if (set === 'OK') return now;
      const first = Number(await this.redis.get(key));
      return Number.isFinite(first) && first > 0 ? first : now;
    } catch (error) {
      console.error('Failed to record deferred shell miss:', error);
      return now;
    }
  }

  async refreshStepLock(
    operationId: string,
    _stepIndex: number,
    ttlSeconds: number,
    ownerId?: string,
  ): Promise<boolean> {
    try {
      const key = this.executionLockKey(operationId);
      if (!ownerId) {
        return (await this.redis.expire(key, ttlSeconds)) === 1;
      }

      const result = await this.redis.eval(
        REFRESH_OWNED_LOCK_SCRIPT,
        1,
        key,
        ownerId,
        ttlSeconds.toString(),
      );

      return result === 1;
    } catch (error) {
      console.error('Failed to refresh step lock:', error);
      return false;
    }
  }

  async releaseStepLock(operationId: string, _stepIndex: number, ownerId?: string): Promise<void> {
    // Whoever takes the lock next saves its own state; keeping this copy would only hold memory.
    this.savedBlobs.delete(operationId);
    try {
      const key = this.executionLockKey(operationId);
      if (!ownerId) {
        await this.redis.del(key);
        return;
      }

      await this.redis.eval(RELEASE_OWNED_LOCK_SCRIPT, 1, key, ownerId);
    } catch (error) {
      console.error('Failed to release step lock:', error);
    }
  }

  /**
   * Close Redis connection
   */
  async disconnect(): Promise<void> {
    await this.redis.quit();
  }
}
