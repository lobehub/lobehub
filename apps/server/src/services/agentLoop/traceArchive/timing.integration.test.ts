import '../runtime.testHelper';

import { zstdCompressSync } from 'node:zlib';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { LoopDeployment } from '@/server/modules/AgentLoop/configuration';

import { bindRuntime } from '../execution';
import { operationTiming } from '../operationTiming';
import {
  db,
  deploymentId,
  expiresAt,
  operationId,
  readOperation,
  root,
  setupArchive,
} from './archive.testHelper';
import { digest } from './codec';

const { lookup, load } = vi.hoisted(() => ({ lookup: vi.fn(), load: vi.fn() }));
vi.mock('./publications', () => ({ lookupTracePublications: lookup }));
vi.mock('@/server/modules/S3', () => ({
  FileS3: class {
    getFileByteArray = load;
  },
}));

setupArchive();
beforeEach(() => {
  bindRuntime(db, { LOOP_DEPLOYMENT_ID: deploymentId } as LoopDeployment);
});

function publish(legacy = false) {
  const files = new Map<string, Buffer>();
  const put = (data: unknown) => {
    const bytes = Buffer.from(JSON.stringify(data));
    const hash = digest(bytes);
    files.set(root + 'directory-' + hash + '.json.zst', zstdCompressSync(bytes));
    return hash;
  };
  const retry = (n: number, iterationNo: number, status = 'completed') => ({
    attemptId: 'try-' + n,
    iterationNo,
    epoch: 2,
    reservedAtMs: 200 + n,
    completedAtMs: 300 + n,
    model: 'm',
    provider: 'p',
    status,
    upstreamId: 'never-return',
    timing: { providerSentAtMs: 201 + n, privateField: 'never-return' },
  });
  const pages = {
    1: put({ 127: retry(127, 90, 'failed'), 128: retry(128, 90, 'failed') }),
    129: put({ 129: retry(129, 90), 130: { ...retry(130, 91), reservedAtMs: undefined } }),
    257: put({ 257: retry(257, 164) }),
  };
  const archive = {
    operationId,
    deploymentId,
    revision: 1,
    state: 'ready',
    coveredSeq: 816,
    expectedSeq: 816,
    receivedSeq: 816,
    expiresAt: new Date(expiresAt),
  };
  const ref = put({
    format: 2,
    archive,
    pages: {},
    links: {},
    versions: {},
    ...(!legacy && { attemptCount: 257, attemptPages: pages }),
  });
  const head = {
    operationId,
    root,
    ref,
    revision: 1n,
    version: ref,
    coveredSeq: 816n,
    expectedSeq: 816n,
    acceptedSeq: 816n,
    expiresAtMs: BigInt(expiresAt),
    state: 'ready',
  };
  lookup.mockResolvedValue({ items: [head] });
  load.mockImplementation(async (key: string) => {
    const bytes = files.get(key);
    if (!bytes) throw new Error('Unexpected object read');
    return bytes;
  });
  return { head, files, pages };
}

describe('recorded attempt timing after execution retirement', () => {
  it('reads the root and two timing pages for a boundary, preserving failed retries and omitting secrets', async () => {
    publish();
    const operation = await readOperation();
    const page = await operationTiming(db, operation, { limit: 3, offset: 126 });
    expect(load).toHaveBeenCalledTimes(3);
    expect(page.attempts).toMatchObject([
      { attemptId: 'try-127', iterationNo: 90, status: 'failed', reservedAtMs: 327 },
      { attemptId: 'try-128', iterationNo: 90, status: 'failed', completedAtMs: 428 },
      {
        attemptId: 'try-129',
        iterationNo: 90,
        status: 'completed',
        timing: { providerSentAtMs: 330 },
      },
    ]);
    expect(page.attempts[0].timing?.firstTextAtMs).toBeUndefined();
    expect(page.nextOffset).toBe(129);
    expect(JSON.stringify(page)).not.toContain('never-return');
    load.mockClear();
    const tail = await operationTiming(db, operation, { limit: 10, offset: 256 });
    expect(load).toHaveBeenCalledTimes(2);
    expect(tail.attempts).toMatchObject([{ attemptId: 'try-257', iterationNo: 164 }]);
    expect(tail.nextOffset).toBeUndefined();
  });
  it('leaves gaps and unknown reservation times empty instead of reusing step timestamps', async () => {
    publish();
    const page = await operationTiming(db, await readOperation(), { limit: 2, offset: 129 });
    expect(page.attempts).toEqual([]);
    expect(page.nextOffset).toBe(131);
  });
  it('never falls back to fetching entire steps in older manifests', async () => {
    publish(true);
    expect(
      (await operationTiming(db, await readOperation(), { limit: 5, offset: 0 })).attempts,
    ).toEqual([]);
    expect(load).toHaveBeenCalledTimes(1);
  });
  it('never reads objects when capture is off or authorization has expired', async () => {
    const { head } = publish();
    const operation = await readOperation();
    const off = { ...operation, metadata: { loop: { tracePolicy: 'off' } } };
    await operationTiming(db, off, { limit: 5, offset: 0 });
    expect(lookup).not.toHaveBeenCalled();
    lookup.mockResolvedValue({ items: [{ ...head, state: 'expired' }] });
    const page = await operationTiming(db, operation, { limit: 5, offset: 126 });
    expect(page.completedAtMs).toBe(operation.completedAt!.getTime());
    expect(page.attempts).toEqual([]);
    expect(load).not.toHaveBeenCalled();
  });
  it('does not leak observations after revocation during the page read', async () => {
    const { head } = publish();
    lookup.mockResolvedValueOnce({ items: [head] }).mockResolvedValueOnce({ items: [] });
    const page = await operationTiming(db, await readOperation(), { limit: 3, offset: 126 });
    expect(load).toHaveBeenCalledTimes(3);
    expect(page.attempts).toEqual([]);
  });
  it('rejects a substituted timing page while keeping real operation clocks', async () => {
    const { files, pages } = publish();
    files.set(
      root + 'directory-' + pages[1] + '.json.zst',
      files.get(root + 'directory-' + pages[129] + '.json.zst')!,
    );
    const operation = await readOperation();
    const page = await operationTiming(db, operation, { limit: 3, offset: 126 });
    expect(page.completedAtMs).toBe(operation.completedAt!.getTime());
    expect(page.attempts).toEqual([]);
    expect(page.nextOffset).toBeUndefined();
  });
});
