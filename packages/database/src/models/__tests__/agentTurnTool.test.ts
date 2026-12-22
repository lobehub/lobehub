// @vitest-environment node
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../core/getTestDB';
import {
  agentInterventionResolutions,
  agentInterventions,
  agentLoopOutbox,
  agentOperations,
  messages,
  topics,
  users,
} from '../../schemas';
import { requestReviews, resolveReview } from '../agentTurn/approvals';
import {
  changeInteraction,
  dueInteractions,
  hasPendingToolInput,
  interruptInteractions,
  putInteraction,
} from '../agentTurn/interactions';
import { bindExternalMessages, link, messageLinks } from '../agentTurn/messageLinks';
import { abortProxies, changeProxy, proxyRequests, startProxy } from '../agentTurn/proxyRequests';
import {
  builtinEvidence,
  changeTool,
  completeTool,
  expireTools,
  readTodoReceipt,
  registeredTools,
  registerTools,
  toolResults,
} from '../agentTurn/toolRequests';

const db = await getTestDB();
const turnId = 'op-db-tool';
const owner = { userId: 'u-db-tool' };
const loop = { phase: 'dispatched', attemptId: 'first', epoch: 4, acceptedSeq: 7 };
beforeEach(async () => {
  await db.insert(users).values({ id: owner.userId });
  await db
    .insert(agentOperations)
    .values({ ...owner, id: turnId, status: 'idle', metadata: { loop } });
});
afterEach(async () => {
  await db.delete(agentLoopOutbox).where(eq(agentLoopOutbox.deploymentId, 'db-tool-test'));
  await db.delete(agentOperations).where(eq(agentOperations.id, turnId));
  await db.delete(users).where(eq(users.id, owner.userId));
});

const operation = { ...owner, id: turnId };
function job(id: string) {
  return {
    id,
    dispatchId: 'dispatch-' + id,
    registrationId: 'batch',
    registrationDigest: 'd1',
    executor: 'adapter',
    originTurn: turnId,
    ownerTurn: turnId,
    proposal: 'private proposal',
    waitInTurn: true,
    status: 'pending' as const,
    version: 1,
    deadline: new Date(Date.now() + 60_000),
  };
}

describe('tool receipts across ownership changes', () => {
  it('fences reused dispatch IDs while preserving the origin on transfer', async () => {
    const request = job('action');
    const register = (id: string) =>
      db.transaction((tx) => registerTools(tx, owner, [{ ...request, id }]));
    const results = await Promise.all([register('a'), register('b')]);
    const [winner] = results.flat();
    expect(results.flat()).toHaveLength(1);
    const id = winner.id;
    expect(await registerTools(db, owner, [job('c'), job('c')])).toHaveLength(0);
    await changeTool(db, id, { ownerTurn: 'successor', status: 'claimed', version: 2 }, turnId);
    await expect(changeTool(db, id, { status: 'approved' }, turnId)).rejects.toThrow(
      'ownership changed',
    );
    expect(await db.select().from(registeredTools(turnId, 'batch'))).toMatchObject([
      { id, ownerTurn: 'successor', originTurn: turnId },
    ]);
    expect(await db.select().from(registeredTools('successor'))).toEqual([]);
    const activation = { name: 'read', id: 'a-skill' };
    const receipt = {
      actionId: id,
      dispatchId: request.dispatchId,
      acceptedSeq: 4,
      digest: 'r',
      receiptId: 'ref',
      receipt: 'sealed result',
      activation,
    };
    await expect(completeTool(db, { userId: 'foreign' }, receipt)).rejects.toThrow(
      'receipt conflict',
    );
    await expect(completeTool(db, owner, { ...receipt, dispatchId: 'foreign' })).rejects.toThrow(
      'receipt conflict',
    );
    await db.transaction(async (tx) => {
      await completeTool(tx, owner, receipt);
      await changeTool(tx, id, { status: 'completed' }, 'successor');
    });
    await expect(completeTool(db, owner, { ...receipt, receipt: 'different' })).rejects.toThrow(
      'receipt conflict',
    );
    expect(await builtinEvidence(db, owner, turnId, 'activation')).toEqual([
      { actionId: id, data: activation },
    ]);
    expect(await builtinEvidence(db, owner, 'successor', 'activation')).toEqual([]);
    expect(
      await builtinEvidence(db, { ...owner, workspaceId: 'foreign' }, turnId, 'activation'),
    ).toEqual([]);
    const [stored] = await db.select().from(toolResults).where(eq(toolResults.actionId, id));
    expect(stored.receipt).toBe('sealed result');
    expect(stored).not.toHaveProperty('activation');
  });

  it('scopes an approved todo receipt to the turn that actually executed it', async () => {
    const request = job('todo');
    const [entry] = await registerTools(db, owner, [{ ...request, todoCallStreak: 0 }]);
    expect(entry.todoCallStreak).toBe(0);
    await changeTool(db, entry.id, { ownerTurn: 'successor', status: 'claimed' }, turnId);
    const read = (id: string) => readTodoReceipt(db, owner, id, entry.key);
    expect(await read('successor')).toBeUndefined();
    await completeTool(db, owner, {
      actionId: entry.id,
      dispatchId: entry.dispatchId,
      receiptId: 'todo-result',
      receipt: 'private list',
      digest: 'digest',
      acceptedSeq: 1,
      todo: { callId: 'call' },
    });
    await changeTool(db, entry.id, { status: 'completed' }, 'successor');
    expect(await read('successor')).toEqual({
      actionId: entry.id,
      dispatchId: entry.dispatchId,
      receipt: 'private list',
    });
    expect(await read(turnId)).toBeUndefined();
    expect(await readTodoReceipt(db, { userId: 'other' }, 'successor', entry.key)).toBeUndefined();
    expect(
      await readTodoReceipt(db, { ...owner, workspaceId: 'foreign' }, 'successor', entry.key),
    ).toBeUndefined();
  });

  it('approves a single item, rolls back stale decisions and closes sibling reviews separately', async () => {
    const requests = [job('approve'), job('sibling')];
    await db.transaction(async (tx) => {
      await registerTools(tx, owner, requests);
      await requestReviews(
        tx,
        operation,
        requests.map((item) => ({
          actionId: item.id,
          apiName: 'lookup',
          callId: 'call-' + item.id,
          deadline: item.deadline,
          registrationDigest: item.registrationDigest,
          iterationNo: 2,
        })),
      );
    });
    const decide = (version: number) =>
      db.transaction(async (tx) => {
        if (
          !(await resolveReview(tx, operation, owner.userId, requests[0], {
            commandId: 'answer' + version,
            decision: 'approve',
            version,
          }))
        )
          throw new Error('stale review');
      });
    await expect(decide(2)).rejects.toThrow('stale review');
    await decide(1);
    expect(
      await db
        .select()
        .from(agentInterventionResolutions)
        .where(eq(agentInterventionResolutions.operationId, turnId)),
    ).toHaveLength(1);
    await changeTool(db, 'approve', { status: 'claimed' });
    expect(await expireTools(db, turnId, ['sibling'])).toEqual([]);
    expect(await expireTools(db, turnId, ['sibling'], true)).toMatchObject([
      { id: 'sibling', status: 'expired' },
    ]);
    expect(await expireTools(db, turnId)).toMatchObject([{ id: 'approve', status: 'unknown' }]);
    const reviews = await db
      .select()
      .from(agentInterventions)
      .where(eq(agentInterventions.operationId, turnId))
      .orderBy(agentInterventions.toolCallId);
    expect(reviews).toMatchObject([
      { stepIndex: 1, status: 'resolved' },
      { stepIndex: 1, status: 'timed_out' },
    ]);
    expect(JSON.stringify(reviews)).not.toContain('private proposal');
  });

  it.each(['mcp', 'code'] as const)(
    'counts only a live %s prompt on a claimed tool of the current owner and deployment',
    async (kind) => {
      const deploymentId = 'db-tool-test';
      const id = 'needs-input';
      const deadline = new Date(Date.now() + 60_000);
      const expired = new Date(0);
      const waiting = async (ownerTurn = turnId, deployment = deploymentId) => {
        const [row] = await db
          .select({ pending: hasPendingToolInput(ownerTurn, deployment) })
          .from(agentOperations)
          .where(eq(agentOperations.id, turnId));
        return row.pending;
      };

      await registerTools(db, owner, [{ ...job(id), executor: kind }]);
      expect(await waiting()).toBe(true);
      await changeTool(db, id, { status: 'claimed', dispatchedAt: new Date() });
      expect(await waiting()).toBe(false);
      await putInteraction(db, {
        actionId: id,
        binding: 'actor',
        deploymentId,
        kind,
        version: 1,
        round: 1,
        phase: 'input',
        responseDigests: {},
        deadline,
      });
      expect(await waiting()).toBe(true);
      expect(await waiting(turnId, 'other')).toBe(false);
      await changeTool(db, id, { ownerTurn: 'successor' }, turnId);
      expect(await waiting()).toBe(false);
      expect(await waiting('successor')).toBe(true);
      await changeInteraction(db, id, { phase: 'poll' });
      expect(await waiting('successor')).toBe(false);
      await changeInteraction(db, id, { phase: 'input', deadline: expired });
      expect(await waiting('successor')).toBe(false);
      await changeInteraction(db, id, { deadline });
      await changeTool(db, id, { deadline: expired });
      expect(await waiting('successor')).toBe(false);
      await changeTool(db, id, { deadline, status: 'completed' });
      expect(await waiting('successor')).toBe(false);
    },
  );

  it('only wakes the current deployment and session generation, and retires the timer on close', async () => {
    const session = {
      actionId: 'mcp',
      binding: 'actor',
      deploymentId: 'db-tool-test',
      kind: 'mcp' as const,
      version: 1,
      round: 1,
      phase: 'input' as const,
      responseDigests: {},
      deadline: new Date(Date.now() + 60_000),
      nextDue: null,
    };
    await db.transaction(async (tx) => {
      await registerTools(tx, owner, [job(session.actionId)]);
      await putInteraction(tx, session);
    });
    const due = () => dueInteractions(db, session.deploymentId, 1);
    await expect(putInteraction(db, session)).rejects.toThrow('Duplicate');
    expect(await putInteraction(db, session, 'once')).toBeUndefined();
    expect(await due()).toEqual([]);
    await changeInteraction(db, 'mcp', { phase: 'poll', nextDue: 'now', version: 2 });
    expect(await dueInteractions(db, 'other-deployment', 1)).toEqual([]);
    expect(await due()).toMatchObject([{ version: 2, actionId: 'mcp' }]);
    await changeInteraction(db, 'mcp', { phase: 'input', nextDue: null, version: 3 });
    expect(await due()).toEqual([]);
    await interruptInteractions(db, turnId);
    expect(await due()).toMatchObject([{ version: 3, actionId: 'mcp' }]);
    await changeInteraction(db, 'mcp', { phase: 'closed', nextDue: null, version: 4 });
    expect(await interruptInteractions(db, turnId)).toEqual([]);
    expect(await due()).toEqual([]);
    expect(
      await putInteraction(db, { ...session, deploymentId: 'other-deployment' }, 'app'),
    ).toBeUndefined();
    expect(await putInteraction(db, { ...session, version: 5 }, 'app')).toMatchObject({
      version: 5,
    });
  });

  it('keeps a proxy that might have executed distinct from an unclaimed cancellation', async () => {
    const call = {
      id: 'proxy-a',
      parentActionId: 'tool-parent',
      position: 1,
      name: 'list',
      definitionVersion: 'v1',
      argsDigest: 'args',
      sealedArguments: 'sealed',
      status: 'pending' as const,
      version: 1,
      dispatchedAt: null,
    };
    await startProxy(db, operation, call);
    await startProxy(db, operation, { ...call, id: 'proxy-b', position: 2 });
    expect(
      await changeProxy(db, call.id, 'pending', { status: 'claimed', decisionDigest: 'decision' }),
    ).toHaveLength(1);
    expect(await changeProxy(db, call.id, 'pending', { status: 'approved' })).toEqual([]);
    await abortProxies(db, call.parentActionId);
    const proxies = await db
      .select()
      .from(proxyRequests)
      .where(eq(proxyRequests.parentActionId, call.parentActionId))
      .orderBy(proxyRequests.position);
    expect(proxies).toMatchObject([
      { status: 'unknown', version: 3 },
      { status: 'cancelled', version: 2 },
    ]);
  });
});

it('keeps ordered event links in the existing message and refuses to rebind another source', async () => {
  const topicId = 'topic-db-tool';
  await db.insert(topics).values({ id: topicId, ...owner });
  const base = { ...owner, topicId, role: 'assistant' };
  const entry = { turnId, logicalId: 'assistant', iterationNo: 2 };
  const external = { ...entry, logicalId: 'external', messageId: 'msg-db-external' };
  await db.insert(messages).values([
    { ...base, id: 'msg-db-1', metadata: { loopLink: link(entry, ['later', 'earlier']) } },
    { ...base, id: external.messageId, metadata: { existing: 1 } },
  ]);
  await expect(bindExternalMessages(db, { userId: 'other', topicId }, [external])).rejects.toThrow(
    'binding conflict',
  );
  await bindExternalMessages(db, base, [external]);
  await expect(bindExternalMessages(db, base, [external])).rejects.toThrow('binding conflict');
  const [stored] = await db.select().from(messages).where(eq(messages.id, external.messageId));
  expect(stored.metadata).toMatchObject({ existing: 1, loopLink: link(external) });
  const links = () =>
    db
      .select({ id: messageLinks.logicalId })
      .from(messageLinks)
      .where(eq(messageLinks.topicId, topicId))
      .orderBy(messageLinks.id, messageLinks.position);
  expect((await links()).map((r) => r.id)).toEqual([
    'assistant',
    'event:later',
    'event:earlier',
    'external',
  ]);
  await db.update(messages).set({ isDeleted: true }).where(eq(messages.id, external.messageId));
  expect(await links()).toHaveLength(3);
});
