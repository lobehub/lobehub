import { zstdDecompressSync } from 'node:zlib';

import { Code } from '@connectrpc/connect';
import { analyzeAgentSignal } from '@lobechat/agent-tracing';
import { and, eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';

import { agentLoopOutbox as jobs, agentOperations } from '@/database/schemas';

import {
  batch,
  bucket,
  db,
  deployment,
  drain,
  identity,
  loop,
  makeStep,
  memory,
  objects,
  operationId,
  readOperation,
  seal,
  sealTrace,
  setupArchive,
} from './archive.testHelper';
import { encodeBatch } from './codec';
import { exportTrace } from './export';
import { traceStep } from './read';
import { appendTrace, publishTerminalSignals } from './store';

setupArchive();

describe('Agent Signal in immutable trace versions', () => {
  it('only accepts an opted-in pair of worker sources for the exact topic, step and timestamps', async () => {
    const sample = (phase: 'before' | 'after') => {
      const sourceId = operationId + ':' + phase + ':0';
      return {
        type: 'agent_signal.source',
        timestamp: phase === 'before' ? 100 : 142,
        data: {
          chainId: 'chain:' + sourceId,
          rootSourceId: sourceId,
          sourceId,
          sourceType: 'runtime.' + phase + '_step',
          scopeKey: 'topic:tpc_a',
        },
      };
    };
    const pair = [sample('before'), { type: 'stream_end' }, sample('after')];
    const build = (steps: unknown[]) => {
      const value = batch(1);
      Object.assign(value.steps[0], makeStep(1, { events: steps }));
      return value;
    };
    const verify = (steps: unknown[], topicId = 'tpc_a') =>
      encodeBatch(build(steps), 'tenant', topicId);
    expect(verify(pair).entries).toHaveLength(1);
    expect(() => verify(pair, 'tpc_b')).toThrow();
    expect(() => verify([pair[0], pair[1]])).toThrow();
    expect(() => verify([{ ...pair[0], timestamp: 101 }, pair[2]])).toThrow();
    expect(() => verify([pair[0], terminal[0], pair[2]])).toThrow();
    expect(() => verify([pair[0], terminal[2], pair[2]])).toThrow();
    expect(() => verify([pair[0], pair[2], pair[2]])).toThrow();
    await expect(appendTrace(db, deployment, bucket, build(pair))).rejects.toMatchObject({
      code: Code.InvalidArgument,
    });
  });

  const terminal = [
    {
      type: 'agent_signal.source' as const,
      timestamp: 345,
      data: { sourceType: 'agent.execution.completed', sourceId: operationId + ':complete:done' },
    },
    {
      type: 'agent_signal.signal' as const,
      timestamp: 346,
      data: { signalId: 's1', sourceId: operationId + ':complete:done' },
    },
    {
      type: 'agent_signal.action' as const,
      timestamp: 347,
      data: { signalId: 's1', actionId: 'a1' },
    },
    {
      type: 'agent_signal.result' as const,
      timestamp: 348,
      data: { actionId: 'a1', status: 'succeeded' },
    },
  ];
  const complete = (seq = 3) =>
    publishTerminalSignals(db, deployment, bucket, {
      ...identity,
      expectedSeq: BigInt(seq),
      completionEvents: terminal,
    });
  const enableSignals = () =>
    db
      .update(agentOperations)
      .set({ metadata: { loop: { ...loop, agentSignals: true } } })
      .where(eq(agentOperations.id, operationId));

  it.each(['first', 'last'])(
    'records terminal Agent Signal events %s without changing producer bytes or older revisions',
    async (order) => {
      await enableSignals();
      if (order === 'first') await complete();
      const steps = batch(1, 2, 3);
      const existing = [{ type: 'stream_end' }];
      Object.assign(steps.steps[2], makeStep(3, { events: existing }));
      await appendTrace(db, deployment, bucket, steps);
      const sealed = await sealTrace(db, deployment, seal);
      const old = await exportTrace(db, await readOperation(), bucket);
      const published = await complete();
      expect((await complete()).version).toBe(published.version);
      expect((await appendTrace(db, deployment, bucket, steps)).version).toBe(published.version);
      expect((await sealTrace(db, deployment, seal)).version).toBe(published.version);
      const query = { operationId, stepIndex: 2 };
      const { step, comparison } = await traceStep(db, { ...query, compareTo: 0 }, bucket);
      expect(step.events).toEqual([...existing, ...terminal]);
      expect(comparison?.events).toBeUndefined();
      const key = await exportTrace(db, await readOperation(), bucket);
      const file = JSON.parse(zstdDecompressSync(memory.get(key)!).toString());
      expect(file.steps[2].events).toEqual(step.events);
      const analysis = analyzeAgentSignal(file);
      expect(analysis.sources.map((entry) => entry.sourceType)).toEqual([
        'agent.execution.completed',
      ]);
      expect(analysis.steps[2]).toMatchObject({
        sourceCount: 1,
        signalCount: 1,
        actionCount: 1,
        resultCount: 1,
      });
      if (order === 'last') {
        expect(key).not.toEqual(old);
        expect(
          (await traceStep(db, { ...query, version: Number(sealed.version) }, bucket)).step.events,
        ).toEqual(existing);
        expect(JSON.parse(zstdDecompressSync(memory.get(old)!).toString()).steps[2].events).toEqual(
          existing,
        );
      }
    },
  );

  it('refuses terminal Agent Signal events without admission or outside the committed range', async () => {
    await expect(complete()).rejects.toMatchObject({ code: Code.PermissionDenied });
    await enableSignals();
    await expect(complete(1)).rejects.toMatchObject({ code: Code.FailedPrecondition });
    expect(memory.size).toBe(0);
  });

  it.each(['published', 'overdue'])(
    'waits only for a pending signal before automatic export (%s)',
    async (mode) => {
      await enableSignals();
      await db.insert(jobs).values({
        deploymentId: deployment.LOOP_DEPLOYMENT_ID,
        turnId: operationId,
        kind: 'signal',
        eventId: 'wait:' + operationId,
        generation: 1,
        acceptedSeq: 1,
      });
      await appendTrace(db, deployment, bucket, batch(1, 2, 3));
      await sealTrace(db, deployment, seal);
      await drain();
      expect(objects.uploadStream).not.toHaveBeenCalled();
      expect((await traceStep(db, { operationId, stepIndex: 2 }, bucket)).step.stepIndex).toBe(2);
      if (mode === 'published') {
        await complete();
        await db
          .update(jobs)
          .set({ ackAt: new Date() })
          .where(and(eq(jobs.turnId, operationId), eq(jobs.kind, 'signal')));
      } else {
        await db
          .update(agentOperations)
          .set({ completedAt: new Date(Date.now() - 180_000) })
          .where(eq(agentOperations.id, operationId));
        await db
          .update(jobs)
          .set({ nextAt: new Date(1) })
          .where(and(eq(jobs.turnId, operationId), eq(jobs.kind, 'archive')));
      }
      await drain();
      expect(objects.uploadStream).toHaveBeenCalledTimes(1);
      expect((await readOperation()).traceS3Key).toBeTruthy();
    },
  );
});
