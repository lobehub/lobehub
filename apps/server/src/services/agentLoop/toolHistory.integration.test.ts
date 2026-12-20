import { create } from '@bufbuild/protobuf';
import { Registry } from '@prometheus-io/client';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import {
  agentLoopActions,
  agentLoopInbox,
  agentLoopReceipts,
  agentLoopResultObjects as objects,
  agentOperations,
  agents,
  messagePlugins,
  messages,
  threads,
  topics,
  users,
  workspaceMembers,
  workspaces,
} from '@/database/schemas';
import { ProposalSchema, ReceiptSchema } from '@/server/modules/AgentLoop/proto/action_pb';
import { CommandSchema } from '@/server/modules/AgentLoop/proto/control_pb';
import { ModelResultSchema } from '@/server/modules/AgentLoop/proto/loop_pb';
import { PlanSchema } from '@/server/modules/AgentLoop/proto/plan_pb';
import { FileS3 } from '@/server/modules/S3';
import { installLoopHostMetrics } from '@/server/router-hono/lifecycle/metrics/loopHost';

import { loadSpine, persistHistory } from './history';
import { objectKey, restoreObject, type Store } from './resultObjects/codec';
import { drainResultObjects } from './resultObjects/maintenance';
import { resultThreshold, writeReceipt } from './resultObjects/queue';
import * as resultRead from './resultObjects/read';
import { decode, encode, loopState, scopeKey, sha256 } from './state';

const db = await getTestDB();
const userId = 'spine-tool-owner';
const collaborator = 'spine-tool-collaborator';
const workspaceId = 'spine-tool-workspace';
const topicId = 'tpc_spine_tool';
const turnId = 'op_spine_tool';
const sourceMessageId = 'msg_spine_user';
const assistantMessageId = 'msg_spine_call';
const actionId = 'spine-action';
const dispatchId = 'spine-dispatch';
const call = { id: 'spine-call', name: 'inspect', argumentsJson: '{}' };
const scope = { userId, topicId, workspaceId: null };
const plan = create(PlanSchema, {
  generation: 2n,
  tools: [{ name: call.name, namespace: 'builtin', apiName: 'inspect' }],
});
const read = (state = {}) => loadSpine({ db, row: scope, state }, plan, 'msg_spine_done');
const tool = async () => (await read()).find((entry) => entry.role === 'tool')!;
const result = { content: 'display', success: true, state: { summary: 'structured detail' } };
const ack = { actionId, executed: false, status: 'pending_approval' };
const loop = {
  assistantMessageId,
  deploymentId: 'test-cold',
  branchId: 'branch',
  commandDigest: 'digest',
  pending: false,
  phase: 'committed',
};

beforeEach(async () => {
  await db.insert(users).values({ id: userId });
  await db.insert(topics).values({ id: topicId, userId });
  await db.insert(messages).values([
    { ...scope, id: sourceMessageId, role: 'user', content: 'inspect' },
    { ...scope, id: assistantMessageId, parentId: sourceMessageId, role: 'assistant' },
  ]);
});
afterEach(async () => {
  await db.delete(agentOperations).where(eq(agentOperations.id, turnId));
  await db.delete(workspaces).where(eq(workspaces.id, workspaceId));
  await db.delete(users).where(eq(users.id, collaborator));
  await db.delete(users).where(eq(users.id, userId));
});

async function complete(value = result, delayed = false, reason = '', consumed = false) {
  const [row] = await db
    .insert(agentOperations)
    .values({
      ...scope,
      id: turnId,
      status: 'done',
      appContext: { sourceMessageId },
      metadata: { loop },
    })
    .returning();
  const state = loopState(row, 'test-cold')!;
  const resultJson = JSON.stringify(value);
  const proposal = create(ProposalSchema, {
    actionId,
    dispatchId,
    ownerTurn: turnId,
    originTurn: turnId,
    attemptId: 'first',
    call,
  });
  await db.insert(agentLoopActions).values({
    id: actionId,
    dispatchId,
    ownerTurn: turnId,
    originTurn: turnId,
    status: 'completed',
    deadline: new Date(),
    proposal: encode(ProposalSchema, proposal),
    executor: 'builtin',
    registrationId: 'register',
    registrationDigest: 'digest',
    version: 3,
    waitInTurn: true,
  });
  const receipt = create(ReceiptSchema, {
    actionId,
    dispatchId,
    resultJson,
    receiptId: 'receipt',
    status: 'completed',
    resultDigest: Buffer.from(sha256(resultJson), 'hex'),
  });
  await writeReceipt(db, scope, loop.deploymentId, receipt, {
    actionId,
    dispatchId,
    receiptId: 'receipt',
    acceptedSeq: 2,
    digest: 'digest',
    receipt: encode(ReceiptSchema, receipt),
  });
  const steer = { id: 'msg_turn_steer', role: 'user', content: 'still here' };
  if (reason) {
    state.acceptedSeq = 3;
    const command = create(CommandSchema, {
      seq: 3n,
      commandId: 'extra-input',
      kind: 'steer',
      messageId: steer.id,
      text: steer.content,
    });
    await db.insert(agentLoopInbox).values({
      command: encode(CommandSchema, command),
      commandId: command.commandId,
      digest: 'digest',
      kind: command.kind,
      scopeKey: scopeKey(scope),
      seq: 3,
      turnId,
    });
  }
  const tail = await persistHistory(
    { db, row, state },
    create(ModelResultSchema, {
      finishReason: reason,
      runs: [
        {
          runNo: 1,
          attemptId: 'first',
          actionIds: [actionId],
          response: { role: 'assistant', id: 'first', toolCalls: [call] },
        },
        ...(!reason || consumed
          ? [
              {
                runNo: 2,
                attemptId: 'second',
                inputs: [
                  {
                    role: 'tool',
                    toolCallId: call.id,
                    id: actionId + (delayed ? '/1' : '/3'),
                    content: delayed ? JSON.stringify(ack) : resultJson,
                  },
                  ...(consumed ? [steer] : []),
                ],
                response: { role: 'assistant', id: 'second', content: 'answer' },
              },
            ]
          : []),
        ...(delayed
          ? [
              {
                runNo: 3,
                attemptId: 'third',
                inputs: [
                  { role: 'user', name: call.name, id: actionId + '/3', content: 'runtime event' },
                ],
                response: { role: 'assistant', id: 'third', content: 'later' },
              },
            ]
          : []),
      ],
    }),
    plan,
    undefined,
    null,
  );
  await db
    .insert(messages)
    .values({ ...scope, id: 'msg_spine_done', role: 'user', parentId: tail, content: 'next' });
  return receipt;
}

describe('durable tool inputs', () => {
  it('does not publish or authorize an unregistered over-budget proposal', async () => {
    const [row] = await db
      .insert(agentOperations)
      .values({
        ...scope,
        id: turnId,
        status: 'done',
        appContext: { sourceMessageId },
        metadata: { loop },
      })
      .returning();
    const state = loopState(row, 'test-cold')!;
    const reply = create(ModelResultSchema, {
      finishReason: 'max_steps',
      runs: [
        {
          runNo: 1,
          attemptId: 'first',
          response: { role: 'assistant', id: 'first', toolCalls: [call] },
        },
      ],
    });
    const tail = await persistHistory({ db, row, state }, reply, plan, undefined, null);
    expect(tail).toBe(assistantMessageId);
    expect(reply.runs[0].response?.toolCalls[0].id).toBe(call.id);
    const [message] = await db.select().from(messages).where(eq(messages.id, assistantMessageId));
    expect(message.content).toMatch(/step limit/);
    expect(message.tools).toBeNull();
    expect(message.error).toBeNull();
  });

  it.each(['tool_call_repeat_limit', 'max_steps', 'interrupted'])(
    'closes an outstanding tool exchange and preserves unconsumed steers at %s',
    async (reason) => {
      await complete(result, false, reason);
      const history = await read();
      expect(history.map((entry) => entry.role)).toEqual([
        'user',
        'assistant',
        'tool',
        'user',
        'assistant',
        'user',
      ]);
      expect(history[1].toolCalls.map((item) => item.id)).toEqual([call.id]);
      expect(history[2].toolCallId).toBe(call.id);
      expect(JSON.parse(history[2].content)).toEqual(result);
      expect(history[3].content).toBe('still here');
      expect(history[4].content).toMatch(
        reason === 'interrupted' ? /^$/ : reason === 'max_steps' ? /step limit/ : /no progress/,
      );
      const rows = await db.select().from(messages).where(eq(messages.topicId, topicId));
      expect(rows.filter((m) => m.role === 'assistant' && m.usage)).toHaveLength(0);
      const [card] = await db
        .select()
        .from(messagePlugins)
        .where(eq(messagePlugins.id, history[2].id));
      expect(card.state).toMatchObject({ status: 'completed', summary: 'structured detail' });
    },
  );

  it('does not duplicate the last result or steer when it was consumed before a stop', async () => {
    await complete(result, false, 'stopped', true);
    const history = await read();
    expect(history.filter((m) => m.role === 'tool')).toHaveLength(1);
    expect(history.filter((m) => m.content === 'still here')).toHaveLength(1);
    expect(history.at(-2)?.content).toBe('answer');
  });

  it.each(['', 'x'.repeat(96 * 1024)])(
    'restores the exact immediate result independently of the display card, case %#',
    async (content) => {
      const value = { ...result, content };
      await complete(value);
      const restored = await tool();
      expect(restored.content === JSON.stringify(value)).toBe(true);
      const [card] = await db
        .select({ content: messages.content, state: messagePlugins.state })
        .from(messages)
        .innerJoin(messagePlugins, eq(messages.id, messagePlugins.id))
        .where(eq(messages.id, restored.id));
      expect(card.content === content).toBe(true);
      expect(card.state).toEqual({ ...value.state, status: 'completed' });
    },
  );

  it('keeps the original acknowledgement and replays a late authorized result once', async () => {
    await complete(result, true);
    const history = await read();
    expect(JSON.parse(history.find((entry) => entry.role === 'tool')!.content)).toEqual(ack);
    expect(
      history
        .filter((entry) => entry.name === call.name && entry.role === 'user')
        .map((entry) => JSON.parse(entry.content)),
    ).toMatchObject([{ actionId, result }]);
  });

  it('honors a later edit instead of resurrecting the old receipt', async () => {
    await complete();
    await db
      .update(messages)
      .set({ content: 'edited' })
      .where(eq(messages.id, (await tool()).id));
    expect((await tool()).content).toBe('edited');
  });

  it.each([false, true])(
    'does not reattach restricted evidence after an operation is re-scoped, delayed=%s',
    async (delayed) => {
      await complete(result, delayed);
      await db
        .update(agentOperations)
        .set({
          metadata: {
            loop: {
              ...loop,
              agentShare: { visitorUserId: 'visitor', agentId: 'agent', shareId: 'share' },
            },
          },
        })
        .where(eq(agentOperations.id, turnId));
      expect(JSON.stringify(await read())).not.toContain(result.state.summary);
    },
  );

  it.each([false, true])(
    'keeps workspace-visible cards separate from private receipts, delayed=%s',
    async (delayed) => {
      await complete(result, delayed);
      await db.insert(users).values({ id: collaborator });
      await db
        .insert(workspaces)
        .values({ id: workspaceId, name: 'Tool', slug: workspaceId, primaryOwnerId: userId });
      await db.insert(workspaceMembers).values([
        { userId, workspaceId, role: 'owner' },
        { userId: collaborator, workspaceId },
      ]);
      await db.update(topics).set({ workspaceId }).where(eq(topics.id, topicId));
      await db.update(agentOperations).set({ workspaceId }).where(eq(agentOperations.id, turnId));
      await db.update(messages).set({ workspaceId }).where(eq(messages.topicId, topicId));
      await db.update(messagePlugins).set({ workspaceId }).where(eq(messagePlugins.userId, userId));
      const as = (userId: string) =>
        loadSpine({ db, row: { workspaceId, userId, topicId }, state: {} }, plan, 'msg_spine_done');
      expect(JSON.stringify(await as(userId))).toContain(result.state.summary);
      const shared = await as(collaborator);
      expect(JSON.stringify(shared)).not.toContain(result.state.summary);
      expect(shared.find((entry) => entry.role === 'tool')?.content).toContain(
        delayed ? ack.status : result.content,
      );
    },
  );

  it('reports a missing completed receipt instead of treating it as an empty success', async () => {
    await complete({ ...result, content: '' });
    await db.delete(agentLoopReceipts).where(eq(agentLoopReceipts.actionId, actionId));
    await expect(read()).rejects.toThrow('MISSING_TOOL_RECEIPT');
  });

  it('refuses a corrupt receipt on a matching logical action', async () => {
    const receipt = await complete();
    receipt.resultJson = JSON.stringify({ ...result, state: { summary: 'forged' } });
    await db
      .update(agentLoopReceipts)
      .set({ receipt: encode(ReceiptSchema, receipt) })
      .where(eq(agentLoopReceipts.actionId, actionId));
    await expect(read()).rejects.toThrow('INVALID_TOOL_RECEIPT');
  });
});

describe('sealed result storage', () => {
  const large = { ...result, content: '机密 tool output '.repeat(8192) };
  const jobs = () => db.select().from(objects).where(eq(objects.deploymentId, 'test-cold'));
  const job = async () => (await jobs())[0];
  const retry = () =>
    db
      .update(objects)
      .set({ nextAt: new Date(0) })
      .where(eq(objects.deploymentId, 'test-cold'));
  const raw = async () =>
    decode(
      ReceiptSchema,
      (await db.select().from(agentLoopReceipts).where(eq(agentLoopReceipts.actionId, actionId)))[0]
        .receipt,
    );
  const files = new Map<string, Buffer>();
  const disk = {
    uploadBuffer: vi.fn<Store['uploadBuffer']>(async (key, body, _type, _cache, options) => {
      expect(options).toMatchObject({ private: true, ifNoneMatch: '*' });
      if (files.has(key)) throw Object.assign(new Error('exists'), { name: 'PreconditionFailed' });
      files.set(key, body);
      return { $metadata: {} };
    }),
    deleteFile: vi.fn<Store['deleteFile']>(async (key) => {
      files.delete(key);
      return { $metadata: {} };
    }),
    getFileByteArray: vi.fn<Store['getFileByteArray']>(async (key) => {
      const body = files.get(key);
      if (!body) throw new Error('missing');
      return body;
    }),
  };
  const drain = () => drainResultObjects(db, 'test-cold', disk);
  beforeEach(() => {
    vi.stubEnv('KEY_VAULTS_SECRET', Buffer.alloc(32, 42).toString('base64'));
    vi.stubEnv('LOOP_RESULT_OBJECT_MIN_BYTES', '65536');
    files.clear();
    vi.clearAllMocks();
    const restore = resultRead.restoreResults;
    vi.spyOn(resultRead, 'restoreResults').mockImplementation((database, owner, entries) =>
      restore(database, owner, entries, disk),
    );
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    await db.delete(objects).where(eq(objects.deploymentId, 'test-cold'));
  });
  it('compacts only after the receipt command is sealed and leaves duplicate keys intact', async () => {
    const receipt = await complete(large);
    const commandId = 'receipt:' + dispatchId;
    const command = create(CommandSchema, {
      commandId,
      kind: 'receipt',
      action: { receipt },
      seq: 2n,
    });
    const original = encode(CommandSchema, command);
    await db.insert(agentLoopInbox).values({
      kind: 'receipt',
      turnId,
      scopeKey: scopeKey(scope),
      seq: 2,
      commandId,
      command: original,
      digest: 'same-key',
    });
    await drain();
    expect(files.size).toBe(0);
    await db
      .update(agentOperations)
      .set({ metadata: { loop: { ...loop, acceptedSeq: 2, sealedSeq: 2 } } })
      .where(eq(agentOperations.id, turnId));
    await retry();
    await drain();
    expect(files.size).toBe(1);
    const [entry] = await db.select().from(agentLoopInbox).where(eq(agentLoopInbox.turnId, turnId));
    expect(entry).toMatchObject({ seq: 2, commandId, digest: 'same-key' });
    expect(entry.command.length).toBeLessThan(512);
    const restored = decode(CommandSchema, entry.command).action?.receipt;
    expect(restored).toMatchObject({ dispatchId, status: 'completed', actionId, resultJson: '' });
    expect(restored?.resultDigest).toEqual(receipt.resultDigest);
    expect((await tool()).content === receipt.resultJson).toBe(true);
  });

  it('a lost lease cannot replace a newer verified binding', async () => {
    const receipt = await complete(large);
    let renewed = false;
    disk.getFileByteArray.mockImplementationOnce(async (key) => {
      await retry();
      await drain();
      renewed = true;
      return files.get(key)!;
    });
    await drain();
    expect(renewed).toBe(true);
    expect(await job()).toMatchObject({ attempts: 2, readyAt: expect.any(Date) });
    expect(files.size).toBe(1);
    expect((await tool()).content === receipt.resultJson).toBe(true);
  });

  it.runIf(process.env.TEST_SERVER_DB === '1' && process.env.LOOP_TEST_LOCAL_S3 === '1').each([
    { kind: 'repeated', content: large.content },
    {
      kind: 'varied',
      content: Array.from({ length: 4864 }, (_, i) => sha256('local-' + i).slice(0, 32)).join(''),
    },
  ])(
    'keeps PG authoritative after a verified PUT rolls back and reuses a $kind object on retry',
    async ({ kind, content }) => {
      for (const endpoint of [
        process.env.DATABASE_TEST_URL,
        process.env.S3_ENDPOINT,
        process.env.S3_INTERNAL_ENDPOINT,
      ]) {
        if (!endpoint || !['localhost', '127.0.0.1', '[::1]'].includes(new URL(endpoint).hostname))
          throw new Error('Only local test stores may be used');
      }
      vi.restoreAllMocks();
      const storage = new FileS3();
      const original = await complete({ ...large, content });
      const start = await job();
      const key = objectKey(start);
      const profile = async (storage: 'inline' | 'object') => {
        if (process.env.LOOP_RESULT_PROFILE !== '1') return;
        const samples: number[] = [];
        for (let n = 0; n < 105; n++) {
          const t = performance.now();
          const item = await tool();
          const us = Math.round((performance.now() - t) * 1000);
          expect(item.content === original.resultJson).toBe(true);
          if (n >= 5) samples.push(us);
        }
        console.info('cold-result-read-us', JSON.stringify({ kind, storage, samples }));
      };
      try {
        await expect(
          db.transaction(async (tx) => {
            await drainResultObjects(tx, loop.deploymentId, storage);
            const [bound] = await tx.select().from(objects).where(eq(objects.id, start.id));
            expect(bound.readyAt).not.toBeNull();
            throw new Error('rollback-after-verify');
          }),
        ).rejects.toThrow('rollback-after-verify');
        expect((await job()).readyAt).toBeNull();
        const bytes = await storage.getFileByteArray(key);
        if (kind === 'repeated') expect(bytes.byteLength).toBeLessThan(2048);
        else expect(bytes.byteLength).toBeGreaterThan(65_536);
        expect((await tool()).content === original.resultJson).toBe(true);
        await profile('inline');
        await drainResultObjects(db, loop.deploymentId, storage);
        expect((await job()).readyAt).not.toBeNull();
        expect(sha256(await storage.getFileByteArray(key))).toBe(sha256(bytes));
        expect((await raw()).resultJson).toBe('');
        expect((await tool()).content === original.resultJson).toBe(true);
        await profile('object');
        console.info(
          'cold-result-bytes',
          JSON.stringify({
            kind,
            body: start.size,
            object: bytes.byteLength,
            inline: encode(ReceiptSchema, original).length,
            compact: encode(ReceiptSchema, await raw()).length,
          }),
        );
        await db.delete(agentOperations).where(eq(agentOperations.id, turnId));
        await drainResultObjects(db, loop.deploymentId, storage);
        expect((await job()).retireAt).toBeInstanceOf(Date);
        await db
          .update(objects)
          .set({ retireAt: new Date(0), nextAt: new Date(0) })
          .where(eq(objects.id, start.id));
        await drainResultObjects(db, loop.deploymentId, storage);
        expect(await jobs()).toHaveLength(0);
        await expect(storage.getFileByteArray(key)).rejects.toThrow();
      } finally {
        await storage.deleteFile(key);
      }
    },
    60_000,
  );

  it('does no storage work by default or below the configured threshold', async () => {
    expect(resultThreshold()).toBe(65536);
    for (const invalid of ['-1', '1.5', 'not-a-number', '999999999', undefined]) {
      vi.stubEnv('LOOP_RESULT_OBJECT_MIN_BYTES', invalid);
      expect(resultThreshold()).toBeUndefined();
    }
    vi.stubEnv('LOOP_RESULT_OBJECT_MIN_BYTES', '65536');
    await complete();
    await drain();
    expect(await jobs()).toHaveLength(0);
    expect((await tool()).content).toBe(JSON.stringify(result));
    expect(disk.uploadBuffer).not.toHaveBeenCalled();
    expect(disk.getFileByteArray).not.toHaveBeenCalled();
  });

  it.each([false, true])(
    'rehydrates the authorized result and never sends the display projection, delayed=%s',
    async (delayed) => {
      const receipt = await complete(large, delayed);
      expect((await raw()).resultJson).toBe(receipt.resultJson);
      expect((await job()).readyAt).toBeNull();
      await drainResultObjects(db, 'another-deployment', disk);
      expect(files.size).toBe(0);
      await Promise.all([drain(), drain()]);
      expect(disk.uploadBuffer).toHaveBeenCalledTimes(1);
      const resultJob = await job();
      expect(resultJob.readyAt).not.toBeNull();
      expect((await raw()).resultJson).toBe('');
      const [key] = files.keys();
      expect(key).not.toContain(userId);
      expect(files.get(key)!.includes('tool output')).toBe(false);
      expect(files.get(key)!.length).toBeLessThan(2048);
      const restored = await read();
      const txt = restored.find((entry) => entry.role === 'tool')!.content;
      if (delayed) {
        expect(JSON.parse(txt)).toEqual(ack);
        const events = restored.filter(
          (entry) => entry.name === call.name && entry.role === 'user',
        );
        expect(events).toHaveLength(1);
        expect(JSON.parse(events[0].content).result).toEqual(large);
      } else expect(txt === receipt.resultJson).toBe(true);
      expect(disk.getFileByteArray).toHaveBeenCalledTimes(2);
      await db
        .update(agentOperations)
        .set({ metadata: { loop: { ...loop, accessRevoked: true } } })
        .where(eq(agentOperations.id, turnId));
      await read();
      expect(disk.getFileByteArray).toHaveBeenCalledTimes(2);
    },
  );
  it('requires a verified copy and retries the read after a failed bind or GET', async () => {
    const receipt = await complete(large);
    disk.getFileByteArray.mockRejectedValueOnce(new Error('outage'));
    await drain();
    expect(files.size).toBe(1);
    expect((await job()).readyAt).toBeNull();
    expect((await tool()).content === receipt.resultJson).toBe(true);
    await retry();
    await drain();
    expect((await job()).readyAt).not.toBeNull();
    expect(files.size).toBe(1);
    disk.getFileByteArray.mockRejectedValueOnce(new Error('outage'));
    await expect(read()).rejects.toThrow('TOOL_RESULT_UNAVAILABLE');
    expect((await tool()).content === receipt.resultJson).toBe(true);
    disk.getFileByteArray.mockResolvedValueOnce(Buffer.from('corrupt'));
    await expect(read()).rejects.toThrow('TOOL_RESULT_UNAVAILABLE');
    await expect(
      restoreObject(disk, await job(), receipt, { ...scope, userId: collaborator }),
    ).rejects.toThrow('TOOL_RESULT_UNAVAILABLE');
    expect(disk.uploadBuffer).toHaveBeenCalledTimes(2);
  });

  it.each(['topic', 'thread', 'agent'] as const)(
    'discards a cold read if the %s is trashed mid-download and only reads again after restore',
    async (source) => {
      await complete(large);
      const agentId = 'agt_get';
      const threadId = 'thr_get';
      await db.insert(agents).values({ id: agentId, userId });
      await db
        .insert(threads)
        .values({ id: threadId, userId, topicId, type: 'continuation', sourceMessageId });
      await db
        .update(agentOperations)
        .set({ agentId, threadId })
        .where(eq(agentOperations.id, turnId));
      const change = (isDeleted: boolean) => {
        if (source === 'topic')
          return db.update(topics).set({ isDeleted }).where(eq(topics.id, topicId));
        if (source === 'thread')
          return db.update(threads).set({ isDeleted }).where(eq(threads.id, threadId));
        return db.update(agents).set({ isDeleted }).where(eq(agents.id, agentId));
      };
      await drain();
      disk.getFileByteArray.mockImplementationOnce(async (key) => {
        const bytes = files.get(key)!;
        await change(true);
        return bytes;
      });
      await expect(read()).rejects.toThrow('TOOL_RESULT_UNAVAILABLE');
      await read();
      expect(disk.getFileByteArray).toHaveBeenCalledTimes(2);
      await change(false);
      expect((await tool()).content === JSON.stringify(large)).toBe(true);
      expect(disk.getFileByteArray).toHaveBeenCalledTimes(3);
    },
  );

  it.each(['revoke', 'delete'])(
    'discards downloaded bytes if the operation changes during a GET (%s)',
    async (change) => {
      await complete(large);
      await drain();
      disk.getFileByteArray.mockImplementationOnce(async (key) => {
        const bytes = files.get(key)!;
        if (change === 'delete')
          await db.delete(agentOperations).where(eq(agentOperations.id, turnId));
        else
          await db
            .update(agentOperations)
            .set({ metadata: { loop: { ...loop, accessRevoked: true } } })
            .where(eq(agentOperations.id, turnId));
        return bytes;
      });
      await expect(read()).rejects.toThrow('TOOL_RESULT_UNAVAILABLE');
      await read();
      expect(disk.getFileByteArray).toHaveBeenCalledTimes(2);
    },
  );

  it('accounts for verification, reads and failed GETs separately without high cardinality labels', async () => {
    const registry = new Registry();
    const remove = installLoopHostMetrics([registry]);
    try {
      await complete(large);
      await drain();
      await read();
      disk.getFileByteArray.mockRejectedValueOnce(new Error('offline'));
      await expect(read()).rejects.toThrow('TOOL_RESULT_UNAVAILABLE');
      const metrics = await registry.metrics();
      const bytes = files.values().next().value!.byteLength;
      for (const phase of ['result.upload', 'result.verify', 'result.download']) {
        expect(metrics).toContain(
          `lobehub_loop_host_io_bytes_total{phase="${phase}",resource="s3"} ${bytes}\n`,
        );
      }
      expect(metrics).toContain(
        'lobehub_loop_host_phase_seconds_count{phase="result.restore",outcome="error"} 1',
      );
      expect(metrics).toContain(
        'lobehub_loop_host_phase_seconds_count{phase="result.download",outcome="error"} 1',
      );
      for (const id of [userId, workspaceId, turnId, actionId, ...files.keys()])
        expect(metrics).not.toContain(id);
      expect(metrics).not.toContain('lobehub_loop_host_trace_bytes_total{stage=');
    } finally {
      remove();
    }
  });

  it('cannot rebind a deleted receipt, even when deletion races the verification GET', async () => {
    await complete(large);
    disk.getFileByteArray.mockImplementationOnce(async (key) => {
      const body = files.get(key)!;
      await db.delete(agentOperations).where(eq(agentOperations.id, turnId));
      return body;
    });
    await drain();
    expect(await job()).toMatchObject({ receiptId: null, readyAt: null });
    await retry();
    await drain();
    const removed = await job();
    expect(removed.retireAt!.getTime()).toBeGreaterThan(Date.now() + 23 * 3600_000);
    await retry();
    await drain();
    expect(files.size).toBe(1);
    await db
      .update(objects)
      .set({ retireAt: new Date(0) })
      .where(eq(objects.id, removed.id));
    disk.deleteFile.mockRejectedValueOnce(new Error('temporary'));
    await drain();
    expect(files.size).toBe(1);
    await retry();
    await drain();
    expect(files.size).toBe(0);
    expect(await jobs()).toHaveLength(0);
  });
});
