import type { ExecutionSnapshot, PartialChunkRef, SnapshotSummary } from '../types';

export interface PartialSaveOptions {
  /**
   * `partial` already serialized as UTF-8 JSON. A store that writes JSON writes
   * these bytes instead of serializing `partial` again. A caller that appends
   * steps can serialize each step once and pass the joined bytes, so a save
   * does not re-serialize the whole trace on the event loop every step.
   */
  encoded?: Uint8Array;
  /**
   * Write only while the stored object still carries this token, which came
   * from an earlier read or write of the same partial. A store that can fence
   * answers `{ conflict: true }` instead of overwriting a newer copy; one that
   * cannot ignores it.
   */
  expected?: string;
  /**
   * The caller already accounted for sealed chunks: `steps` holds only the
   * unsealed tail and `chunks` is authoritative. Without it, a store strips
   * `chunks` so whole-partial writes cannot duplicate sealed steps on load.
   */
  sealed?: boolean;
  /** Cancels an upload whose result the caller no longer wants written. */
  signal?: AbortSignal;
}

/** A partial snapshot: the head plus the sealed chunks it references, if any. */
export type PartialSnapshot = Partial<ExecutionSnapshot> & { chunks?: PartialChunkRef[] };

export interface PartialSaveResult {
  /** The write was refused: someone else has written this partial since. */
  conflict?: boolean;
  /** Identifies what is stored now, to fence the caller's next write. */
  token?: string;
}

export interface ISnapshotStore {
  get: (traceId: string) => Promise<ExecutionSnapshot | null>;
  getLatest: () => Promise<ExecutionSnapshot | null>;
  list: (options?: { limit?: number }) => Promise<SnapshotSummary[]>;
  /** List in-progress partial snapshot filenames */
  listPartials: () => Promise<string[]>;
  /** Load in-progress partial snapshot */
  loadPartial: (operationId: string) => Promise<PartialSnapshot | null>;
  /**
   * Like {@link loadPartial}, but only a missing partial answers `null`; a failed
   * read rejects. For callers that hold data only the partial has and must not
   * mistake an unreadable partial for an empty one. Stores without it are read
   * through `loadPartial`.
   */
  loadPartialStrict?: (operationId: string) => Promise<PartialSnapshot | null>;

  /** Remove partial snapshot (after finalizing) */
  removePartial: (operationId: string, chunks?: PartialChunkRef[]) => Promise<void>;
  save: (snapshot: ExecutionSnapshot) => Promise<void>;
  /**
   * Save in-progress partial snapshot. `signal` lets a caller that no longer
   * owns the operation abort an upload it already started, so it cannot land on
   * top of the partial the new owner is writing.
   */
  savePartial: (
    operationId: string,
    partial: PartialSnapshot,
    options?: PartialSaveOptions,
  ) => Promise<PartialSaveResult | void>;
  /**
   * Write one sealed chunk of a partial as an immutable object. Only stores
   * with chunking implement it; the rest keep writing the whole partial.
   */
  savePartialChunk?: (
    operationId: string,
    chunkId: string,
    encoded: Uint8Array,
    options?: { signal?: AbortSignal },
  ) => Promise<void>;
}
