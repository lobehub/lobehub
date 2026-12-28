import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ExecutionSnapshot } from '../types';
import { AmbiguousSnapshotIdError, loadSnapshot, MissingTracingBaseUrlError } from './loadSnapshot';

const OP_ID = 'op_1_agt_aaa_tpc_bbb_ccc';

const snapshot = (traceId: string): ExecutionSnapshot =>
  ({
    completedAt: 2,
    operationId: OP_ID,
    startedAt: 1,
    steps: [],
    totalCost: 0,
    totalSteps: 0,
    totalTokens: 0,
    traceId,
  }) as ExecutionSnapshot;

const makeRoot = async () => mkdtemp(path.join(tmpdir(), 'load-snapshot-'));

const writeRemoteCache = async (root: string, operationId: string, traceId = 'trace-remote') => {
  const dir = path.join(root, '.agent-tracing', '_remote');
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, `${operationId}.json`), JSON.stringify(snapshot(traceId)), 'utf8');
};

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('loadSnapshot', () => {
  it('reads a snapshot json path directly', async () => {
    const root = await makeRoot();
    const file = path.join(root, 'snap.json');
    await writeFile(file, JSON.stringify(snapshot('trace-file')), 'utf8');

    expect((await loadSnapshot(file))?.traceId).toBe('trace-file');
  });

  it('serves an operation id from the _remote cache without network', async () => {
    const root = await makeRoot();
    await writeRemoteCache(root, OP_ID);

    expect((await loadSnapshot(OP_ID, { rootDir: root }))?.traceId).toBe('trace-remote');
  });

  it('resolves an op id prefix against the cache', async () => {
    const root = await makeRoot();
    await writeRemoteCache(root, OP_ID);

    expect((await loadSnapshot('op_1', { rootDir: root }))?.traceId).toBe('trace-remote');
  });

  it('refuses to guess between multiple prefix matches', async () => {
    const root = await makeRoot();
    await writeRemoteCache(root, 'op_1_agt_aaa_tpc_bbb_one');
    await writeRemoteCache(root, 'op_1_agt_aaa_tpc_bbb_two');

    await expect(loadSnapshot('op_1', { rootDir: root })).rejects.toThrow(AmbiguousSnapshotIdError);
  });

  it('does not download unless explicitly allowed', async () => {
    const root = await makeRoot();
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    expect(await loadSnapshot(OP_ID, { rootDir: root })).toBeUndefined();
    expect(fetchSpy).not.toHaveBeenCalled();

    fetchSpy.mockRestore();
  });

  it('explains how to configure the base URL when a download is requested without one', async () => {
    const root = await makeRoot();
    vi.stubEnv('TRACING_BASE_URL', '');

    await expect(loadSnapshot(OP_ID, { allowDownload: true, rootDir: root })).rejects.toThrow(
      MissingTracingBaseUrlError,
    );
  });

  it('returns undefined for an unknown target rather than throwing', async () => {
    const root = await makeRoot();
    expect(await loadSnapshot('nope', { rootDir: root })).toBeUndefined();
  });

  describe('resolveDownloadUrl', () => {
    it('downloads from the resolved URL instead of TRACING_BASE_URL', async () => {
      const root = await makeRoot();
      vi.stubEnv('TRACING_BASE_URL', 'https://public.example.com/agent-traces');
      const fetchSpy = vi
        .spyOn(globalThis, 'fetch')
        .mockResolvedValue(
          new Response(Buffer.from(JSON.stringify(snapshot('trace-signed'))), { status: 200 }),
        );

      const result = await loadSnapshot(OP_ID, {
        allowDownload: true,
        resolveDownloadUrl: async () => 'https://signed.example.com/obj?sig=abc',
        rootDir: root,
      });

      expect(result?.traceId).toBe('trace-signed');
      expect(fetchSpy).toHaveBeenCalledWith('https://signed.example.com/obj?sig=abc');

      fetchSpy.mockRestore();
    });

    it('is not consulted when the snapshot is already cached locally', async () => {
      const root = await makeRoot();
      await writeRemoteCache(root, OP_ID);
      const resolveDownloadUrl = vi.fn();

      expect(
        (await loadSnapshot(OP_ID, { allowDownload: true, resolveDownloadUrl, rootDir: root }))
          ?.traceId,
      ).toBe('trace-remote');
      expect(resolveDownloadUrl).not.toHaveBeenCalled();
    });

    it('falls back to TRACING_BASE_URL when the resolver has nothing to offer', async () => {
      const root = await makeRoot();
      vi.stubEnv('TRACING_BASE_URL', 'https://public.example.com/agent-traces');
      const fetchSpy = vi
        .spyOn(globalThis, 'fetch')
        .mockResolvedValue(
          new Response(Buffer.from(JSON.stringify(snapshot('trace-public'))), { status: 200 }),
        );

      const result = await loadSnapshot(OP_ID, {
        allowDownload: true,
        resolveDownloadUrl: async () => null,
        rootDir: root,
      });

      expect(result?.traceId).toBe('trace-public');
      expect(fetchSpy).toHaveBeenCalledWith(
        'https://public.example.com/agent-traces/agt_aaa/tpc_bbb/op_1_agt_aaa_tpc_bbb_ccc.json.zst',
      );

      fetchSpy.mockRestore();
    });
  });
});

describe('turns of the Go engine', () => {
  const operationId = 'op_1798459200000_agt_a_tpc_b_go_' + 'e'.repeat(32);
  it.each(['recording', 'ready'])(
    'requests a fresh signed export while the operation is %s',
    async (state) => {
      const rootDir = await makeRoot();
      const resolveDownloadUrl = vi
        .fn()
        .mockResolvedValue('https://storage.example.com/file?signature=secret');
      const request = vi.fn().mockImplementation(async () =>
        Response.json({
          ...snapshot(operationId),
          operationId,
          loop: { engine: 'go-v1', version: 1, state, covered: 3 },
        }),
      );
      vi.stubGlobal('fetch', request);
      for (let i = 0; i < 2; i++)
        expect(
          (await loadSnapshot(operationId, { allowDownload: true, rootDir, resolveDownloadUrl }))
            ?.operationId,
        ).toBe(operationId);
      expect(resolveDownloadUrl).toHaveBeenCalledTimes(2);
      expect(request).toHaveBeenCalledTimes(2);
    },
  );
  it('ignores stale private caches after a workspace change while retaining explicit files', async () => {
    const rootDir = await makeRoot();
    await writeRemoteCache(rootDir, operationId);
    const resolveDownloadUrl = vi.fn().mockResolvedValue(null);
    const request = vi.fn();
    vi.stubGlobal('fetch', request);
    const options = { rootDir, allowDownload: true, resolveDownloadUrl };
    expect(await loadSnapshot(operationId, options)).toBeUndefined();
    // The first part of an ID is only looked up in the cache, which holds none of these.
    for (const part of ['op_', operationId.slice(0, 16)])
      expect(await loadSnapshot(part, options)).toBeUndefined();
    expect(resolveDownloadUrl).toHaveBeenCalledExactlyOnceWith(operationId);
    expect(request).not.toHaveBeenCalled();
    const file = path.join(rootDir, 'offline.json');
    await writeFile(file, JSON.stringify({ ...snapshot('private'), operationId }));
    expect((await loadSnapshot(file))?.operationId).toBe(operationId);
  });
  it('is read by its path where only the address of the bucket is known', async () => {
    const rootDir = await makeRoot();
    vi.stubEnv('TRACING_BASE_URL', 'https://bucket.example.com/agent-traces');
    const request = vi
      .fn()
      .mockImplementation(async () => Response.json({ ...snapshot(operationId), operationId }));
    vi.stubGlobal('fetch', request);
    expect((await loadSnapshot(operationId, { allowDownload: true, rootDir }))?.operationId).toBe(
      operationId,
    );
    expect(request).toHaveBeenCalledExactlyOnceWith(
      `https://bucket.example.com/agent-traces/agt_a/tpc_b/${operationId}.json.zst`,
    );
    vi.unstubAllEnvs();
  });
  it('does not construct an unsigned address when signing is refused', async () => {
    const rootDir = await makeRoot();
    const resolveDownloadUrl = vi.fn().mockResolvedValue(null);
    const request = vi.fn();
    vi.stubGlobal('fetch', request);
    expect(
      await loadSnapshot(operationId, { allowDownload: true, rootDir, resolveDownloadUrl }),
    ).toBeUndefined();
    expect(request).not.toHaveBeenCalled();
  });

  it('names the address of a download of the previous engine only', async () => {
    const url = 'https://storage.example.com/file?signature=secret';
    const report = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(async () => new Response('', { status: 403 })),
    );
    const load = async (id: string) =>
      loadSnapshot(id, {
        allowDownload: true,
        resolveDownloadUrl: async () => url,
        rootDir: await makeRoot(),
      });
    await expect(load('op_1_agt_a_tpc_b_c')).rejects.toThrow(`URL: ${url}`);
    expect(report).toHaveBeenLastCalledWith(`↓ Downloading: ${url}`);
    await expect(load(operationId)).rejects.toThrow(`for ${operationId}: 403`);
    expect(report).toHaveBeenLastCalledWith(`↓ Downloading: ${operationId}`);
    report.mockRestore();
  });
});
