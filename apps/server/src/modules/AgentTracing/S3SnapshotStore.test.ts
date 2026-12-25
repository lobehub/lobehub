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

const objects = new Map<string, Buffer>();

const seedObject = async (key: string, value: unknown) => {
  objects.set(key, Buffer.from(await compressZstd(Buffer.from(JSON.stringify(value)))));
};

const decodeObject = async (key: string) =>
  JSON.parse((await decompressZstd(objects.get(key)!)).toString('utf8'));

beforeEach(() => {
  objects.clear();
  uploadBuffer.mockReset().mockImplementation(async (key: string, body: Buffer) => {
    objects.set(key, Buffer.from(body));
    return { ETag: '"stored"' };
  });
  getFileByteArray.mockReset().mockImplementation(async (key: string) => {
    const body = objects.get(key);
    if (!body) throw Object.assign(new Error('NoSuchKey'), { name: 'NoSuchKey' });
    return new Uint8Array(body);
  });
  getFileContent.mockReset();
  deleteFile.mockReset().mockImplementation(async (key: string) => {
    objects.delete(key);
  });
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

  it('strips chunks from a whole-partial write, so a reload keeps each step once', async () => {
    const store = new S3SnapshotStore();
    await seedObject('agent-traces/_partial/op_strip/0-0-a.json.zst', {
      steps: [{ stepIndex: 0 }],
    });
    await seedObject('agent-traces/_partial/op_strip.json.zst', {
      chunks: [{ id: '0-0-a', steps: 1 }],
      operationId: 'op_strip',
      startedAt: 1,
      steps: [{ stepIndex: 1 }],
    });

    const loaded = await store.loadPartial('op_strip');
    expect(loaded?.steps).toEqual([{ stepIndex: 0 }, { stepIndex: 1 }]);

    // The heterogeneous recorder saves the loaded partial whole, with no
    // sealed-aware option: the stale chunk list must not survive the write.
    await store.savePartial('op_strip', loaded!);

    const head = await decodeObject('agent-traces/_partial/op_strip.json.zst');
    expect(head.chunks).toBeUndefined();
    expect(head.steps).toEqual([{ stepIndex: 0 }, { stepIndex: 1 }]);
    expect((await store.loadPartial('op_strip'))?.steps).toEqual(loaded?.steps);
  });
});

describe('S3SnapshotStore.savePartialChunk', () => {
  it('writes the chunk object with a zstd body and the abort signal', async () => {
    const controller = new AbortController();
    const chunk = { steps: [{ stepIndex: 0 }, { stepIndex: 1 }] };

    await new S3SnapshotStore().savePartialChunk(
      'op_chunk_1',
      '0-1-abc',
      Buffer.from(JSON.stringify(chunk)),
      {
        signal: controller.signal,
      },
    );

    const [key, body, contentType, , options] = uploadBuffer.mock.calls[0];
    expect(key).toBe('agent-traces/_partial/op_chunk_1/0-1-abc.json.zst');
    expect(contentType).toBe('application/zstd');
    expect(options).toMatchObject({ abortSignal: controller.signal });
    expect(JSON.parse((await decompressZstd(body)).toString('utf8'))).toEqual(chunk);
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

  it('loads an old-format head without chunks as-is', async () => {
    await seedObject('agent-traces/_partial/op_old.json.zst', {
      operationId: 'op_old',
      startedAt: 1,
      steps: [{ stepIndex: 0 }],
    });

    const result = await new S3SnapshotStore().loadPartial('op_old');

    expect(result?.steps).toEqual([{ stepIndex: 0 }]);
    expect(result?.chunks).toBeUndefined();
    expect(getFileByteArray).toHaveBeenCalledTimes(1);
  });

  it('returns sealed chunks followed by the head tail, in order', async () => {
    await seedObject('agent-traces/_partial/op_sealed/0-0-a.json.zst', {
      steps: [{ stepIndex: 0 }],
    });
    await seedObject('agent-traces/_partial/op_sealed/1-1-b.json.zst', {
      steps: [{ stepIndex: 1 }],
    });
    await seedObject('agent-traces/_partial/op_sealed.json.zst', {
      chunks: [
        { id: '0-0-a', steps: 1 },
        { id: '1-1-b', steps: 1 },
      ],
      operationId: 'op_sealed',
      startedAt: 1,
      steps: [{ stepIndex: 2 }],
    });

    const result = await new S3SnapshotStore().loadPartial('op_sealed');

    expect(result?.steps).toEqual([{ stepIndex: 0 }, { stepIndex: 1 }, { stepIndex: 2 }]);
    expect(result?.chunks).toEqual([
      { id: '0-0-a', steps: 1 },
      { id: '1-1-b', steps: 1 },
    ]);
  });

  it('drops the chunk list along with the steps when no chunk can be read', async () => {
    await seedObject('agent-traces/_partial/op_all_lost.json.zst', {
      chunks: [{ id: '0-1-a', steps: 2 }],
      steps: [{ stepIndex: 2 }],
    });

    expect(await new S3SnapshotStore().loadPartial('op_all_lost')).toEqual({
      steps: [{ stepIndex: 2 }],
    });
  });

  it('skips a chunk that cannot be read and returns the rest', async () => {
    await seedObject('agent-traces/_partial/op_partial/0-0-a.json.zst', {
      steps: [{ stepIndex: 0 }],
    });
    await seedObject('agent-traces/_partial/op_partial.json.zst', {
      chunks: [
        { id: '0-0-a', steps: 1 },
        { id: '1-1-missing', steps: 1 },
      ],
      operationId: 'op_partial',
      startedAt: 1,
      steps: [{ stepIndex: 2 }],
    });

    const result = await new S3SnapshotStore().loadPartial('op_partial');

    expect(result?.steps).toEqual([{ stepIndex: 0 }, { stepIndex: 2 }]);
    expect(result?.chunks).toEqual([{ id: '0-0-a', steps: 1 }]);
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

  it('rejects when a sealed chunk cannot be read', async () => {
    await seedObject('agent-traces/_partial/op_strict_chunk.json.zst', {
      chunks: [{ id: '0-0-missing', steps: 1 }],
      operationId: 'op_strict_chunk',
      startedAt: 1,
      steps: [{ stepIndex: 1 }],
    });

    await expect(new S3SnapshotStore().loadPartialStrict('op_strict_chunk')).rejects.toThrow();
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

  it('deletes the head first, then the known chunks, without reading the head', async () => {
    const store = new S3SnapshotStore();

    await store.removePartial('op_remove_chunks', [
      { id: '0-0-a', steps: 1 },
      { id: '1-1-b', steps: 1 },
    ]);

    expect(deleteFile.mock.calls).toEqual([
      ['agent-traces/_partial/op_remove_chunks.json.zst'],
      ['agent-traces/_partial/op_remove_chunks/0-0-a.json.zst'],
      ['agent-traces/_partial/op_remove_chunks/1-1-b.json.zst'],
    ]);
    expect(getFileByteArray).not.toHaveBeenCalled();
  });

  it('reads the head to find chunks when none are passed', async () => {
    await seedObject('agent-traces/_partial/op_remove_discover/0-0-a.json.zst', {
      steps: [{ stepIndex: 0 }],
    });
    await seedObject('agent-traces/_partial/op_remove_discover.json.zst', {
      chunks: [{ id: '0-0-a', steps: 1 }],
      operationId: 'op_remove_discover',
      startedAt: 1,
      steps: [{ stepIndex: 1 }],
    });

    await new S3SnapshotStore().removePartial('op_remove_discover');

    expect(deleteFile.mock.calls).toEqual([
      ['agent-traces/_partial/op_remove_discover.json.zst'],
      ['agent-traces/_partial/op_remove_discover/0-0-a.json.zst'],
    ]);
    expect(objects.size).toBe(0);
  });

  it('still deletes the head when the head cannot be read to find chunks', async () => {
    getFileByteArray.mockRejectedValue(new Error('socket hang up'));

    const store = new S3SnapshotStore();
    await expect(store.removePartial('op_remove_unreadable')).resolves.toBeUndefined();
    expect(deleteFile.mock.calls).toEqual([
      ['agent-traces/_partial/op_remove_unreadable.json.zst'],
    ]);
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
