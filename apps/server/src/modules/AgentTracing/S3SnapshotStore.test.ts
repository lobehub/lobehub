// @vitest-environment node
import { promisify } from 'node:util';
import { zstdCompress, zstdDecompress } from 'node:zlib';

import type { ExecutionSnapshot } from '@lobechat/agent-tracing';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const compressZstd = promisify(zstdCompress);
const decompressZstd = promisify(zstdDecompress);

// Stub FileS3 with vi.fn methods so we can assert calls + return canned data.
const uploadBuffer = vi.fn();
const getFileByteArray = vi.fn();
const getFileContent = vi.fn();
const deleteFile = vi.fn();

vi.mock('@/server/modules/S3', () => ({
  FileS3: vi.fn(function () {
    return {
      deleteFile,
      getFileByteArray,
      getFileContent,
      uploadBuffer,
    };
  }),
}));

// Imported after the mock so the constructor pulls in the stub.
const { S3SnapshotStore } = await import('./S3SnapshotStore');

const sampleSnapshot = (overrides: Partial<ExecutionSnapshot> = {}): ExecutionSnapshot =>
  ({
    agentId: 'agt_abc',
    completedAt: 1_777_000_000_500,
    operationId: 'op_1777000000000_agt_abc_tpc_xyz_QwErTy',
    startedAt: 1_777_000_000_000,
    steps: [],
    topicId: 'tpc_xyz',
    totalCost: 0,
    totalSteps: 0,
    totalTokens: 0,
    ...overrides,
  }) as unknown as ExecutionSnapshot;

beforeEach(() => {
  uploadBuffer.mockReset().mockResolvedValue(undefined);
  getFileByteArray.mockReset();
  getFileContent.mockReset();
  deleteFile.mockReset().mockResolvedValue(undefined);
});

describe('S3SnapshotStore.save', () => {
  it('writes to agent-traces/{agentId}/{topicId}/{operationId}.json.zst with zstd body', async () => {
    const store = new S3SnapshotStore();
    const snap = sampleSnapshot();

    await store.save(snap);

    expect(uploadBuffer).toHaveBeenCalledTimes(1);
    const [key, body, contentType] = uploadBuffer.mock.calls[0];
    expect(key).toBe(`agent-traces/${snap.agentId}/${snap.topicId}/${snap.operationId}.json.zst`);
    expect(contentType).toBe('application/zstd');
    expect(Buffer.isBuffer(body)).toBe(true);

    // zstd frame magic: 0x28 b5 2f fd
    expect([body[0], body[1], body[2], body[3]]).toEqual([0x28, 0xb5, 0x2f, 0xfd]);

    const roundtripped = JSON.parse((await decompressZstd(body)).toString('utf8'));
    expect(roundtripped).toEqual(snap);
  });

  it('recovers agentId/topicId from the operationId when the snapshot omits them', async () => {
    const store = new S3SnapshotStore();
    // agentId/topicId missing on the snapshot, but encoded in the operationId —
    // the key must match what readers rebuild from the operationId, not "unknown".
    await store.save(sampleSnapshot({ agentId: undefined, topicId: undefined }));

    const [key] = uploadBuffer.mock.calls[0];
    expect(key).toBe(
      'agent-traces/agt_abc/tpc_xyz/op_1777000000000_agt_abc_tpc_xyz_QwErTy.json.zst',
    );
  });

  it('falls back to "unknown" only when the operationId carries no agt_/tpc_ segments', async () => {
    const store = new S3SnapshotStore();
    await store.save(
      sampleSnapshot({
        agentId: undefined,
        operationId: 'op_legacy_no_segments',
        topicId: undefined,
      }),
    );

    const [key] = uploadBuffer.mock.calls[0];
    expect(key).toBe('agent-traces/unknown/unknown/op_legacy_no_segments.json.zst');
  });
});

describe('S3SnapshotStore.savePartial', () => {
  it('writes to agent-traces/_partial/{operationId}.json.zst with compressed body', async () => {
    const store = new S3SnapshotStore();
    const partial = { operationId: 'op_partial_1', steps: [{ stepIndex: 0 }] };

    await store.savePartial('op_partial_1', partial as Partial<ExecutionSnapshot>);

    expect(uploadBuffer).toHaveBeenCalledTimes(1);
    const [key, body, contentType] = uploadBuffer.mock.calls[0];
    expect(key).toBe('agent-traces/_partial/op_partial_1.json.zst');
    expect(contentType).toBe('application/zstd');

    const roundtripped = JSON.parse((await decompressZstd(body)).toString('utf8'));
    expect(roundtripped).toEqual(partial);
  });

  it('writes pre-encoded JSON as given instead of serializing the partial', async () => {
    const store = new S3SnapshotStore();
    const partial = {
      steps: [{ stepIndex: 0, content: { toJSON: vi.fn(() => 'serialized') } }],
    } as unknown as Partial<ExecutionSnapshot>;
    const encoded = Buffer.from('{"steps":[{"stepIndex":0,"content":"cached"}]}');

    await store.savePartial('op_partial_encoded', partial, { encoded });

    const [, body] = uploadBuffer.mock.calls[0];
    expect((await decompressZstd(body)).toString('utf8')).toBe(encoded.toString('utf8'));
    expect((partial.steps![0] as any).content.toJSON).not.toHaveBeenCalled();
  });

  it('returns the stored token and fences the next write on it', async () => {
    uploadBuffer.mockResolvedValueOnce({ ETag: '"abc"' });
    const store = new S3SnapshotStore();

    const result = await store.savePartial('op_partial_2', {} as Partial<ExecutionSnapshot>);
    expect(result).toEqual({ token: '"abc"' });

    await store.savePartial('op_partial_2', {} as Partial<ExecutionSnapshot>, {
      expected: '"abc"',
    });
    expect(uploadBuffer.mock.calls[1][4]).toMatchObject({ ifMatch: '"abc"' });
  });

  it('reports a refused conditional write instead of throwing', async () => {
    uploadBuffer.mockRejectedValueOnce(
      Object.assign(new Error('precondition failed'), { $metadata: { httpStatusCode: 412 } }),
    );
    const store = new S3SnapshotStore();

    await expect(
      store.savePartial('op_partial_3', {} as Partial<ExecutionSnapshot>, { expected: '"old"' }),
    ).resolves.toEqual({ conflict: true });
  });

  it('still throws when the write fails for another reason', async () => {
    uploadBuffer.mockRejectedValueOnce(new Error('network down'));
    const store = new S3SnapshotStore();

    await expect(
      store.savePartial('op_partial_4', {} as Partial<ExecutionSnapshot>, { expected: '"old"' }),
    ).rejects.toThrow('network down');
  });
});

describe('S3SnapshotStore.loadPartial', () => {
  it('decodes the zstd-compressed .json.zst object when present', async () => {
    const partial = { operationId: 'op_load_1', steps: [{ stepIndex: 7 }] };
    const compressed = await compressZstd(Buffer.from(JSON.stringify(partial)));
    getFileByteArray.mockResolvedValueOnce(new Uint8Array(compressed));

    const store = new S3SnapshotStore();
    const result = await store.loadPartial('op_load_1');

    expect(getFileByteArray).toHaveBeenCalledWith('agent-traces/_partial/op_load_1.json.zst');
    expect(result).toEqual(partial);
  });

  it('answers a run with no partial yet after a single read', async () => {
    // Regression: a miss was retried against the pre-zstd `.json` key, a
    // second S3 round trip on the first step of every run.
    getFileByteArray.mockRejectedValueOnce(new Error('NoSuchKey'));

    const store = new S3SnapshotStore();
    expect(await store.loadPartial('op_missing')).toBeNull();
    expect(getFileByteArray).toHaveBeenCalledTimes(1);
    expect(getFileContent).not.toHaveBeenCalled();
  });
});

describe('S3SnapshotStore.loadPartialStrict', () => {
  it('decodes a present partial', async () => {
    const partial = { operationId: 'op_strict_1', steps: [{ stepIndex: 3 }] };
    getFileByteArray.mockResolvedValueOnce(
      new Uint8Array(await compressZstd(Buffer.from(JSON.stringify(partial)))),
    );

    expect(await new S3SnapshotStore().loadPartialStrict('op_strict_1')).toEqual(partial);
  });

  it('answers null only when the object does not exist', async () => {
    getFileByteArray.mockRejectedValueOnce(Object.assign(new Error('gone'), { name: 'NoSuchKey' }));
    getFileByteArray.mockRejectedValueOnce(
      Object.assign(new Error('gone'), { $metadata: { httpStatusCode: 404 } }),
    );
    const store = new S3SnapshotStore();

    expect(await store.loadPartialStrict('op_missing')).toBeNull();
    expect(await store.loadPartialStrict('op_missing')).toBeNull();
  });

  it('rejects on a transient read error, which loadPartial still reads as no partial', async () => {
    // Regression: both answered null, so a caller holding events only the
    // partial has published without them, or overwrote the good partial.
    getFileByteArray.mockRejectedValue(new Error('socket hang up'));
    const store = new S3SnapshotStore();

    await expect(store.loadPartialStrict('op_flaky')).rejects.toThrow('socket hang up');
    expect(await store.loadPartial('op_flaky')).toBeNull();
  });
});

describe('S3SnapshotStore.removePartial', () => {
  it('deletes the .json.zst key', async () => {
    const store = new S3SnapshotStore();
    await store.removePartial('op_remove_1');

    expect(deleteFile.mock.calls).toEqual([['agent-traces/_partial/op_remove_1.json.zst']]);
  });

  it('does not throw when the delete fails', async () => {
    deleteFile.mockRejectedValueOnce(new Error('NoSuchKey'));

    const store = new S3SnapshotStore();
    await expect(store.removePartial('op_partial_err')).resolves.toBeUndefined();
  });
});

describe('S3SnapshotStore query stubs', () => {
  it('returns null/[] for unsupported query methods (OTEL backend owns querying)', async () => {
    const store = new S3SnapshotStore();
    expect(await store.get('any')).toBeNull();
    expect(await store.getLatest()).toBeNull();
    expect(await store.list()).toEqual([]);
    expect(await store.listPartials()).toEqual([]);
  });
});
