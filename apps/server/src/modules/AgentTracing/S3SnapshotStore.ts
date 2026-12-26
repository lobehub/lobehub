import { promisify } from 'node:util';
import { zstdCompress, zstdDecompress } from 'node:zlib';

import {
  type ExecutionSnapshot,
  type ISnapshotStore,
  parseOperationId,
  type PartialChunkRef,
  type PartialSaveOptions,
  type PartialSaveResult,
  type PartialSnapshot,
  type SnapshotSummary,
  type StepSnapshot,
} from '@lobechat/agent-tracing';
import { reportLargeAllocation } from '@lobechat/const/largeAllocation';
import debug from 'debug';
import pMap from 'p-map';

import { FileS3 } from '@/server/modules/S3';
import { timeCpu, timeIo } from '@/server/utils/agentLoopObservation';

const compressZstd = promisify(zstdCompress);
const decompressZstd = promisify(zstdDecompress);

const log = debug('lobe-server:agent-tracing:s3');

/** A conditional write the store refused because the object changed underneath. */
const isPreconditionFailed = (error: unknown): boolean => {
  const status = (error as { $metadata?: { httpStatusCode?: number } })?.$metadata?.httpStatusCode;
  return status === 412 || (error as { name?: string })?.name === 'PreconditionFailed';
};

/** The object does not exist, as opposed to a read that failed. */
const isNotFound = (error: unknown): boolean => {
  const status = (error as { $metadata?: { httpStatusCode?: number } })?.$metadata?.httpStatusCode;
  const name = (error as { name?: string })?.name;
  return status === 404 || name === 'NoSuchKey' || name === 'NotFound';
};

const TRACE_PREFIX = 'agent-traces';
const SNAPSHOT_SUFFIX = '.json.zst';
const ZSTD_CONTENT_TYPE = 'application/zstd';

/**
 * Canonical S3 key for a finalized operation snapshot. Single source of truth
 * for the layout — both this store's `save()` and the DB-persistence path
 * (CompletionLifecycle) build keys through this helper so the value written to
 * `agent_operations.trace_s3_key` stays aligned with the object actually put
 * in S3.
 */
export const buildFinalSnapshotKey = (
  agentId: string,
  topicId: string,
  operationId: string,
): string => `${TRACE_PREFIX}/${agentId}/${topicId}/${operationId}${SNAPSHOT_SUFFIX}`;

/**
 * S3-backed snapshot store for production agent trace persistence.
 *
 * S3 paths:
 * - Final:   agent-traces/{agentId}/{topicId}/{operationId}.json.zst
 * - Partial: agent-traces/_partial/{operationId}.json.zst  (temporary, deleted after finalization)
 * - Sealed chunk: agent-traces/_partial/{operationId}/{chunkId}.json.zst
 *
 * Snapshots are zstd-compressed (level 3) before upload — measured 8-9× average
 * size reduction across production traces. The `.zst` suffix is the format
 * indicator; Content-Encoding is intentionally NOT set so the object is served
 * as opaque bytes (avoids HTTP middleware auto-decompressing into clients that
 * don't expect it). Readers explicitly decompress.
 *
 * Partial snapshots are needed because QStash executes each step in a
 * separate HTTP request (no shared memory). Step data is accumulated
 * via S3 read-modify-write per step, then finalized on completion.
 * Serializing the whole partial grows with the step count, so the agent-runtime
 * recorder passes it pre-encoded (`PartialSaveOptions.encoded`).
 */
export class S3SnapshotStore implements ISnapshotStore {
  private readonly s3: FileS3;

  constructor() {
    this.s3 = new FileS3();
  }

  private partialKey(operationId: string): string {
    return `${TRACE_PREFIX}/_partial/${operationId}${SNAPSHOT_SUFFIX}`;
  }

  private partialChunkKey(operationId: string, chunkId: string): string {
    return `${TRACE_PREFIX}/_partial/${operationId}/${chunkId}${SNAPSHOT_SUFFIX}`;
  }

  private async encodeSnapshot(value: unknown): Promise<Buffer> {
    const json = Buffer.from(timeCpu('trace.stringify', () => JSON.stringify(value)));
    // A long run's trace is one JSON string plus its bytes; log it when large.
    reportLargeAllocation({ bytes: json.byteLength, op: 'agentTracing.encodeSnapshot' });
    return compressZstd(json);
  }

  /** Compressed bytes of a partial's head or chunk, timed as the step's S3 read. */
  private getPartialBytes(key: string): Promise<Uint8Array> {
    return timeIo(
      's3',
      () => this.s3.getFileByteArray(key),
      (bytes) => bytes.byteLength,
    );
  }

  private async decodeSnapshot<T>(bytes: Uint8Array): Promise<T> {
    const buf = await decompressZstd(Buffer.from(bytes));
    reportLargeAllocation({ bytes: buf.byteLength, op: 'agentTracing.decodeSnapshot' });
    return timeCpu('trace.parse', () => JSON.parse(buf.toString('utf8')) as T);
  }

  async save(snapshot: ExecutionSnapshot): Promise<void> {
    // Recover agentId/topicId from the operationId when the snapshot lacks them,
    // so the key matches what readers reconstruct from the operationId. Only an
    // operationId that doesn't carry the segments falls through to "unknown".
    const parsedOp = parseOperationId(snapshot.operationId);
    const agentId = snapshot.agentId ?? parsedOp?.agentId ?? 'unknown';
    const topicId = snapshot.topicId ?? parsedOp?.topicId ?? 'unknown';
    const key = buildFinalSnapshotKey(agentId, topicId, snapshot.operationId);

    log('Saving snapshot to S3: %s', key);
    const compressed = await this.encodeSnapshot(snapshot);
    await timeIo(
      's3',
      () => this.s3.uploadBuffer(key, compressed, ZSTD_CONTENT_TYPE),
      () => compressed.byteLength,
    );
  }

  // === Query methods — not supported, use OTEL backend ===

  async get(_traceId: string): Promise<ExecutionSnapshot | null> {
    return null;
  }

  async getLatest(): Promise<ExecutionSnapshot | null> {
    return null;
  }

  async list(_options?: { limit?: number }): Promise<SnapshotSummary[]> {
    return [];
  }

  // === Partial methods — S3 read-modify-write for QStash cross-request accumulation ===

  async listPartials(): Promise<string[]> {
    return [];
  }

  private async loadHead(operationId: string, strict: boolean): Promise<PartialSnapshot | null> {
    if (!strict) {
      try {
        const bytes = await this.getPartialBytes(this.partialKey(operationId));
        return await this.decodeSnapshot<PartialSnapshot>(bytes);
      } catch {
        return null;
      }
    }
    let bytes: Uint8Array;
    try {
      bytes = await this.getPartialBytes(this.partialKey(operationId));
    } catch (error) {
      if (isNotFound(error)) return null;
      throw error;
    }
    return this.decodeSnapshot<PartialSnapshot>(bytes);
  }

  private async withChunks(
    head: PartialSnapshot,
    operationId: string,
    strict: boolean,
  ): Promise<PartialSnapshot> {
    const { chunks: refs = [], ...rest } = head;
    if (refs.length === 0) return head;

    const chunkSteps = await pMap(
      refs,
      async (ref) => {
        try {
          const bytes = await this.getPartialBytes(this.partialChunkKey(operationId, ref.id));
          const chunk = await this.decodeSnapshot<{ steps?: unknown }>(bytes);
          if (!Array.isArray(chunk.steps)) {
            throw new Error(`sealed chunk ${ref.id} has no steps array`);
          }
          return chunk.steps as StepSnapshot[];
        } catch (error) {
          if (strict) throw error;
          log('[%s] sealed chunk %s unreadable, skipping it: %O', operationId, ref.id, error);
          return null;
        }
      },
      { concurrency: 8 },
    );

    const steps: StepSnapshot[] = [];
    const chunks: PartialChunkRef[] = [];
    refs.forEach((ref, index) => {
      const sealed = chunkSteps[index];
      if (!sealed) return;
      steps.push(...sealed);
      chunks.push(ref);
    });
    // Only the chunks whose steps are included: the recorder counts them to
    // know where the unsealed steps start.
    return {
      ...rest,
      ...(chunks.length > 0 ? { chunks } : {}),
      steps: [...steps, ...(head.steps ?? [])],
    };
  }

  /**
   * Only the zstd key is read. The uncompressed `.json` fallback bridged
   * partials across the May 2026 zstd rollout (#14807); every run's first
   * step, which finds no partial yet, paid a second miss for it.
   */
  async loadPartial(operationId: string): Promise<PartialSnapshot | null> {
    const head = await this.loadHead(operationId, false);
    return head ? this.withChunks(head, operationId, false) : null;
  }

  /**
   * {@link loadPartial} for callers that must tell "no partial yet" from "could
   * not read it" (the heterogeneous trace recorder keeps events only the partial
   * holds). Only a missing object is `null`; a transient read error or an
   * undecodable body rejects. `loadPartial` keeps its lenient behaviour for the
   * agent-runtime tracing, which treats both as an empty partial.
   */
  async loadPartialStrict(operationId: string): Promise<PartialSnapshot | null> {
    const head = await this.loadHead(operationId, true);
    return head ? this.withChunks(head, operationId, true) : null;
  }

  async savePartialChunk(
    operationId: string,
    chunkId: string,
    encoded: Uint8Array,
    options?: { signal?: AbortSignal },
  ): Promise<void> {
    reportLargeAllocation({ bytes: encoded.byteLength, op: 'agentTracing.savePartialChunk' });
    const compressed = await compressZstd(Buffer.from(encoded));
    await timeIo(
      's3',
      () =>
        this.s3.uploadBuffer(
          this.partialChunkKey(operationId, chunkId),
          compressed,
          ZSTD_CONTENT_TYPE,
          undefined,
          { abortSignal: options?.signal },
        ),
      () => compressed.byteLength,
    );
  }

  async savePartial(
    operationId: string,
    partial: PartialSnapshot,
    options?: PartialSaveOptions,
  ): Promise<PartialSaveResult> {
    // A whole-partial write next to a stale chunk list would duplicate the
    // sealed steps on the next load, so only sealed-aware callers keep it.
    const { chunks: _chunks, ...whole } = partial;
    // Compression runs on the libuv pool; only serialization blocks the loop,
    // and a caller that already holds the JSON skips it.
    if (options?.encoded) {
      reportLargeAllocation({
        bytes: options.encoded.byteLength,
        op: 'agentTracing.savePartial',
      });
    }
    const compressed = options?.encoded
      ? await compressZstd(options.encoded)
      : await this.encodeSnapshot(options?.sealed ? partial : whole);
    try {
      const result = await timeIo(
        's3',
        () =>
          this.s3.uploadBuffer(
            this.partialKey(operationId),
            compressed,
            ZSTD_CONTENT_TYPE,
            undefined,
            {
              abortSignal: options?.signal,
              ifMatch: options?.expected,
            },
          ),
        () => compressed.byteLength,
      );
      return { token: result?.ETag };
    } catch (error) {
      // A refused conditional write is an answer, not a failure: the caller's
      // cached copy is behind and it has to re-read before writing again.
      if (options?.expected && isPreconditionFailed(error)) return { conflict: true };
      throw error;
    }
  }

  async removePartial(operationId: string, chunks?: PartialChunkRef[]): Promise<void> {
    let refs = chunks;
    if (refs === undefined) {
      const head = await this.loadHead(operationId, false).catch(() => null);
      refs = head?.chunks;
    }
    // Cleanup only: a partial left behind never blocks the finalized trace.
    // The head goes first so no reader can be handed a chunk list whose
    // chunks are already gone.
    await this.s3.deleteFile(this.partialKey(operationId)).catch(() => {});
    if (refs && refs.length > 0) {
      await pMap(
        refs,
        async (ref) => {
          await this.s3.deleteFile(this.partialChunkKey(operationId, ref.id)).catch(() => {});
        },
        { concurrency: 8 },
      );
    }
  }
}
