// @vitest-environment node
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import { agentOperations, asyncTasks, users } from '../../schemas';
import { confirmGrants, grantReceipts, startInput } from '../agentTurn/authorization';
import { acceptInput, commands, commandWindow, linkSuccessor } from '../agentTurn/commands';
import { acknowledgeBatch, readDelegated } from '../agentTurn/delegate';
import { readDrafts, retireDrafts, saveDrafts } from '../agentTurn/drafts';
import {
  completeRequest,
  hasDispatch,
  modelRequests,
  requestTask,
} from '../agentTurn/modelRequests';
import { latestWait, releaseWait, waitDigest, waitRecord } from '../agentTurn/waits';

const db = await getTestDB();
const turnId = 'op-db-turn';
const owner = { userId: 'u-db-turn' };
const loop = { phase: 'dispatched', attemptId: 'first', epoch: 4, acceptedSeq: 7 };
beforeEach(async () => {
  await db.insert(users).values({ id: owner.userId });
  await db
    .insert(agentOperations)
    .values({ ...owner, id: turnId, status: 'idle', metadata: { loop } });
});
afterEach(async () => {
  await db.delete(agentOperations).where(eq(agentOperations.id, turnId));
  await db.delete(users).where(eq(users.id, owner.userId));
});

describe('turn inputs and grants', () => {
  const first = {
    turnId,
    commandId: 'send',
    scopeKey: 'user:' + owner.userId,
    seq: 1,
    digest: 'd1',
    command: '',
    kind: 'start',
  };
  it('reserves a client command once across turns and scopes short replay windows by turn', async () => {
    await expect(acceptInput(db, owner, { ...first, scopeKey: 'user:other' })).rejects.toThrow(
      'scope',
    );
    await expect(acceptInput(db, owner, { ...first, commandId: 'x'.repeat(513) })).rejects.toThrow(
      'scope',
    );
    const [start] = await acceptInput(db, owner, first);
    expect(await acceptInput(db, owner, { ...first, turnId: 'op-next' })).toEqual([]);
    const [follow] = await acceptInput(db, owner, {
      ...first,
      commandId: 'follow',
      seq: 2,
      kind: 'queue',
    });
    await acceptInput(db, owner, { ...first, commandId: 'another', turnId: 'op-next' });
    expect(
      await db.select({ id: asyncTasks.id }).from(asyncTasks).where(startInput(turnId)),
    ).toEqual([start]);
    expect(
      await db
        .select({ id: commands.id })
        .from(commands)
        .where(commandWindow(turnId, 1, 2))
        .orderBy(commands.seq),
    ).toEqual([start, follow]);
    expect(commandWindow(turnId, 1, 65)).toBeUndefined();
    expect(commandWindow(turnId, 3, 2)).toBeUndefined();
    await linkSuccessor(db, follow.id, 'op-next');
    await expect(linkSuccessor(db, follow.id, 'op-third')).rejects.toThrow('consumed');
    expect(
      await db
        .select()
        .from(commands)
        .where(commandWindow(turnId, 2, 2)),
    ).toMatchObject([{ successorTurnId: 'op-next' }]);
  });
  it('binds a grant to an existing operation and refuses a second write with the same revision', async () => {
    const value = {
      anchor: 1,
      revision: 'r1',
      policyVersion: 'p1',
      changes: [{ source: 'tool', op: 'add', key: 'skill', version: 'v1' } as const],
    };
    await expect(confirmGrants(db, 'missing', value)).rejects.toThrow('Operation missing');
    await confirmGrants(db, turnId, value);
    await expect(confirmGrants(db, turnId, { ...value, changes: [] })).rejects.toThrow();
    expect(
      await db.select().from(grantReceipts).where(eq(grantReceipts.turnId, turnId)),
    ).toMatchObject([value]);
  });
  it('reconciles overlapping device batches by event identity within the original turn', async () => {
    const events = [1, 2, 3].map((sourceSeq) => ({
      sourceSeq,
      eventKey: 'e' + sourceSeq,
      digest: 'd' + sourceSeq,
    }));
    await acknowledgeBatch(db, { ...owner, id: turnId }, events.slice(0, 2));
    const retry = events.slice(1);
    expect(await readDelegated(db, turnId, retry)).toEqual([{ seq: 2, key: 'e2', digest: 'd2' }]);
    expect(await readDelegated(db, 'other', retry)).toEqual([]);
  });
});

describe('one model request per provider attempt', () => {
  const first = {
    turnId,
    attemptId: loop.attemptId,
    epoch: loop.epoch,
    requestKey: 'request-1',
    model: 'test',
    provider: 'local',
    digest: 'd1',
    iterationNo: 1,
    status: 'dispatched' as const,
  };
  const keys = { turnId, attemptId: first.attemptId, epoch: BigInt(first.epoch) };
  const done = {
    status: 'completed' as const,
    disposition: 'sent' as const,
    usage: { totalInputTokens: 7, totalOutputTokens: 4, totalTokens: 11, cost: 0.5 },
    upstreamId: 'request-p',
  };
  const read = async () =>
    (await db.select().from(agentOperations).where(eq(agentOperations.id, turnId)))[0];
  it('counts only the first accepted receipt and removes transient drafts on commit', async () => {
    await db.insert(asyncTasks).values(requestTask(owner, first));
    const [saved] = await db
      .select({ metadata: asyncTasks.metadata })
      .from(asyncTasks)
      .where(eq(asyncTasks.inferenceId, turnId));
    expect(saved.metadata).toMatchObject({ attemptId: first.attemptId, iterationNo: 1 });
    expect(await hasDispatch(db, turnId, first.requestKey)).toBe(true);
    expect(await hasDispatch(db, 'another', first.requestKey)).toBe(false);
    const draft = { attemptId: first.attemptId, wire: 'draft-1' };
    await expect(saveDrafts(db, turnId, [draft])).rejects.toThrow('Missing');
    expect(await completeRequest(db, { ...keys, epoch: 3n }, done)).toEqual([]);
    expect(await completeRequest(db, keys, done)).toEqual([{ acceptedSeq: 7 }]);
    expect(await completeRequest(db, keys, done)).toEqual([]);
    expect(await read()).toMatchObject({
      stepCount: 1,
      totalInputTokens: 7,
      totalOutputTokens: 4,
      totalTokens: 11,
    });
    await db.insert(asyncTasks).values(
      requestTask(owner, {
        ...first,
        attemptId: 'second',
        requestKey: 'request-2',
        iterationNo: 2,
        status: 'completed',
      }),
    );
    const drafts = [draft, { attemptId: 'second', wire: 'draft-2' }];
    await saveDrafts(db, turnId, drafts);
    await saveDrafts(db, turnId, drafts);
    expect(await readDrafts(db, turnId)).toEqual([{ wire: 'draft-1' }, { wire: 'draft-2' }]);
    await retireDrafts(db, turnId);
    expect(await readDrafts(db, turnId)).toEqual([]);
    expect(
      await db.select().from(modelRequests).where(eq(modelRequests.upstreamId, done.upstreamId)),
    ).toMatchObject([done]);
  });
  it('retains a late receipt for reconciliation without advancing the new owner', async () => {
    await db.insert(asyncTasks).values(requestTask(owner, first));
    await db
      .update(agentOperations)
      .set({ metadata: { loop: { ...loop, epoch: 5 } } })
      .where(eq(agentOperations.id, turnId));
    expect(await completeRequest(db, keys, done)).toEqual([]);
    expect(
      await db.select().from(modelRequests).where(eq(modelRequests.turnId, turnId)),
    ).toMatchObject([done]);
    expect(await read()).toMatchObject({
      stepCount: null,
      totalTokens: null,
      metadata: { loop: { epoch: 5 } },
    });
  });
  it('keeps the wait boundary through a wake and discards its payload after finalization', async () => {
    const wait = {
      turnId,
      deploymentId: 'local',
      epoch: 4,
      seenSeq: 7,
      deadline: new Date(),
      parkId: 'park1',
      digest: 'digest',
      waitFor: ['answer'],
      parkedView: null,
      recovery: 'sealed',
    };
    const task = waitRecord(owner, wait);
    await db.insert(asyncTasks).values(task);
    await releaseWait(db, turnId);
    expect(await latestWait(db, turnId)).toBe('sealed');
    await releaseWait(db, turnId, true);
    expect(await latestWait(db, turnId)).toBeUndefined();
    expect(await waitDigest(db, turnId, wait.parkId)).toBe(wait.digest);
    const [final] = await db.select().from(asyncTasks).where(eq(asyncTasks.id, task.id));
    expect(final.metadata).toEqual({ epoch: 4, seenSeq: 7, digest: wait.digest });
  });
});
