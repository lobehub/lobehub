import type { ExecutionSnapshot, ISnapshotStore } from '@lobechat/agent-tracing';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { type AppendStepParams, OperationTraceRecorder } from './OperationTraceRecorder';

const OPERATION_ID = 'op_1';

const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
};

const stepParams = (stepIndex: number): AppendStepParams => ({
  afterStepSignalEvents: [],
  agentState: { messages: [] },
  beforeStepSignalEvents: [],
  externalRetryCount: 0,
  presentation: { executionTimeMs: 1, stepType: 'call_llm', thinking: false } as any,
  startedAt: 0,
  stepIndex,
  stepResult: { events: [], newState: { messages: [] } },
});

const stepWithContent = (stepIndex: number, bytes: number): AppendStepParams => {
  const params = stepParams(stepIndex);
  return {
    ...params,
    presentation: { ...params.presentation, content: 'x'.repeat(bytes) } as any,
  };
};

/** A store with S3 head/chunk semantics: the encoded head is authoritative. */
const createSealingStore = () => {
  const heads = new Map<string, any>();
  const chunkObjects = new Map<string, any>();
  const snapshots: ExecutionSnapshot[] = [];
  let uploadedBytes = 0;

  const store = {
    loadPartial: vi.fn(async (operationId: string) => {
      const head = heads.get(operationId);
      if (!head) return null;
      const steps: any[] = [];
      for (const chunk of head.chunks ?? []) {
        steps.push(...structuredClone(chunkObjects.get(`${operationId}/${chunk.id}`).steps));
      }
      steps.push(...structuredClone(head.steps ?? []));
      return { ...structuredClone(head), steps };
    }),
    removePartial: vi.fn(
      async (operationId: string, chunks?: Array<{ id: string; steps: number }>) => {
        const refs = chunks ?? heads.get(operationId)?.chunks ?? [];
        heads.delete(operationId);
        for (const ref of refs) chunkObjects.delete(`${operationId}/${ref.id}`);
      },
    ),
    save: vi.fn(async (snapshot: ExecutionSnapshot) => {
      snapshots.push(structuredClone(snapshot));
    }),
    savePartial: vi.fn(
      async (
        operationId: string,
        partial: Partial<ExecutionSnapshot>,
        options?: { encoded?: Uint8Array; sealed?: boolean; signal?: AbortSignal },
      ) => {
        uploadedBytes += options?.encoded?.byteLength ?? Buffer.byteLength(JSON.stringify(partial));
        heads.set(
          operationId,
          options?.encoded
            ? JSON.parse(Buffer.from(options.encoded).toString('utf8'))
            : structuredClone(partial),
        );
      },
    ),
    savePartialChunk: vi.fn(
      async (
        operationId: string,
        chunkId: string,
        encoded: Uint8Array,
        _options?: { signal?: AbortSignal },
      ) => {
        uploadedBytes += encoded.byteLength;
        chunkObjects.set(
          `${operationId}/${chunkId}`,
          JSON.parse(Buffer.from(encoded).toString('utf8')),
        );
      },
    ),
  };

  return {
    chunkObjects,
    heads,
    snapshots,
    store,
    uploadedBytes: () => uploadedBytes,
  };
};

const createStore = () => {
  const store = {
    loadPartial: vi.fn<(operationId: string) => Promise<Partial<ExecutionSnapshot> | null>>(
      async () => null,
    ),
    removePartial: vi.fn<(operationId: string) => Promise<void>>(async () => {}),
    save: vi.fn<(snapshot: ExecutionSnapshot) => Promise<void>>(async () => {}),
    savePartial: vi.fn<
      (
        operationId: string,
        partial: Partial<ExecutionSnapshot>,
        options?: { signal?: AbortSignal },
      ) => Promise<void>
    >(async () => {}),
  };
  return store as typeof store & ISnapshotStore;
};

describe('OperationTraceRecorder partial accumulation', () => {
  let store: ReturnType<typeof createStore>;
  let recorder: OperationTraceRecorder;

  beforeEach(() => {
    store = createStore();
    recorder = new OperationTraceRecorder(store);
  });

  it('reads the stored partial once for a run of steps', async () => {
    await recorder.appendStep(OPERATION_ID, stepParams(0));
    await recorder.appendStep(OPERATION_ID, stepParams(1));
    await recorder.appendStep(OPERATION_ID, stepParams(2));
    await recorder.flushPartial();

    expect(store.loadPartial).toHaveBeenCalledTimes(1);
    expect(store.savePartial.mock.calls.at(-1)?.[1].steps).toHaveLength(3);
  });

  it('returns from the step without waiting for the upload', async () => {
    const upload = deferred();
    let uploaded = false;
    store.savePartial.mockImplementation(async () => {
      await upload.promise;
      uploaded = true;
    });

    await recorder.appendStep(OPERATION_ID, stepParams(0));
    expect(uploaded).toBe(false);

    upload.resolve();
    await recorder.flushPartial();
    expect(uploaded).toBe(true);
  });

  it('collapses steps appended during an upload into a single follow-up upload', async () => {
    const first = deferred();
    store.savePartial.mockImplementationOnce(async () => {
      await first.promise;
    });

    await recorder.appendStep(OPERATION_ID, stepParams(0));
    await recorder.appendStep(OPERATION_ID, stepParams(1));
    await recorder.appendStep(OPERATION_ID, stepParams(2));

    first.resolve();
    await recorder.flushPartial();

    // One upload for step 0, one for the three that landed while it ran.
    expect(store.savePartial).toHaveBeenCalledTimes(2);
    expect(store.savePartial.mock.calls.at(-1)?.[1].steps).toHaveLength(3);
  });

  it.each(['waiting_for_human', 'waiting_for_async_tool'] as const)(
    'keeps readable snapshots and the full trajectory across repeated %s resumes',
    async (completionReason) => {
      let partial: Partial<ExecutionSnapshot> | null = null;
      const snapshots: ExecutionSnapshot[] = [];
      store.loadPartial.mockImplementation(async () => structuredClone(partial));
      store.savePartial.mockImplementation(async (_id, value) => {
        partial = structuredClone(value);
      });
      store.removePartial.mockImplementation(async () => {
        partial = null;
      });
      store.save.mockImplementation(async (value) => {
        snapshots.push(structuredClone(value));
      });

      await recorder.appendStep(OPERATION_ID, stepParams(0));
      await recorder.finalize(OPERATION_ID, { completionReason, state: {} });
      expect(snapshots.at(-1)).toMatchObject({
        completionReason,
        steps: [{ stepIndex: 0 }],
      });

      const resumedRecorder = new OperationTraceRecorder(store);
      await resumedRecorder.appendStep(OPERATION_ID, stepParams(1));
      await resumedRecorder.finalize(OPERATION_ID, { completionReason, state: {} });

      const finalRecorder = new OperationTraceRecorder(store);
      await finalRecorder.appendStep(OPERATION_ID, stepParams(2));
      await finalRecorder.finalize(OPERATION_ID, { completionReason: 'done', state: {} });

      expect(snapshots.map((value) => value.steps.map((step) => step.stepIndex))).toEqual([
        [0],
        [0, 1],
        [0, 1, 2],
      ]);
      expect(snapshots.at(-1)?.totalSteps).toBe(3);
      expect(partial).toBeNull();
      expect(store.removePartial).toHaveBeenCalledTimes(1);
    },
  );

  it('finalizes from memory and deletes the partial after the final snapshot', async () => {
    await recorder.appendStep(OPERATION_ID, stepParams(0));
    await recorder.finalize(OPERATION_ID, { completionReason: 'done', state: {} });

    expect(store.loadPartial).toHaveBeenCalledTimes(1);
    expect(store.save).toHaveBeenCalledTimes(1);
    expect(store.save.mock.calls[0][0].steps).toHaveLength(1);
    expect(store.removePartial).toHaveBeenCalledTimes(1);
    expect(store.save.mock.invocationCallOrder[0]).toBeLessThan(
      store.removePartial.mock.invocationCallOrder[0],
    );
  });

  it('does not upload steps after the operation lock is lost', async () => {
    const first = deferred();
    store.savePartial.mockImplementationOnce(async () => {
      await first.promise;
    });

    await recorder.appendStep(OPERATION_ID, stepParams(0));
    await recorder.appendStep(OPERATION_ID, stepParams(1));
    recorder.discardPartial();

    first.resolve();
    await recorder.flushPartial();

    expect(store.savePartial).toHaveBeenCalledTimes(1);
  });

  it('aborts the upload in flight when the operation is handed over', async () => {
    const upload = deferred();
    let seenSignal: AbortSignal | undefined;
    store.savePartial.mockImplementation(async (_id, _partial, options) => {
      seenSignal = options?.signal;
      await upload.promise;
    });

    await recorder.appendStep(OPERATION_ID, stepParams(0));
    expect(seenSignal?.aborted).toBe(false);

    recorder.discardPartial();

    // The upload already on the wire is cancelled, so it cannot land on top of
    // the partial the new owner is writing.
    expect(seenSignal?.aborted).toBe(true);

    upload.resolve();
    await recorder.flushPartial();
    expect(store.savePartial).toHaveBeenCalledTimes(1);
  });

  describe('encoded uploads', () => {
    const decode = (call: unknown[] | undefined) =>
      JSON.parse(Buffer.from((call?.[2] as { encoded: Uint8Array }).encoded).toString('utf8'));

    const withContent = (stepIndex: number, content: unknown): AppendStepParams => {
      const params = stepParams(stepIndex);
      return { ...params, presentation: { ...params.presentation, content } as any };
    };

    it('uploads JSON equal to the accumulated partial, header included', async () => {
      store.loadPartial.mockResolvedValue({
        model: 'm',
        provider: 'p',
        startedAt: 1,
        steps: [{ stepIndex: 0 } as any],
      });

      await recorder.appendStep(OPERATION_ID, stepParams(1));
      await recorder.flushPartial();
      await recorder.appendStep(OPERATION_ID, stepParams(2));
      await recorder.flushPartial();

      const [, partial] = store.savePartial.mock.calls.at(-1)!;
      expect(decode(store.savePartial.mock.calls.at(-1))).toEqual(structuredClone(partial));
      expect(decode(store.savePartial.mock.calls.at(-1))).toMatchObject({
        model: 'm',
        provider: 'p',
        startedAt: 1,
        steps: [{ stepIndex: 0 }, { stepIndex: 1 }, { stepIndex: 2 }],
      });
    });

    it('serializes each step once across uploads instead of the whole partial every step', async () => {
      const toJSON = vi.fn(() => 'first step content');

      await recorder.appendStep(OPERATION_ID, withContent(0, { toJSON }));
      await recorder.flushPartial();
      await recorder.appendStep(OPERATION_ID, stepParams(1));
      await recorder.flushPartial();
      await recorder.appendStep(OPERATION_ID, stepParams(2));
      await recorder.flushPartial();

      expect(store.savePartial).toHaveBeenCalledTimes(3);
      expect(toJSON).toHaveBeenCalledTimes(1);
      expect(decode(store.savePartial.mock.calls.at(-1)).steps).toMatchObject([
        { content: 'first step content', stepIndex: 0 },
        { stepIndex: 1 },
        { stepIndex: 2 },
      ]);
    });

    it('re-encodes steps that a failed finalize edited', async () => {
      store.save.mockRejectedValueOnce(new Error('s3 down'));

      await recorder.appendStep(OPERATION_ID, stepParams(0));
      await recorder.finalize(OPERATION_ID, {
        appendEventsToLastStep: [{ type: 'signal' }],
        completionReason: 'done',
        state: {},
      });
      await recorder.appendStep(OPERATION_ID, stepParams(1));
      await recorder.flushPartial();

      expect(decode(store.savePartial.mock.calls.at(-1)).steps[0].events).toEqual([
        { type: 'signal' },
      ]);
    });
  });

  describe('chunk sealing', () => {
    const appendBigSteps = async (
      target: OperationTraceRecorder,
      from: number,
      toExclusive: number,
      bytes = 100 * 1024,
    ) => {
      for (let i = from; i < toExclusive; i++) {
        await target.appendStep(OPERATION_ID, stepWithContent(i, bytes));
        await target.flushPartial();
      }
    };

    it('seals all but the last step at the threshold and heads only the tail', async () => {
      const sealing = createSealingStore();
      const sealingRecorder = new OperationTraceRecorder(
        sealing.store as unknown as ISnapshotStore,
      );

      await appendBigSteps(sealingRecorder, 0, 6);

      expect(sealing.store.savePartialChunk).toHaveBeenCalledTimes(1);
      const head = sealing.heads.get(OPERATION_ID);
      expect(head.steps.map((s: any) => s.stepIndex)).toEqual([5]);
      expect(head.chunks).toHaveLength(1);
      expect(head.chunks[0]).toMatchObject({ steps: 5 });
      expect(head.chunks[0].id).toMatch(/^\d+-\d+-.+$/);

      const chunk = sealing.chunkObjects.get(`${OPERATION_ID}/${head.chunks[0].id}`);
      expect(chunk.steps.map((s: any) => s.stepIndex)).toEqual([0, 1, 2, 3, 4]);

      const loaded = await sealing.store.loadPartial(OPERATION_ID);
      expect(loaded?.steps.map((s: any) => s.stepIndex)).toEqual([0, 1, 2, 3, 4, 5]);
    });

    it('uploads linearly over 40 large steps instead of the whole partial each time', async () => {
      const sealing = createSealingStore();
      const sealingRecorder = new OperationTraceRecorder(
        sealing.store as unknown as ISnapshotStore,
      );

      await appendBigSteps(sealingRecorder, 0, 40, 200 * 1024);

      const loaded = await sealing.store.loadPartial(OPERATION_ID);
      const traceBytes = Buffer.byteLength(JSON.stringify(loaded?.steps));
      // Re-uploading the whole partial per step would be ~20x the trace size.
      expect(sealing.uploadedBytes()).toBeLessThan(traceBytes * 3);
      expect(loaded?.steps).toHaveLength(40);
    });

    it('a new recorder loads the sealed steps, continues, and finalizes each step once', async () => {
      const sealing = createSealingStore();
      const first = new OperationTraceRecorder(sealing.store as unknown as ISnapshotStore);
      await appendBigSteps(first, 0, 6);
      const sealedChunks = sealing.heads.get(OPERATION_ID).chunks;

      const resumed = new OperationTraceRecorder(sealing.store as unknown as ISnapshotStore);
      await appendBigSteps(resumed, 6, 7, 1024);

      // Sealed steps are not uploaded again: the head still holds only the tail.
      const head = sealing.heads.get(OPERATION_ID);
      expect(head.chunks).toEqual(sealedChunks);
      expect(head.steps.map((s: any) => s.stepIndex)).toEqual([5, 6]);
      expect(sealing.store.savePartialChunk).toHaveBeenCalledTimes(1);

      await resumed.finalize(OPERATION_ID, { completionReason: 'done', state: {} });

      const snapshot = sealing.snapshots.at(-1)!;
      expect(snapshot.steps.map((s) => s.stepIndex)).toEqual([0, 1, 2, 3, 4, 5, 6]);
      expect(snapshot.totalSteps).toBe(7);
      expect(sealing.store.removePartial).toHaveBeenCalledWith(OPERATION_ID, sealedChunks);
      expect(sealing.heads.size).toBe(0);
      expect(sealing.chunkObjects.size).toBe(0);
    });

    it('keeps the steps in the head when the chunk upload fails', async () => {
      const sealing = createSealingStore();
      sealing.store.savePartialChunk.mockRejectedValueOnce(new Error('network down'));
      const sealingRecorder = new OperationTraceRecorder(
        sealing.store as unknown as ISnapshotStore,
      );

      await appendBigSteps(sealingRecorder, 0, 6);

      const head = sealing.heads.get(OPERATION_ID);
      expect(head.chunks).toBeUndefined();
      expect(head.steps.map((s: any) => s.stepIndex)).toEqual([0, 1, 2, 3, 4, 5]);
      expect(sealing.chunkObjects.size).toBe(0);

      // The next seal attempt succeeds and moves those steps into a chunk.
      await appendBigSteps(sealingRecorder, 6, 7);
      const resealed = sealing.heads.get(OPERATION_ID);
      expect(resealed.chunks).toMatchObject([{ steps: 6 }]);
      expect(resealed.steps.map((s: any) => s.stepIndex)).toEqual([6]);
    });

    it('discardPartial aborts a chunk upload and no head references it', async () => {
      const sealing = createSealingStore();
      const gate = deferred();
      let seenSignal: AbortSignal | undefined;
      sealing.store.savePartialChunk.mockImplementation(
        async (_id, _chunkId, _encoded, options) => {
          seenSignal = options?.signal;
          await gate.promise;
        },
      );
      const sealingRecorder = new OperationTraceRecorder(
        sealing.store as unknown as ISnapshotStore,
      );

      await appendBigSteps(sealingRecorder, 0, 5);
      // The sixth step puts the unsealed steps over the threshold; its chunk
      // upload stays in flight behind the gate.
      await sealingRecorder.appendStep(OPERATION_ID, stepWithContent(5, 100 * 1024));
      expect(seenSignal?.aborted).toBe(false);

      sealingRecorder.discardPartial();
      expect(seenSignal?.aborted).toBe(true);

      gate.resolve();
      await sealingRecorder.flushPartial();

      const head = sealing.heads.get(OPERATION_ID);
      expect(head.chunks).toBeUndefined();
      expect(head.steps.map((s: any) => s.stepIndex)).toEqual([0, 1, 2, 3, 4]);
      expect(sealing.store.savePartial).toHaveBeenCalledTimes(5);
    });

    it('keeps whole-partial writes for a store without chunk support', async () => {
      await appendBigSteps(recorder, 0, 6);

      expect((store as any).savePartialChunk).toBeUndefined();
      const encodedCall = store.savePartial.mock.calls.at(-1)!;
      expect(encodedCall[1].steps).toHaveLength(6);
      const encoded = (encodedCall[2] as { encoded: Uint8Array }).encoded;
      expect(JSON.parse(Buffer.from(encoded).toString('utf8')).steps).toHaveLength(6);
    });
  });

  it('is a no-op without a store', async () => {
    const disabled = new OperationTraceRecorder(null);
    await disabled.appendStep(OPERATION_ID, stepParams(0));
    await expect(disabled.flushPartial()).resolves.toBeUndefined();
  });
});
