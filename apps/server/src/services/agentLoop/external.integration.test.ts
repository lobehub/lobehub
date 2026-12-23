import './runtime.testHelper';

import { randomUUID } from 'node:crypto';

import { create, toBinary } from '@bufbuild/protobuf';
import { Code } from '@connectrpc/connect';
import type { DeviceAttachment } from '@lobechat/builtin-tool-remote-device';
import { shareVisitorContextPrompt } from '@lobechat/heterogeneous-agents';
import { ChatErrorType, RequestTrigger } from '@lobechat/types';
import { and, eq, isNotNull, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { resolveDeviceAgentRunAccountDefault } from '@/business/server/deviceAgentRunAccount';
import { resolveDeviceAgentRunCredential } from '@/business/server/deviceAgentRunCredential';
import { getTestDB } from '@/database/core/getTestDB';
import {
  agentOperations,
  agents,
  agentShares,
  devices,
  files,
  messagePlugins,
  messages,
  messagesFiles,
  topics,
  users,
} from '@/database/schemas';
import * as loopConfiguration from '@/server/modules/AgentLoop/configuration';
import {
  ClaimRequestSchema,
  RegisterRequestSchema,
} from '@/server/modules/AgentLoop/proto/action_pb';
import { CommitRequestSchema, ModelResultSchema } from '@/server/modules/AgentLoop/proto/loop_pb';
import { deviceGateway } from '@/server/services/deviceGateway';
import { FileService } from '@/server/services/file';
import { redisService } from '@/server/services/redis';

import type { QueuedFollowUp } from '../aiAgent/steerQueue';
import { enqueueHeteroControl, readHeteroControlResult } from '../aiAgent/steerQueue/heteroControl';
import { claim, makeReceipt, record, register } from './actions';
import { lockAction } from './actionState';
import { records } from './execution';
import { readTool } from './execution/toolRequests';
import { receiveExternal } from './external/ingress';
import { externalInput } from './external/wire';
import { inspectTurn } from './public';
import { PlanChanged } from './sources';
import { sha256 } from './state';
import { withLockedTurn } from './transaction';
import {
  acquireRequest,
  createAdmissionFixture,
  runtimeFixture,
  workerProfile,
} from './turnFixture';
import { TurnStore } from './turnStore';

vi.hoisted(() => {
  vi.stubEnv('REDIS_URL', process.env.STEER_QUEUE_REAL_REDIS_URL);
  vi.stubEnv('REDIS_PREFIX', 'loop-external-' + crypto.randomUUID());
  for (const name of ['REDIS_DATABASE', 'REDIS_PASSWORD', 'REDIS_TLS', 'REDIS_USERNAME'])
    vi.stubEnv(name, undefined);
});
afterAll(() => vi.unstubAllEnvs());

vi.mock('./capabilities', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  negotiate: vi.fn(async () =>
    workerProfile([
      'turn.v1',
      'sync.v1',
      'park.v1',
      'view.v1',
      'switch.v1',
      'context.v1',
      'trace.v1',
      'actions.v1',
      'tools.v1',
      'device.v1',
      'hetero.v1',
      'visitor.v1',
    ]),
  ),
}));
vi.mock('@/business/server/deviceAgentRunAccount', () => ({
  resolveDeviceAgentRunAccountDefault: vi.fn(),
}));
vi.mock('@/business/server/deviceAgentRunCredential', () => ({
  resolveDeviceAgentRunCredential: vi.fn(),
}));
vi.mock('@/server/services/file/impls', () => ({ createFileServiceModule: () => ({}) }));
vi.mock('@/server/services/agentSignal', () => ({ enqueueAgentSignalSourceEvent: vi.fn() }));
vi.mock('@/server/utils/scheduleAfterResponse', () => ({ afterUnscoped: vi.fn() }));

const db = await getTestDB();
const userId = 'loop-external-user',
  agentId = 'agt_loop_external',
  topicId = 'tpc_loop_external',
  deviceId = 'local-fixture',
  actionId = 'delegate-1',
  dispatchId = 'dispatch-1';
const deployment = {
  LOOP_DEPLOYMENT_ID: 'test',
  LOOP_ENABLED_AGENTS: [agentId],
  LOOP_ENABLED_USERS: [userId],
  LOOP_GATEWAY_JWT_SECRET: 'g'.repeat(32),
  LOOP_GATEWAY_URL: 'http://localhost:10001',
  LOOP_SERVICE_TOKEN: 's'.repeat(32),
  LOOP_WORKER_URL: 'http://localhost:10002',
  LOOP_DEVICE_GATEWAY_URL: 'http://localhost:10003',
  LOOP_DEVICE_RECEIPT_TOKEN: 'd'.repeat(32),
};
const store = new TurnStore(db, deployment);
const send = createAdmissionFixture(
  db,
  deployment,
  userId,
  agentId,
  topicId,
  'msg_external_user',
  'msg_external_assistant',
  {
    agencyConfig: { executionTarget: 'device', heterogeneousProvider: { type: 'codex' } },
  },
);
beforeEach(async () => {
  await db.insert(users).values({ id: userId });
  await db.insert(agents).values({ id: agentId, userId, chatConfig: { newTopicHarness: 'go-v1' } });
  await db
    .insert(devices)
    .values({ deviceId, userId, identitySource: 'machine-id', platform: 'linux' });
});
afterEach(async () => {
  await db.delete(agentOperations).where(eq(agentOperations.userId, userId));
  await db.delete(users).where(eq(users.id, userId));
});
async function begin(fileIds?: string[]) {
  const { operationId: turnId } = await send({ deviceId, disableTools: false, fileIds });
  const request = acquireRequest(turnId);
  request.capabilities.push('hetero.v1', 'device.v1');
  const acquired = await store.acquire(request);
  const { plan } = acquired;
  expect(plan?.route?.protocol).toEqual('hetero');
  expect(plan?.tools).toHaveLength(1);
  const call = plan!.delegatedCall!;
  const args = JSON.parse(call.argumentsJson);
  const argsDigest = Buffer.from(sha256(call.argumentsJson), 'hex');
  const proposal = {
    actionId,
    originTurn: turnId,
    ownerTurn: turnId,
    target: deviceId,
    iterationNo: 1,
    deadlineMs: plan!.budget!.deadlineMs,
    definitionVersion: plan!.tools[0].version,
    dispatchId,
    argsDigest,
    call,
    attemptId: call.id,
  };
  const registration = create(RegisterRequestSchema, {
    turnId,
    epoch: 1n,
    versions: plan!.versions,
    registrationId: 'delegate-reg',
    proposals: [proposal],
  });
  await withLockedTurn(db, deployment, turnId, (turn) => register(turn, registration));
  await withLockedTurn(db, deployment, turnId, (turn) =>
    claim(
      turn,
      deployment,
      create(ClaimRequestSchema, {
        turnId,
        epoch: 1n,
        claimId: 'delegate-claim',
        actionId,
        version: 1n,
        executor: 'device',
        target: deviceId,
        argsDigest,
      }),
    ),
  );
  const identity = {
    deviceId,
    dispatchId,
    argsDigest: argsDigest.toString('hex'),
    producerId: randomUUID(),
    sessionId: args.sessionId,
  };
  // Device tRPC passes its full context. Drizzle holds circular references.
  const submit = (body: Record<string, unknown>, actor = userId) => {
    const context = { userId: actor, serverDB: db };
    return receiveExternal(
      db,
      deployment,
      turnId,
      context,
      externalInput.parse({ ...identity, ...body }),
    );
  };
  const event = (
    sourceSeq: number,
    type: string,
    data: Record<string, unknown>,
    stepIndex = 0,
  ) => ({
    sourceSeq,
    eventKey: randomUUID(),
    event: { type, data, stepIndex, operationId: turnId, timestamp: sourceSeq },
  });
  const duplicate = (result: unknown, status = 'completed') =>
    withLockedTurn(db, deployment, turnId, async (turn) =>
      record(
        turn,
        await lockAction(turn, actionId),
        makeReceipt(actionId, dispatchId, 'dup', status, JSON.stringify(result), 1, 2),
      ),
    );
  const commit = (finishReason = 'stop', seenSeq = 2n) => {
    const result = create(ModelResultSchema, {
      attemptId: call.id,
      finishReason,
      causeId: plan!.causeId,
    });
    return store.commit(
      create(CommitRequestSchema, {
        turnId,
        epoch: 1n,
        historyRev: acquired.historyRev,
        seenSeq,
        commitId: 'commit',
        digest: Buffer.from(sha256(toBinary(ModelResultSchema, result)), 'hex'),
        delta: { case: 'result', value: result },
      }),
    );
  };
  return { args, identity, submit, event, duplicate, commit, turnId };
}

describe('device-owned external sampling', () => {
  it.each(['fixed', 'member'] as const)(
    'honors the %s directory policy when preparing the native CLI session',
    async (workingDirectorySelectionPolicy) => {
      const source = '/home/user/repo';
      const sessionPath = '/home/user/other';
      const start = createAdmissionFixture(
        db,
        deployment,
        userId,
        agentId,
        topicId,
        'msg_ext_u',
        'msg_ext_a',
        {
          agencyConfig: {
            boundDeviceId: deviceId,
            executionTarget: 'device',
            executionTargetSelectionPolicy: 'fixed',
            heterogeneousProvider: { type: 'codex' },
            workingDirectorySelectionPolicy,
            workingDirByDevice: { [deviceId]: source },
          },
        },
      );
      const { operationId } = await start({
        appContext: {
          initialTopicMetadata: { workingDirectoryConfig: { path: source, sessionPath } },
        },
        deviceId,
        disableTools: false,
      });
      const request = acquireRequest(operationId);
      request.capabilities.push('hetero.v1', 'device.v1');
      const { plan } = await store.acquire(request);
      expect(JSON.parse(plan!.delegatedCall!.argumentsJson).cwd).toBe(
        workingDirectorySelectionPolicy === 'fixed' ? source : sessionPath,
      );
    },
  );

  describe('started by a share visitor', () => {
    const visitorUserId = 'loop-external-visitor';
    beforeEach(async () => {
      await db.insert(users).values({ id: visitorUserId });
      vi.spyOn(deviceGateway, 'queryDeviceList').mockResolvedValue([
        { deviceId, hostname: 'creator-mac', online: true, platform: 'linux' } as DeviceAttachment,
      ]);
    });
    afterEach(async () => {
      vi.mocked(deviceGateway.queryDeviceList).mockRestore();
      await db.delete(users).where(eq(users.id, visitorUserId));
    });
    const start = async (deviceAccess: 'everyone' | 'none') => {
      const shareConfig = { deviceAccess, toolGrants: [] };
      const [share] = await db
        .insert(agentShares)
        .values({ agentId, shareConfig, visibility: 'link' })
        .returning({ shareId: agentShares.id });
      const canUseDevice = deviceAccess === 'everyone';
      const { operationId: turnId } = await send({
        deviceId,
        disableTools: false,
        interactiveStart: false,
        shareGate: { ...share, agentId, canUseDevice, shareConfig, visitorUserId },
        trigger: RequestTrigger.AgentShare,
      });
      const request = acquireRequest(turnId);
      request.capabilities.push('hetero.v1', 'device.v1');
      const { plan } = await store.acquire(request);
      return { plan: plan!, shareId: share.shareId, turnId };
    };

    it.each([true, false])(
      'runs on the device while the creator allows it (still allowed=%s)',
      async (kept) => {
        const { plan, shareId, turnId } = await start('everyone');
        const call = plan.delegatedCall!;
        expect(JSON.parse(call.argumentsJson).systemPrompt).toContain(shareVisitorContextPrompt);
        const argsDigest = Buffer.from(sha256(call.argumentsJson), 'hex');
        await withLockedTurn(db, deployment, turnId, (turn) =>
          register(
            turn,
            create(RegisterRequestSchema, {
              epoch: 1n,
              proposals: [
                {
                  actionId,
                  argsDigest,
                  attemptId: call.id,
                  call,
                  deadlineMs: plan.budget!.deadlineMs,
                  definitionVersion: plan.tools[0].version,
                  dispatchId,
                  iterationNo: 1,
                  originTurn: turnId,
                  ownerTurn: turnId,
                  target: deviceId,
                },
              ],
              registrationId: 'visitor-delegate',
              turnId,
              versions: plan.versions,
            }),
          ),
        );
        if (!kept)
          await db
            .update(agentShares)
            .set({ shareConfig: { deviceAccess: 'none', toolGrants: [] } })
            .where(eq(agentShares.id, shareId));
        const claimed = withLockedTurn(db, deployment, turnId, (turn) =>
          claim(
            turn,
            deployment,
            create(ClaimRequestSchema, {
              actionId,
              argsDigest,
              claimId: 'visitor-claim',
              epoch: 1n,
              executor: 'device',
              target: deviceId,
              turnId,
              version: 1n,
            }),
          ),
        );
        if (kept) expect((await claimed).grant).toBeTruthy();
        else await expect(claimed).rejects.toBeInstanceOf(PlanChanged);
      },
    );

    it('does not start without the permission', async () => {
      await expect(start('none')).rejects.toMatchObject({
        code: 'FORBIDDEN',
        message: ChatErrorType.ShareHeterogeneousAgentUnsupported,
      });
    });
  });

  it('keeps a Channel delegate with no receipt or tool card unconfirmed after retirement', async () => {
    const { turnId, commit } = await begin();
    await db
      .update(agentOperations)
      .set({
        metadata: sql`${agentOperations.metadata} || '{"channelRun":{"requesterAuthored":true}}'::jsonb`,
      })
      .where(eq(agentOperations.id, turnId));
    await commit('error', 1n);
    runtimeFixture.values.delete(turnId);
    runtimeFixture.heads.delete(turnId);
    const env = vi.spyOn(loopConfiguration, 'requireLoopDeployment').mockReturnValue(deployment);
    try {
      expect(await inspectTurn(db, turnId, { topicId })).toMatchObject({
        phase: 'committed',
        unknownDeviceOperation: true,
      });
    } finally {
      env.mockRestore();
    }
  });
  it('signs queued images and files only on a current claim and scrubs signed links from the transcript', async () => {
    const download = (key: string) =>
      'https://signed.invalid/' + key + '?X-Amz-Signature=fixture-private';
    const signer = vi
      .spyOn(FileService.prototype, 'getFullFileUrl')
      .mockImplementation(async (key) => download(key!));
    try {
      await db.insert(files).values([
        {
          id: 'file_image',
          userId,
          name: 'image.png',
          fileType: 'image/png',
          size: 9,
          url: 'image.png',
        },
        {
          id: 'file_note',
          userId,
          name: 'notes.txt',
          fileType: 'text/plain',
          size: 12,
          url: 'notes.txt',
        },
      ]);
      const { args, submit, event, commit } = await begin(['file_image', 'file_note']);
      expect(args.fileIds).toEqual(['file_image', 'file_note']);
      expect(JSON.stringify(args)).not.toContain('fixture-private');
      signer.mockClear();
      await expect(submit({ mode: 'claim' }, 'other')).rejects.toMatchObject({
        code: Code.PermissionDenied,
      });
      expect(signer).not.toHaveBeenCalled();
      expect(await submit({ mode: 'claim' })).toMatchObject({
        attachments: {
          images: [{ id: 'file_image', url: download('image.png') }],
          files: [
            {
              id: 'file_note',
              url: download('notes.txt'),
              fileType: 'text/plain',
              name: 'notes.txt',
            },
          ],
        },
      });
      expect(await submit({ mode: 'probe' })).not.toHaveProperty('attachments');
      await submit({
        mode: 'batch',
        events: [
          event(1, 'stream_start', { newStep: false }),
          event(2, 'stream_chunk', { chunkType: 'text', content: download('notes.txt') }),
        ],
      });
      expect(await submit({ mode: 'claim' })).not.toHaveProperty('attachments');
      await submit({ mode: 'finish', sourceSeq: 2, finishReason: 'stop' });
      await commit();
      const stored = await db.select().from(messages).where(eq(messages.topicId, topicId));
      expect(stored.find((row) => row.id === 'msg_external_assistant')?.content).toEqual(
        '[redacted credential]',
      );
      expect(JSON.stringify(stored)).not.toContain('fixture-private');
    } finally {
      signer.mockRestore();
    }
  });
  describe('with a coding plan the user picked', () => {
    const credential = {
      provider: 'codex' as const,
      secret: {
        baseUrl: 'https://relay.invalid/v1',
        expiresAt: '2999-01-01T00:00:00.000Z',
        token: 'plan-run-token',
        type: 'openai-relay' as const,
      },
    };
    beforeEach(() => {
      vi.mocked(resolveDeviceAgentRunAccountDefault).mockResolvedValue(null);
      vi.mocked(resolveDeviceAgentRunCredential).mockReset().mockResolvedValue(credential);
    });
    afterEach(() => {
      vi.mocked(resolveDeviceAgentRunAccountDefault).mockReset();
      vi.mocked(resolveDeviceAgentRunCredential).mockReset();
    });

    it('hands its credential to the claiming device and stores it nowhere', async () => {
      const { submit, turnId, event } = await begin();
      await db
        .update(topics)
        .set({
          metadata: sql`${topics.metadata} || ${JSON.stringify({ heteroRunAccount: { accountId: 'plan-1', deviceId } })}::jsonb`,
        })
        .where(eq(topics.id, topicId));
      expect(await submit({ acceptsLogin: true, mode: 'claim' })).toMatchObject({
        login: { runCredential: credential },
      });
      expect(resolveDeviceAgentRunCredential).toHaveBeenCalledExactlyOnceWith({
        accountId: 'plan-1',
        agentId,
        agentType: 'codex',
        deviceId,
        operationId: turnId,
        userId,
      });
      expect(await submit({ mode: 'probe' })).not.toHaveProperty('login');
      const [op] = await db.select().from(agentOperations).where(eq(agentOperations.id, turnId));
      expect(op.metadata).toMatchObject({ runAccount: { purchaseId: 'plan-1', source: 'plan' } });
      const stored = [...runtimeFixture.values.get(turnId)!.values()].map((item) =>
        Buffer.from(item.data).toString(),
      );
      const rows = await db.select().from(topics).where(eq(topics.id, topicId));
      expect(JSON.stringify([op, rows, stored])).not.toContain('plan-run-token');
      await submit({ events: [event(1, 'stream_start', { newStep: false })], mode: 'batch' });
      expect(await submit({ acceptsLogin: true, mode: 'claim' })).not.toHaveProperty('login');
    });

    it.each([
      ['the device would run on another login instead', {}, undefined],
      ['its credential cannot be issued', { acceptsLogin: true }, new Error('plan-run-token')],
    ])('ends the run before it starts when %s', async (_name, input, failure) => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const { submit, commit, turnId } = await begin();
      if (failure) vi.mocked(resolveDeviceAgentRunCredential).mockRejectedValue(failure);
      const reply = await submit({ ...input, mode: 'claim' });
      expect(reply).toMatchObject({ finishReason: 'error', sourceSeq: 0 });
      expect(JSON.stringify([reply, warn.mock.calls])).not.toContain('plan-run-token');
      expect(await submit({ ...input, mode: 'claim' })).not.toHaveProperty('login');
      expect((await readTool(db, turnId, actionId))!.receipt).toBeTruthy();
      await commit('error');
      const [op] = await db.select().from(agentOperations).where(eq(agentOperations.id, turnId));
      expect(op.status).toBe('error');
      warn.mockRestore();
    });
  });
  it('rechecks attachment membership before issuing fresh URLs on a claim retry', async () => {
    const signer = vi
      .spyOn(FileService.prototype, 'getFullFileUrl')
      .mockResolvedValue('https://signed.invalid/image');
    try {
      await db.insert(files).values({
        id: 'file_image',
        userId,
        name: 'image.png',
        fileType: 'image/png',
        size: 9,
        url: 'image.png',
      });
      const { submit } = await begin(['file_image']);
      expect(await submit({ mode: 'claim' })).toHaveProperty('attachments');
      await db.delete(messagesFiles).where(eq(messagesFiles.fileId, 'file_image'));
      signer.mockClear();
      await expect(submit({ mode: 'claim' })).rejects.toMatchObject({
        code: Code.PermissionDenied,
      });
      expect(signer).not.toHaveBeenCalled();
    } finally {
      signer.mockRestore();
    }
  });

  it('binds a device subagent to a host-issued message id without creating a billing delivery', async () => {
    const { turnId, submit, event } = await begin();
    await submit({ mode: 'claim' });
    const child = {
      parentToolCallId: 'spawn-1',
      spawnMetadata: { prompt: 'private', subagentType: 'Explore' },
      subagentMessageId: 'provided-by-cli',
    };
    await submit({
      mode: 'batch',
      events: [
        event(1, 'stream_start', { newStep: false }),
        event(2, 'stream_chunk', { chunkType: 'text', content: 'partial', subagent: child }, 1),
      ],
    });
    expect(
      await submit({
        mode: 'batch',
        events: [
          event(
            3,
            'step_complete',
            {
              phase: 'turn_metadata',
              model: 'claude-sonnet-4-6[1m]',
              subagent: child,
              usage: { inputCacheMissTokens: 19, totalOutputTokens: 7 },
            },
            2,
          ),
        ],
      }),
    ).toMatchObject({ sourceSeq: 3 });
    const [persisted] = await db
      .select({ id: messages.id, content: messages.content })
      .from(messages)
      .where(
        and(
          eq(messages.topicId, topicId),
          eq(messages.role, 'assistant'),
          isNotNull(messages.threadId),
        ),
      );
    expect(persisted).toEqual({ id: expect.stringMatching(/^msg_/), content: 'partial' });
    expect(persisted.id).not.toBe(child.subagentMessageId);
    expect(
      JSON.stringify((await records(db, turnId).list('delegate')).map((r) => r.data)),
    ).not.toContain('private');
  });

  it('restores the actual tail after a same-batch boundary and rolls back a missing attachment without forking', async () => {
    const { submit, event } = await begin();
    await submit({ mode: 'claim' });
    const child = (subagentMessageId: string) => ({
      parentToolCallId: 'spawn-together',
      spawnMetadata: { prompt: 'child path', subagentType: 'Explore' },
      subagentMessageId,
    });
    const text = (seq: number, id: string, content: string) =>
      event(seq, 'stream_chunk', { chunkType: 'text', content, subagent: child(id) }, seq);
    await submit({
      mode: 'batch',
      events: [
        event(1, 'stream_start', { newStep: false }),
        text(2, 'first', 'A'),
        text(3, 'latest', 'B'),
      ],
    });
    const children = () =>
      db
        .select({ id: messages.id, content: messages.content, parentId: messages.parentId })
        .from(messages)
        .where(
          and(
            eq(messages.topicId, topicId),
            eq(messages.role, 'assistant'),
            isNotNull(messages.threadId),
          ),
        );
    const all = await children();
    expect(all).toHaveLength(2);
    const tail = all.find((item) => item.content === 'B')!;
    expect(all.some((item) => item.id === tail.parentId && item.content === 'A')).toBe(true);
    await submit({ mode: 'batch', events: [text(4, 'latest', 'C')] });
    expect(await children()).toContainEqual({ ...tail, content: 'BC' });
    const [old] = await db
      .select({ metadata: messages.metadata })
      .from(messages)
      .where(eq(messages.id, tail.id));
    await db
      .update(messages)
      .set({ metadata: sql`${messages.metadata} - 'loopLink'` })
      .where(eq(messages.id, tail.id));
    const next = { mode: 'batch', events: [text(5, 'latest', 'D')] };
    await expect(submit(next)).rejects.toBeDefined();
    expect((await submit({ mode: 'probe' })).sourceSeq).toBe(4);
    expect(await children()).toHaveLength(2);
    await db.update(messages).set({ metadata: old.metadata }).where(eq(messages.id, tail.id));
    expect((await submit(next)).sourceSeq).toBe(5);
    expect(await children()).toContainEqual({ ...tail, content: 'BCD' });
  });

  it.skipIf(!process.env.STEER_QUEUE_REAL_REDIS_URL)(
    'holds a steer until its real replay and returns unread input to the original queue',
    async () => {
      const { turnId, submit, event } = await begin();
      const queue = redisService.steerQueue;
      const scope = { topicId, userId, threadId: null };
      const append = async (id: string, fileIds?: string[]) => {
        const entry: QueuedFollowUp = {
          createdAt: Date.now(),
          followUpMode: 'steer',
          id,
          userId,
          request: { agentId, appContext: { topicId }, prompt: id, fileIds },
        };
        return queue.append(scope, entry, turnId);
      };
      await submit({ mode: 'claim' });
      await submit({
        mode: 'batch',
        events: [
          event(1, 'stream_start', { newStep: false }),
          event(2, 'stream_chunk', { chunkType: 'text', content: 'original' }),
        ],
      });
      expect(await append('unread')).toBe(1);
      const unread = (await submit({ mode: 'steer' })).steering?.message;
      expect(unread).toMatchObject({ content: 'unread' });
      expect((await queue.snapshot(scope)).delivering).toHaveLength(1);
      const controlId = await enqueueHeteroControl(turnId, 'cancel_steer', {
        messageId: unread!.messageId,
      });
      const cancellation = await submit({ mode: 'steer', acceptsControl: true });
      expect(cancellation.steering?.control).toMatchObject({
        command: 'cancel_steer',
        id: controlId,
        params: { messageId: unread!.messageId },
      });
      await submit({
        mode: 'steerControl',
        controlId,
        report: {
          status: 'error',
          error: 'https://signed.invalid/image?X-Amz-Signature=fixture-private',
        },
      });
      expect(await readHeteroControlResult(turnId, controlId)).toEqual({
        status: 'error',
        error: '[redacted credential]',
      });
      await submit({ mode: 'returnSteer', messageId: unread!.messageId });
      expect((await queue.snapshot(scope)).waiting).toMatchObject([{ id: 'unread' }]);
      expect(await queue.remove(scope, 'unread')).toBe(true);
      const url = 'https://signed.invalid/image?X-Amz-Signature=fixture-private';
      const signer = vi.spyOn(FileService.prototype, 'getFullFileUrl').mockResolvedValue(url);
      try {
        await db.insert(files).values({
          id: 'file_image',
          userId,
          name: 'image.png',
          fileType: 'image/png',
          size: 9,
          url: 'image.png',
        });
        expect(await append('picture', ['file_image'])).toBe(1);
        expect((await submit({ mode: 'steer' })).steering?.message).toBeNull();
        expect((await queue.snapshot(scope)).waiting).toMatchObject([{ id: 'picture' }]);
        const ack = await submit({
          mode: 'steer',
          acceptsImages: true,
          acceptsImageAttachments: true,
        });
        const delivered = ack.steering?.message;
        expect(delivered).toMatchObject({
          content: 'picture',
          imageList: [{ id: 'file_image', url }],
          requiresImages: true,
        });
        const messageId = delivered!.messageId;
        expect(JSON.stringify(await queue.listHeteroDeliveries(turnId))).not.toContain(
          'fixture-private',
        );
        expect(await db.select().from(messages).where(eq(messages.id, messageId))).toHaveLength(0);
        const replay = {
          mode: 'batch',
          events: [
            event(3, 'step_complete', { phase: 'user_message', uuid: messageId }, 1),
            event(4, 'stream_start', { newStep: true }, 2),
            event(5, 'stream_chunk', { chunkType: 'text', content: 'reply after steering' }, 2),
          ],
        };
        expect(await submit(replay)).toMatchObject({ sourceSeq: 5 });
        expect(await submit(replay)).toMatchObject({ sourceSeq: 5 });
        expect(await queue.snapshot(scope)).toEqual({ waiting: [], delivering: [] });
        expect(await queue.listHeteroDeliveries(turnId)).toEqual({});
        const stored = await db.select().from(messages).where(eq(messages.topicId, topicId));
        expect(stored.filter((row) => row.id === messageId)).toMatchObject([
          {
            content: 'picture',
            metadata: { steer: true, loopLink: { queuedEntryIds: ['picture'] } },
            parentId: 'msg_external_assistant',
          },
        ]);
        expect(stored.find((row) => row.content === 'reply after steering')).toMatchObject({
          parentId: messageId,
        });
        expect(JSON.stringify(stored)).not.toContain('fixture-private');
      } finally {
        signer.mockRestore();
      }
    },
  );
  it('accepts steering only from the active producer bound to this device, dispatch and session', async () => {
    const { identity, submit } = await begin();
    const poll = { mode: 'steer', holdSteer: true };
    await expect(submit(poll)).rejects.toMatchObject({ code: Code.PermissionDenied });
    await submit({ mode: 'claim' });
    for (const changes of [
      { sessionId: randomUUID() },
      { deviceId: 'other' },
      { dispatchId: randomUUID() },
    ]) {
      await expect(submit({ ...poll, ...changes })).rejects.toMatchObject({
        code: Code.PermissionDenied,
      });
    }
    await expect(submit({ ...poll, producerId: randomUUID() })).rejects.toMatchObject({
      code: Code.AlreadyExists,
    });
    await expect(submit({ ...identity, ...poll }, 'other')).rejects.toMatchObject({
      code: Code.PermissionDenied,
    });
    expect(externalInput.safeParse({ ...identity, ...poll, topicId: 'other' }).success).toBe(false);
  });

  it('binds one producer and acknowledges only its contiguous, durable, redacted history', async () => {
    const { identity, submit, event, duplicate, commit, turnId } = await begin();
    await expect(submit({ mode: 'claim' }, 'other')).rejects.toMatchObject({
      code: Code.PermissionDenied,
    });
    await expect(submit({ mode: 'claim', argsDigest: '0'.repeat(64) })).rejects.toMatchObject({
      code: Code.PermissionDenied,
    });
    expect(await submit({ mode: 'claim' })).toMatchObject({ sourceSeq: 0 });
    await expect(submit({ mode: 'claim', producerId: randomUUID() })).rejects.toMatchObject({
      code: Code.AlreadyExists,
    });
    const first = event(1, 'stream_start', { sessionId: 'local-session', newStep: false });
    const second = event(2, 'stream_chunk', {
      chunkType: 'text',
      content: 'Authorization: Bearer fixture-not-visible',
    });
    expect(await submit({ mode: 'batch', events: [second] })).toMatchObject({
      sourceSeq: 0,
      retryFrom: 1,
    });
    expect(await submit({ mode: 'batch', events: [first, second] })).toMatchObject({
      sourceSeq: 2,
    });
    expect(await submit({ mode: 'batch', events: [first, second] })).toMatchObject({
      sourceSeq: 2,
    });
    await expect(
      submit({ mode: 'batch', events: [{ ...second, eventKey: randomUUID() }] }),
    ).rejects.toMatchObject({ code: Code.AlreadyExists });
    const result = {
      success: true,
      content: '',
      state: { sessionId: identity.sessionId, sourceSeq: 2, finishReason: 'stop' },
    };
    await expect(duplicate(result)).rejects.toMatchObject({ code: Code.FailedPrecondition });
    expect(await submit({ mode: 'finish', finishReason: 'stop', sourceSeq: 3 })).toMatchObject({
      retryFrom: 3,
    });
    expect(await submit({ mode: 'finish', finishReason: 'stop', sourceSeq: 2 })).toMatchObject({
      sourceSeq: 2,
    });
    expect((await duplicate(result)).response.duplicate).toBe(true);
    await commit();
    const rows = await db
      .select({ role: messages.role, content: messages.content })
      .from(messages)
      .where(eq(messages.topicId, topicId));
    expect(rows).toHaveLength(2);
    expect(rows.find((r) => r.role === 'assistant')?.content).toContain('[redacted credential]');
    expect(JSON.stringify(rows)).not.toContain('fixture-not-visible');
    expect(await records(db, turnId).list('delegate')).toHaveLength(2);
    expect((await readTool(db, turnId, actionId))?.receiptId).toBeTruthy();
  });
  it('checks the UTF-8 budget independently of count and resumes an overlapping retry at the durable prefix', async () => {
    const { submit, event, commit, turnId } = await begin();
    await submit({ mode: 'claim' });
    // Only two events but the first 32K characters are 96 KiB on the wire.
    const start = '文'.repeat(32 * 1024);
    const end = 'Y'.repeat(40 * 1024);
    const first = event(1, 'stream_chunk', {
      chunkType: 'text',
      content: start,
      snapshotMode: 'replace',
      snapshotSeq: 1,
    });
    const gap = event(2, 'stream_chunk', {
      chunkType: 'text',
      content: end,
      snapshotMode: 'splice',
      snapshotOffset: start.length + 1,
      snapshotSeq: 2,
    });
    const call = event(3, 'stream_chunk', {
      chunkType: 'tools_calling',
      toolsCalling: [
        { identifier: 'file', apiName: 'read', arguments: '{}', type: 'default', id: 'read1' },
      ],
    });
    const empty = event(4, 'tool_result', { toolCallId: 'read1', content: '' });
    expect(await submit({ mode: 'batch', events: [first, gap] })).toMatchObject({
      sourceSeq: 1,
      resyncSnapshots: ['text'],
    });
    expect(await submit({ mode: 'batch', events: [call, empty] })).toMatchObject({
      sourceSeq: 1,
      retryFrom: 2,
    });
    const content = start + '!' + end;
    const repair = {
      ...gap,
      event: {
        ...gap.event,
        data: { chunkType: 'text', content, snapshotMode: 'replace', snapshotSeq: 2 },
      },
    };
    // The repaired event alone exceeds the transaction target, but fits in one envelope.
    await submit({ mode: 'batch', events: [repair, call] });
    expect(await submit({ mode: 'probe' })).toMatchObject({ sourceSeq: 3 });
    for (const events of [
      [call, empty],
      [repair, call, empty],
    ]) {
      expect(await submit({ mode: 'batch', events })).toMatchObject({ sourceSeq: 4 });
    }
    const seal = { mode: 'finish', finishReason: 'stop', sourceSeq: 4 };
    await submit(seal);
    await commit();
    expect(await submit(seal)).toMatchObject({ finishReason: 'stop', sourceSeq: 4 });
    const rows = await db
      .select({ role: messages.role, content: messages.content, metadata: messages.metadata })
      .from(messages)
      .where(eq(messages.topicId, topicId));
    expect(rows).toHaveLength(3);
    expect(sha256(rows.find((row) => row.role === 'assistant')?.content ?? '')).toEqual(
      sha256(content),
    );
    expect(rows.find((row) => row.role === 'tool')).toMatchObject({
      content: '',
      metadata: { operationId: turnId },
    });
    expect(await records(db, turnId).list('delegate')).toHaveLength(4);
    expect((await readTool(db, turnId, actionId))?.receiptId).toBeTruthy();
  });
  it('commits a bounded prefix, restores tool pointers on a fresh replica and preserves empty results', async () => {
    const { submit, event, commit, turnId } = await begin();
    await submit({ mode: 'claim' });
    const first = Array.from({ length: 16 }, (_, i) =>
      event(i + 1, 'stream_chunk', { chunkType: 'text', content: 'a' }),
    );
    const gap = event(17, 'stream_chunk', {
      chunkType: 'text',
      content: 'bad',
      snapshotSeq: 3,
      snapshotMode: 'splice',
      snapshotOffset: 18,
    });
    expect(await submit({ mode: 'batch', events: [...first, gap] })).toMatchObject({
      sourceSeq: 16,
      resyncSnapshots: ['text'],
    });
    expect(await submit({ mode: 'probe' })).toMatchObject({ sourceSeq: 16 });
    const repair = event(17, 'stream_chunk', {
      chunkType: 'text',
      content: 'snapshot',
      snapshotSeq: 3,
      snapshotMode: 'replace',
    });
    const call = event(18, 'stream_chunk', {
      chunkType: 'tools_calling',
      toolsCalling: [
        {
          identifier: 'file',
          apiName: 'read',
          arguments: '{}',
          type: 'default',
          id: 't1',
        },
      ],
    });
    expect(await submit({ mode: 'batch', events: [first[15], repair, call] })).toMatchObject({
      sourceSeq: 18,
    });
    const empty = event(19, 'tool_result', { toolCallId: 't1', content: '' });
    expect(await submit({ mode: 'batch', events: [empty] })).toMatchObject({ sourceSeq: 19 });
    const newStep = event(20, 'stream_start', { newStep: true, messageId: 'native2' }, 1);
    const end = event(21, 'stream_chunk', { chunkType: 'text', content: 'answer' }, 1);
    expect(await submit({ mode: 'batch', events: [empty, newStep, end] })).toMatchObject({
      sourceSeq: 21,
    });
    const seal = { mode: 'finish', finishReason: 'stop', sourceSeq: 21 };
    await submit(seal);
    await commit();
    expect(await submit(seal)).toMatchObject({ finishReason: 'stop' });
    const rows = await db
      .select({
        role: messages.role,
        content: messages.content,
        id: messages.id,
        parentId: messages.parentId,
        metadata: messages.metadata,
      })
      .from(messages)
      .where(eq(messages.topicId, topicId));
    expect(rows).toHaveLength(4);
    const tool = rows.find((r) => r.role === 'tool');
    expect(tool).toMatchObject({
      parentId: 'msg_external_assistant',
      content: '',
      metadata: { operationId: turnId },
    });
    expect(rows.find((r) => r.content === 'answer')).toMatchObject({
      role: 'assistant',
      parentId: 'msg_external_assistant',
      metadata: { operationId: turnId, loopHistoryRev: 2 },
    });
    expect(rows.find((r) => r.id === 'msg_external_assistant')?.content).toEqual('snapshot');
    const [summary] = await db
      .select({
        stepCount: agentOperations.stepCount,
        llmCalls: agentOperations.llmCalls,
        toolCalls: agentOperations.toolCalls,
      })
      .from(agentOperations)
      .where(eq(agentOperations.id, turnId));
    expect(summary).toEqual({ stepCount: 2, llmCalls: 2, toolCalls: 1 });
  });
  it('rolls back an unapplied suffix and fences early success and offline reports once a producer starts', async () => {
    const { submit, event, duplicate } = await begin();
    await submit({ mode: 'claim' });
    await expect(
      submit({ mode: 'finish', sourceSeq: 0, finishReason: 'stop' }),
    ).rejects.toMatchObject({ code: Code.InvalidArgument });
    await expect(
      duplicate({ success: false, content: 'Device offline', executed: false }, 'failed'),
    ).rejects.toMatchObject({ code: Code.FailedPrecondition });
    const prefix = Array.from({ length: 16 }, (_, i) =>
      event(i + 1, 'stream_chunk', { chunkType: 'text', content: 'x' }),
    );
    const alien = event(17, 'tool_result', { toolCallId: 'other-turn', content: 'ignored' });
    expect(await submit({ mode: 'batch', events: [...prefix, alien] })).toMatchObject({
      sourceSeq: 16,
      retryFrom: 17,
    });
    expect(await submit({ mode: 'probe' })).toMatchObject({ sourceSeq: 16 });
    const valid = event(17, 'stream_chunk', { chunkType: 'text', content: 'done' });
    expect(await submit({ mode: 'batch', events: [...prefix, valid] })).toMatchObject({
      sourceSeq: 17,
    });
    const [answer] = await db
      .select({ content: messages.content })
      .from(messages)
      .where(eq(messages.id, 'msg_external_assistant'));
    expect(answer.content).toEqual('x'.repeat(16) + 'done');
  });
  it('redacts a split credential and carries only the native session of the selected parent', async () => {
    const { submit, event, commit, turnId } = await begin();
    await submit({ mode: 'claim' });
    const start = event(1, 'stream_start', { newStep: false, sessionId: 'native-id-1' });
    await submit({
      mode: 'batch',
      events: [start, event(2, 'stream_chunk', { chunkType: 'text', content: 'Bear' })],
    });
    await submit({
      mode: 'batch',
      events: [
        event(3, 'stream_chunk', { chunkType: 'text', content: 'er marker-should-never-persist' }),
      ],
    });
    await submit({ mode: 'finish', sourceSeq: 3, finishReason: 'stop' });
    await commit();
    const [previous] = await db
      .select({ content: messages.content, metadata: messages.metadata })
      .from(messages)
      .where(eq(messages.id, 'msg_external_assistant'));
    expect(previous.content).toEqual('[redacted credential]');
    expect(previous.metadata).toMatchObject({
      operationId: turnId,
      heteroSessionId: 'native-id-1',
    });
    const [topic] = await db
      .select({ metadata: topics.metadata })
      .from(topics)
      .where(eq(topics.id, topicId));
    expect(topic.metadata?.heteroSessionId).toBe('native-id-1');
    // An ordinary metadata edit cannot substitute another device session.
    await db
      .update(messages)
      .set({ metadata: sql`jsonb_set(${messages.metadata},'{heteroSessionId}','"forged"')` })
      .where(eq(messages.id, 'msg_external_assistant'));
    const next = await send({
      deviceId,
      disableTools: false,
      commandId: 'new',
      appContext: { topicId },
      parentMessageId: 'msg_external_assistant',
      clientIds: { assistantMessageId: 'msg_next_assistant', userMessageId: 'msg_next_user' },
    });
    const request = acquireRequest(next.operationId, BigInt(next.generation!));
    request.capabilities.push('device.v1', 'hetero.v1');
    const acquired = await store.acquire(request);
    const args = JSON.parse(acquired.plan!.delegatedCall!.argumentsJson);
    const [second] = await db
      .select({ parent: messages.parentId, topicId: messages.topicId })
      .from(messages)
      .where(eq(messages.id, 'msg_next_user'));
    expect(second).toEqual({ parent: 'msg_external_assistant', topicId });
    expect(args.resumeSessionId).toBe('native-id-1');
  });
  it('persists a final tool error with its structured state after stale and reordered updates', async () => {
    const { submit, event, commit } = await begin();
    await submit({ mode: 'claim' });
    const tools = event(1, 'stream_chunk', {
      chunkType: 'tools_calling',
      toolsCalling: [
        { id: 'call-1', type: 'default', identifier: 'files', apiName: 'read', arguments: '{}' },
      ],
    });
    const update = (sourceSeq: number, snapshotSeq: number) =>
      event(sourceSeq, 'stream_chunk', {
        chunkType: 'tool_state',
        toolCallId: 'call-1',
        snapshotMode: 'replace',
        snapshotSeq,
        pluginState: { cursor: snapshotSeq },
      });
    await submit({ mode: 'batch', events: [tools, update(2, 3)] });
    await submit({ mode: 'batch', events: [update(3, 1)] });
    const final = event(4, 'tool_result', {
      toolCallId: 'call-1',
      isError: true,
      content: 'access denied',
      pluginState: { failure: { reason: 'unavailable', authorization: 'hidden-fixture' } },
    });
    await submit({ mode: 'batch', events: [final] });
    expect(await submit({ mode: 'batch', events: [final] })).toMatchObject({ sourceSeq: 4 });
    await submit({ mode: 'finish', finishReason: 'stop', sourceSeq: 4 });
    await commit();
    const rows = await db
      .select({
        state: messagePlugins.state,
        error: messagePlugins.error,
        content: messages.content,
      })
      .from(messagePlugins)
      .innerJoin(messages, eq(messages.id, messagePlugins.id))
      .where(eq(messages.topicId, topicId));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      content: 'access denied',
      error: { message: 'access denied' },
      state: {
        cursor: 3,
        failure: { reason: 'unavailable', authorization: '[redacted credential]' },
      },
    });
    expect(JSON.stringify(rows)).not.toContain('hidden-fixture');
  });
  it('accepts an explicit offline denial only before the producer acquires its lease', async () => {
    const { submit, duplicate, commit } = await begin();
    await duplicate({ success: false, content: 'Device offline', executed: false }, 'failed');
    await expect(submit({ mode: 'claim' })).rejects.toMatchObject({
      code: Code.FailedPrecondition,
    });
    await commit('error');
  });
});
