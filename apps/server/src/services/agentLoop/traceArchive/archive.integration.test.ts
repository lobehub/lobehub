import { eq } from 'drizzle-orm';
import { describe, expect, it, vi } from 'vitest';

import { agentOperations } from '@/database/schemas';

import {
  bucket,
  damaged,
  db,
  loop,
  operationId,
  readOperation,
  root,
  sample,
  setupArchive,
} from './archive.testHelper';
import { exportTrace } from './export';
import { publication, traceIndex, traceStep } from './read';
import { archiveSummaries } from './registry';

const lookup = vi.hoisted(() => vi.fn());
vi.mock('./publications', () => ({ lookupTracePublications: lookup }));

setupArchive();
function publish(...args: Parameters<typeof sample>) {
  const result = sample(...args);
  lookup.mockResolvedValue({ items: [result.publication] });
  return result;
}

describe('immutable Go trace publication', () => {
  it('pins an older revision across completion and verifies the tail signals without a trace write', async () => {
    const { publication: head } = publish();
    const before = await readOperation();
    expect(await publication(db, { operationId }, bucket)).toEqual({
      state: 'ready',
      covered: 3,
      version: 2,
    });
    const page = await traceIndex(db, { operationId, offset: 1, limit: 1, version: 1 }, bucket);
    expect(page).toMatchObject({
      state: 'recording',
      version: 1,
      nextOffset: 2,
      items: [{ stepIndex: 1, iterationNo: 2 }],
    });
    expect(
      (await traceStep(db, { operationId, version: 1, stepIndex: 2 }, bucket)).step.events,
    ).toEqual([]);
    const { step, comparison } = await traceStep(
      db,
      { operationId, stepIndex: 2, compareTo: 0 },
      bucket,
    );
    expect(step.events).toMatchObject([{ type: 'loop.signal.unknown' }]);
    expect(step.contextEngine?.output).toEqual([{ role: 'user', content: 'hello 3' }]);
    expect(comparison?.contextEngine?.output).toEqual([{ role: 'user', content: 'hello 1' }]);
    expect(await exportTrace(db, before, 2)).toBe(head.exportKey);
    expect(await readOperation()).toEqual(before);
    expect(before.traceS3Key).toBe(root + 'snapshot.json.zst');
    await expect(exportTrace(db, before, 1)).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
    await expect(traceStep(db, { operationId, stepIndex: 3 }, bucket)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    await expect(publication(db, { operationId, version: 3 }, bucket)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });
  it('requires the publication even when the operation already names the first export', async () => {
    const { publication: head } = publish();
    const op = await readOperation();
    lookup.mockResolvedValue({ items: [] });
    expect((await archiveSummaries(db, [operationId])).has(operationId)).toBe(false);
    await expect(exportTrace(db, op, 2)).rejects.toThrow();
    for (const state of ['recording', 'pending', 'incomplete', 'expired', 'revoked', 'ready']) {
      lookup.mockResolvedValue({ items: [{ ...head, state, exportKey: op.traceS3Key }] });
      expect((await archiveSummaries(db, [operationId])).get(operationId)?.exported).toBe(
        state === 'ready',
      );
    }
    await expect(exportTrace(db, op, 2)).resolves.toBe(op.traceS3Key);
  });
  it('distinguishes a phase export from an unpublished or incomplete recording', async () => {
    const { publication: head } = publish();
    for (const state of ['recording', 'pending', 'incomplete', 'expired', 'revoked']) {
      for (const exportKey of [head.exportKey, '', 'foreign']) {
        lookup.mockResolvedValue({ items: [{ ...head, state, exportKey }] });
        const trace = (await archiveSummaries(db, [operationId])).get(operationId);
        expect(trace?.exported).toBe(exportKey === head.exportKey && state === 'recording');
        expect(trace?.state).toBe(state === 'revoked' ? 'expired' : state);
      }
    }
    expect(bucket.getFileByteArray).not.toHaveBeenCalled();
  });
  it('reads only the selected leaves, backlinks and segments after an 816-step reset', async () => {
    publish(816);
    const { step, comparison } = await traceStep(
      db,
      { operationId, stepIndex: 815, compareTo: 499 },
      bucket,
    );
    expect(step.contextEngine?.output).toMatchObject([{ content: 'hello 816' }]);
    expect(comparison?.contextEngine?.output).toMatchObject([{ content: 'hello 500' }]);
    expect(bucket.getFileByteArray.mock.calls.length).toBeLessThanOrEqual(7);
  });
  it.each(['wrongId', 'expired', 'foreignSegment', 'privateField', 'badParent'])(
    'rejects %s',
    async (key) => {
      const n = key === 'badParent' ? 129 : 2;
      publish(n, { [key]: true });
      await expect(traceStep(db, { operationId, stepIndex: n - 1 }, bucket)).rejects.toThrow();
    },
  );
  it('distinguishes transient errors from a corrupt or missing segment without rewriting the manifest', async () => {
    const { last } = publish();
    const before = await readOperation();
    bucket.getFileByteArray.mockRejectedValueOnce(new Error('transient'));
    await expect(traceStep(db, { operationId, stepIndex: 2 }, bucket)).rejects.toThrow('transient');
    damaged(last);
    await expect(traceStep(db, { operationId, stepIndex: 2 }, bucket)).rejects.toMatchObject({
      code: 'PRECONDITION_FAILED',
    });
    expect(await readOperation()).toEqual(before);
  });
  it('denies a revoked policy, owner, namespace or retention before storage I/O', async () => {
    const { publication: head } = publish();
    for (const overrides of [
      { tracePolicy: 'off' },
      { traceRef: root + 'other/' },
      { accessRevoked: true },
      { deploymentId: 'other' },
      { agentShare: {} },
    ]) {
      await db
        .update(agentOperations)
        .set({ metadata: { loop: { ...loop, ...overrides } } })
        .where(eq(agentOperations.id, operationId));
      await expect(traceStep(db, { operationId, stepIndex: 0 }, bucket)).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
    }
    await db
      .update(agentOperations)
      .set({ metadata: { loop } })
      .where(eq(agentOperations.id, operationId));
    lookup.mockResolvedValue({ items: [{ ...head, expiresAtMs: 1n }] });
    await expect(publication(db, { operationId, version: 1 }, bucket)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    expect(bucket.getFileByteArray).not.toHaveBeenCalled();
  });
  it('rechecks access after I/O, even on a frozen version', async () => {
    const { publication: head } = publish();
    lookup.mockResolvedValueOnce({ items: [head] }).mockResolvedValue({ items: [] });
    await expect(
      traceStep(db, { operationId, version: 1, stepIndex: 2 }, bucket),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(bucket.getFileByteArray).toHaveBeenCalled();
  });
});
