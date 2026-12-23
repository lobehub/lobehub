import './runtime.testHelper';

import { create } from '@bufbuild/protobuf';
import { AgentDocumentsIdentifier } from '@lobechat/builtin-tool-agent-documents';
import { LocalSystemIdentifier, LocalSystemManifest } from '@lobechat/builtin-tool-local-system';
import { SkillsIdentifier, SkillsManifest } from '@lobechat/builtin-tool-skills';
import { describeGatewayResponseFailure } from '@lobechat/device-gateway-client';
import { and, eq, sql } from 'drizzle-orm';
import { jwtVerify } from 'jose';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import {
  agentOperations,
  agents,
  agentSkills,
  devices,
  documents,
  globalFiles,
  messagePlugins,
  messages,
  topics,
  users,
} from '@/database/schemas';
import * as loopConfiguration from '@/server/modules/AgentLoop/configuration';
import {
  ClaimRequestSchema,
  InvokeToolRequestSchema,
  RegisterRequestSchema,
} from '@/server/modules/AgentLoop/proto/action_pb';
import { ToolDefinitionSchema } from '@/server/modules/AgentLoop/proto/plan_pb';

import {
  claimForWorker,
  decide,
  expireAction,
  makeReceipt,
  record,
  registerActionGroup,
} from './actions';
import { lockAction } from './actionState';
import { bindDeviceDirectory, directoryFeature } from './deviceDirectory';
import { changeTool, readTool } from './execution/toolRequests';
import { storePlan } from './plan';
import { inspectTurn } from './public';
import { acceptWorkerReceipt } from './receipt.testHelper';
import { sha256 } from './state';
import { deliverDecision } from './successor';
import { notices } from './toolNotices';
import { readPlanBundle, withLockedTurn } from './transaction';
import {
  createAdmissionFixture,
  createTurnFixture,
  runtimeFixture,
  workerProfile,
} from './turnFixture';
import { TurnStore } from './turnStore';
import { pendingActions, snapshot } from './views';

vi.mock('@/business/server/agent-run/runConcurrency', () => ({
  acquireAgentRunSlot: vi.fn(async () => ({ acquired: true })),
  rebindAgentRunSlot: vi.fn(),
  releaseAgentRunSlot: vi.fn(),
  renewAgentRunSlot: vi.fn(),
}));
// This test checks when the signer runs, not a storage provider. Constructing
// the real FileService would require S3 credentials before the first claim.
const sign = vi.hoisted(() => vi.fn<(key: string, ttl: number) => Promise<string>>());
vi.mock('@/server/services/file', () => ({
  FileService: class {
    getFullFileUrl = sign;
  },
}));
vi.mock('@/business/server/agent-run/runFee', () => ({
  holdAgentRunFee: vi.fn(),
  rebindAgentRunFee: vi.fn(),
  releaseAgentRunFee: vi.fn(),
  settleAgentRunFee: vi.fn(),
}));
vi.mock('./capabilities', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  negotiate: vi.fn(async () =>
    workerProfile([
      'turn.v1',
      'sync.v1',
      'park.v1',
      'view.v1',
      'context.v1',
      'switch.v1',
      'trace.v1',
      'device.v1',
      directoryFeature,
      'skill.device.v1',
    ]),
  ),
}));
vi.mock('@/server/services/agentSignal', () => ({ enqueueAgentSignalSourceEvent: vi.fn() }));
vi.mock('@/server/utils/scheduleAfterResponse', () => ({ afterUnscoped: vi.fn() }));

const db = await getTestDB();
const userId = 'loop-root-owner',
  agentId = 'loop-root-agent',
  deviceId = 'local-device',
  topicId = 'tpc_loop_root';
const actionId = 'root-action',
  path = '/home/user/project';
const deployment = {
  LOOP_DEPLOYMENT_ID: 'directory-test',
  LOOP_ENABLED_USERS: [userId],
  LOOP_ENABLED_AGENTS: [agentId],
  LOOP_GATEWAY_JWT_SECRET: 'g'.repeat(32),
  LOOP_GATEWAY_URL: 'http://127.0.0.1:10001',
  LOOP_SERVICE_TOKEN: 's'.repeat(32),
  LOOP_WORKER_URL: 'http://127.0.0.1:10002',
  LOOP_DEVICE_GATEWAY_URL: 'http://127.0.0.1:10003',
  LOOP_DEVICE_RECEIPT_TOKEN: 'd'.repeat(32),
};
const send = createAdmissionFixture(
  db,
  deployment,
  userId,
  agentId,
  topicId,
  'msg_d_user',
  'msg_d_asst',
);
const store = new TurnStore(db, deployment);
const fixture = createTurnFixture({ db, deployment, userId, store, send });
beforeEach(async () => {
  vi.clearAllMocks();
  await db.insert(users).values({ id: userId });
  await db.insert(agents).values({ id: agentId, userId, chatConfig: { newTopicHarness: 'go-v1' } });
  await db.insert(devices).values({
    userId,
    deviceId,
    platform: 'linux',
    identitySource: 'machine-id',
    defaultCwd: path,
    workingDirs: [
      {
        path,
        workspaceScannedAt: 123,
        workspace: {
          skills: [],
          instructions: [{ content: 'directory notes', source: 'AGENTS.md' }],
        },
      },
    ],
  });
});
afterEach(async () => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  await db.delete(agentSkills).where(eq(agentSkills.userId, userId));
  await db.delete(globalFiles).where(eq(globalFiles.creator, userId));
  await db.delete(agentOperations).where(eq(agentOperations.userId, userId));
  await db.delete(users).where(eq(users.id, userId));
});

async function setup(
  apiName = 'readFile',
  args: Record<string, unknown> = { path: 'docs/info.txt', cwd: '/not-authorized' },
  directories = new Set([deviceId]),
  activatedSkills?: { id: string; name: string }[],
) {
  const { turnId, dispatch, commit } = await fixture(false, {
    userInterventionConfig: { approvalMode: 'manual' },
  });
  await dispatch();
  const argumentsJson = JSON.stringify(args);
  const argsDigest = Buffer.from(sha256(argumentsJson), 'hex');
  const skill = apiName === 'execScript';
  const namespace = skill ? SkillsIdentifier : LocalSystemIdentifier;
  const name = namespace + '____' + apiName + '____builtin';
  const tool = create(ToolDefinitionSchema, {
    name,
    namespace,
    apiName,
    executor: 'device',
    target: deviceId,
    scopes: ['builtin', 'builtin', ...(skill ? ['skill.device.v1'] : [])],
    schemaJson: JSON.stringify(
      (skill ? SkillsManifest : LocalSystemManifest).api.find((api) => api.name === apiName)!
        .parameters,
    ),
    approvalRequired: true,
    waitInTurn: true,
    version: 1n,
    timeoutMs: 60000n,
  });
  const registration = await withLockedTurn(db, deployment, turnId, async (turn) => {
    const { plan, sources } = await readPlanBundle(turn);
    if (!sources || !turn.state.branchId) throw new Error('missing fixture plan');
    plan.tools = [tool];
    plan.features.push(directoryFeature);
    if (skill) {
      plan.features.push('skill.device.v1');
      sources.executionPlan = { target: 'local', kind: 'device', deviceId };
      sources.canUseDevice = true;
      sources.canUseDeviceSkill = true;
      sources.activatedSkills = activatedSkills;
    }
    sources.deviceDirectory = await bindDeviceDirectory(
      { db: turn.db, userId },
      { localSandbox: true },
      { topicId, canUseDevice: true },
      plan.tools,
      plan.materials,
      true,
      directories,
    );
    expect(sources.deviceDirectory?.path).toBe(path);
    expect(plan.materials.at(-1)).toMatchObject({
      kind: 'workspace',
      text: 'directory notes',
      origin: 'device:AGENTS.md',
    });
    await storePlan(turn.db, turnId, turn.state.branchId, plan, undefined, sources);
    return create(RegisterRequestSchema, {
      turnId,
      epoch: 1n,
      registrationId: 'reg',
      versions: plan.versions,
      proposals: [
        {
          actionId,
          originTurn: turnId,
          ownerTurn: turnId,
          target: deviceId,
          iterationNo: 1,
          deadlineMs: BigInt(Date.now() + 60000),
          definitionVersion: tool.version,
          dispatchId: 'dispatch-dir',
          argsDigest,
          call: { id: 'call', name, argumentsJson },
        },
      ],
    });
  });
  const registerOnce = () => registerActionGroup(db, deployment, registration);
  await registerOnce();
  const decideOnce = async (resourceVersion?: string) => {
    const decision = await withLockedTurn(db, deployment, turnId, (turn) =>
      decide(
        turn,
        actionId,
        { commandId: 'approve', decision: 'approve', version: 1, resourceVersion },
        userId,
      ),
    );
    if (decision.eventId) await deliverDecision(db, deployment, decision.eventId);
    return decision;
  };
  const claimOnce = () =>
    claimForWorker(
      db,
      deployment,
      create(ClaimRequestSchema, {
        turnId,
        epoch: 1n,
        version: 2n,
        claimId: 'claim-dir',
        executor: 'device',
        target: deviceId,
        actionId,
        argsDigest,
      }),
    );
  const current = () =>
    withLockedTurn(db, deployment, turnId, (turn) => snapshot(turn, deployment, { userId }));
  return { turnId, decideOnce, claimOnce, current, argumentsJson, registerOnce, commit };
}

describe('failed device calls', () => {
  const card = async () =>
    (
      await db
        .select({ content: messages.content, error: messagePlugins.error })
        .from(messages)
        .innerJoin(messagePlugins, eq(messagePlugins.id, messages.id))
        .where(eq(messages.topicId, topicId))
    )[0];
  const tunnel = (turnId: string) =>
    withLockedTurn(db, deployment, turnId, async (turn) => {
      const { plan, sources } = await readPlanBundle(turn);
      plan.tools[0].scopes.push('mcp.device.v1');
      delete sources!.deviceDirectory;
      await storePlan(turn.db, turnId, turn.state.branchId!, plan, undefined, sources);
    });
  async function fail(
    body: Record<string, unknown>,
    { id = 'device-dispatch-dir', mcp }: { id?: string; mcp?: boolean } = {},
  ) {
    const { turnId, decideOnce, claimOnce } = await setup();
    await decideOnce();
    if (mcp) await tunnel(turnId);
    const { grant } = await claimOnce();
    const receipt = makeReceipt(
      actionId,
      'dispatch-dir',
      id,
      'failed',
      JSON.stringify({ success: false, ...body }),
      1,
      2,
    );
    const saved = await acceptWorkerReceipt(
      db,
      deployment,
      create(InvokeToolRequestSchema, { turnId, epoch: 1n, actionId, grant }),
      receipt,
    );
    return { ...(await card()), seen: saved.content ?? (body.content as string), turnId };
  }

  it('describes an offline device as the previous engine does', async () => {
    const result = await fail({
      content: 'Device offline',
      error: { code: 'DEVICE_OFFLINE' },
      executed: false,
    });
    const { content } = describeGatewayResponseFailure(503, 'DEVICE_OFFLINE', 'tool call');
    expect(result.error).toEqual({ kind: 'stop', message: 'DEVICE_OFFLINE' });
    expect(result.content).toBe(content);
    expect(result.seen).toBe(content);
    expect(content).toContain('retrying the same call is safe');
  });

  it('says that an unreachable gateway never relayed the call', async () => {
    const result = await fail(
      { content: 'unreachable', error: { code: 'DEVICE_GATEWAY_UNREACHABLE' }, executed: false },
      { id: 'local-dispatch-dir' },
    );
    expect(result.error).toEqual({
      kind: 'stop',
      message: 'DEVICE_GATEWAY_UNREACHABLE: fetch failed',
    });
    expect(result.content).toContain('so it never ran on the device');
    expect(result.seen).toBe(result.content);
  });

  it.each([false, true])('names a client that cannot run the call (mcp=%s)', async (mcp) => {
    const result = await fail(
      { content: 'unsupported', error: { code: 'DEVICE_NO_CAPABLE_CLIENT' }, executed: false },
      { mcp },
    );
    expect(result.error).toEqual({
      kind: 'stop',
      message: JSON.stringify({ error: 'NO_CAPABLE_CONNECTION', success: false }),
      ...(mcp && { code: 'MCP_DEVICE_EXECUTION_ERROR' }),
    });
    expect(result.content).toContain('none of its connected clients can run this tool call');
    expect(result.seen).toBe(result.content);
  });

  it('normalizes the failure that the device itself reports', async () => {
    const result = await fail({ content: 'ENOENT: no such file', error: 'command timed out' });
    expect(result.error).toEqual({ kind: 'stop', message: 'command timed out' });
    expect(result.seen).toBe('ENOENT: no such file');
    expect(result.content).toBe('ENOENT: no such file');
  });

  it('keeps the fields of a structured device error and never invites a replay', async () => {
    const error = { code: 'RATE_LIMITED', message: 'slow down', path: '/tmp' };
    const result = await fail({ content: 'slow down', error });
    expect(result.error).toEqual({ ...error, kind: 'stop' });
  });

  it('gives the model the error text of a device that returned no output', async () => {
    const result = await fail({ content: '', error: 'No handler for readFile' });
    expect(result.error).toEqual({ kind: 'stop', message: 'No handler for readFile' });
    expect(result.content).toBe('No handler for readFile');
    expect(result.seen).toBe('No handler for readFile');
  });

  it('marks a failed MCP call on a device', async () => {
    const result = await fail({ content: 'no such server', error: 'spawn failed' }, { mcp: true });
    expect(result.error).toEqual({
      code: 'MCP_DEVICE_EXECUTION_ERROR',
      kind: 'stop',
      message: 'spawn failed',
    });
    expect(result.content).toBe('no such server');
  });

  it('normalizes a call that the worker refused to send', async () => {
    const content = 'The tool call arguments must be one JSON object.';
    const error = { code: 'INVALID_ARGUMENTS', message: content };
    const result = await fail({ content, error, executed: false }, { id: 'local-dispatch-dir' });
    expect(result.error).toEqual({ ...error, kind: 'stop' });
    expect(result.content).toBe(content);
    expect(result.seen).toBe(content);
  });

  it('explains a call that got no answer in time', async () => {
    const { turnId, decideOnce, claimOnce } = await setup();
    await decideOnce();
    await claimOnce();
    await withLockedTurn(db, deployment, turnId, async (turn) => {
      await changeTool(turn.db, actionId, { deadline: new Date(Date.now() - 1) }, turnId);
      await expireAction(turn, [actionId]);
    });
    const stored = await card();
    expect(stored.error).toEqual({
      kind: 'stop',
      message: 'DEVICE_RESPONSE_TIMEOUT: The operation was aborted due to timeout',
    });
    expect(stored.content).toContain('timed out before the device answered');
    expect((await readTool(db, turnId, actionId))?.blockedContent).toBe(stored.content);
  });
});

describe('authorized directory and approval', () => {
  it.each([
    { policy: 'fixed', pin: path + '/notes', expected: path },
    { policy: 'member', pin: path + '/notes', expected: path + '/notes' },
    { policy: 'member', pin: 'owner/repo', expected: path },
  ] as const)(
    'uses the $policy directory policy for file access and instructions with $pin',
    async ({ policy, pin, expected }) => {
      await db.insert(topics).values({
        id: topicId,
        agentId,
        userId,
        metadata: { boundDeviceId: deviceId, repos: ['owner/repo'], workingDirectory: pin },
      });
      const materials: Parameters<typeof bindDeviceDirectory>[4] = [];
      const directory = await bindDeviceDirectory(
        { db, userId },
        {
          boundDeviceId: deviceId,
          executionTarget: 'device',
          executionTargetSelectionPolicy: 'fixed',
          workingDirectorySelectionPolicy: policy,
          workingDirByDevice: { [deviceId]: path },
        },
        { topicId, canUseDevice: true },
        [
          create(ToolDefinitionSchema, {
            namespace: LocalSystemIdentifier,
            executor: 'device',
            scopes: ['builtin', 'builtin'],
            target: deviceId,
          }),
        ],
        materials,
        false,
        new Set([deviceId]),
      );
      expect(directory?.path).toBe(expected);
      expect(materials.map((item) => item.text)).toEqual(
        expected === path ? ['directory notes'] : [],
      );
    },
  );

  it.each([true, false])('closes a call when its device is gone (directory=%s)', async (bound) => {
    const { turnId, decideOnce, claimOnce } = await setup();
    await decideOnce();
    // Without a directory nothing in the plan reports the removal.
    if (!bound)
      await withLockedTurn(db, deployment, turnId, async (turn) => {
        const { plan, sources } = await readPlanBundle(turn);
        plan.tools[0].scopes.push('mcp.device.v1');
        delete sources!.deviceDirectory;
        await storePlan(turn.db, turnId, turn.state.branchId!, plan, undefined, sources);
      });
    await db.delete(devices).where(eq(devices.deviceId, deviceId));
    const closed = await claimOnce();
    expect(closed).toMatchObject({ alreadyDispatched: true, grant: '' });
    const reason =
      "The gateway has no connected device matching this tool call's target (gateway responded HTTP 404).";
    expect(closed.action).toMatchObject({
      status: 'expired',
      decisionContent: expect.stringContaining(reason),
    });
    expect(await readTool(db, turnId, actionId)).toMatchObject({
      status: 'expired',
      blockedError: {
        code: 'DEVICE_NOT_FOUND',
        deviceId,
        kind: 'stop',
        message: closed.action!.decisionContent,
        retryable: true,
        scope: 'personal',
      },
    });
  });

  it.each([true, false])(
    'checks a failed Channel writer after retirement (late receipt=%s)',
    async (late) => {
      vi.spyOn(loopConfiguration, 'requireLoopDeployment').mockReturnValue(deployment);
      const { turnId, decideOnce, claimOnce, commit } = await setup();
      await decideOnce();
      await claimOnce();
      await db
        .update(agentOperations)
        .set({
          metadata: sql`${agentOperations.metadata} || '{"channelRun":{"requesterAuthored":true}}'::jsonb`,
        })
        .where(eq(agentOperations.id, turnId));
      await commit(2n, 1n, undefined, { errorMessage: 'device disconnected' });
      const inspect = () => inspectTurn(db, turnId, { topicId });
      expect(await inspect()).toMatchObject({ phase: 'committed', unknownDeviceOperation: true });
      if (late) {
        const response = makeReceipt(
          actionId,
          'dispatch-dir',
          'confirmed',
          'completed',
          '{"success":true}',
          1,
          2,
        );
        await withLockedTurn(db, deployment, turnId, async (turn) =>
          record(turn, await lockAction(turn, actionId), response),
        );
        expect(await inspect()).toMatchObject({ unknownDeviceOperation: false });
      }
      runtimeFixture.values.delete(turnId);
      runtimeFixture.heads.delete(turnId);
      expect(await inspect()).toMatchObject({ unknownDeviceOperation: !late });
      if (late) {
        await db
          .update(messages)
          .set({
            metadata: sql`jsonb_set(${messages.metadata},'{loopAction,dispatchId}','"unrelated"'::jsonb)`,
          })
          .where(and(eq(messages.topicId, topicId), eq(messages.role, 'tool')));
        expect(await inspect()).toMatchObject({ unknownDeviceOperation: true });
      }
    },
  );
  it.each([false, true])(
    'signs a current skill only after claim commit (revoked %s)',
    async (revoke) => {
      const reference = { id: 'skill-directory', name: 'report' };
      const hash = 'f'.repeat(64);
      const url = 'https://local.test/signed?signature=private';
      sign.mockReset().mockImplementation(async () => {
        const action = (await readTool(db, turnId, actionId))!;
        expect(action.status).toBe('claimed');
        return url;
      });
      await db.insert(globalFiles).values({
        hashId: hash,
        creator: userId,
        size: 10,
        fileType: 'application/zip',
        url: 'files/report.zip',
      });
      await db.insert(agentSkills).values({
        ...reference,
        userId,
        identifier: 'agent-skills:report',
        description: 'report',
        source: 'user',
        ownerAgentId: agentId,
        zipFileHash: hash,
      });
      const { claimOnce, decideOnce, turnId, current } = await setup(
        'execScript',
        { command: 'pwd', description: 'report' },
        undefined,
        [reference],
      );
      await decideOnce();
      if (revoke)
        await db
          .update(agentSkills)
          .set({ isDeleted: true })
          .where(eq(agentSkills.id, reference.id));
      expect(sign).not.toHaveBeenCalled();
      if (revoke) {
        const closed = await claimOnce();
        expect(closed).toMatchObject({
          action: { status: 'expired' },
          alreadyDispatched: true,
          grant: '',
        });
        expect(closed.deviceArgumentsJson).toBeUndefined();
        expect(sign).not.toHaveBeenCalled();
        return;
      }
      const grant = await claimOnce();
      expect(JSON.parse(grant.deviceArgumentsJson!).__loopSkill).toEqual([{ url, zipHash: hash }]);
      expect((await claimOnce()).deviceArgumentsJson).toBeUndefined();
      expect(sign).toHaveBeenCalledTimes(1);
      expect(sign).toHaveBeenCalledWith('files/report.zip', 120);
      const rows = [...runtimeFixture.values.get(turnId)!.values()].map((row) =>
        Buffer.from(row.data).toString(),
      );
      expect(
        JSON.stringify([rows, await current(), grant.action], (_, value) =>
          typeof value === 'bigint' ? String(value) : value,
        ),
      ).not.toContain('signature=private');
    },
  );
  it('dispatches a skill only with a single-use host command and the approved directory', async () => {
    const { claimOnce, decideOnce, current, turnId } = await setup('execScript', {
      command: 'pwd',
      description: 'Show the directory',
    });
    expect((await current()).pendingActions).toMatchObject([
      { workingDirectory: path, executor: 'device', target: deviceId },
    ]);
    await expect(claimOnce()).rejects.toThrow();
    await decideOnce();
    const result = await claimOnce();
    const args = JSON.parse(result.deviceArgumentsJson!);
    expect(args).toMatchObject({
      command: 'pwd',
      cwd: path,
      sandbox: true,
      env: { LOBEHUB_OPERATION_ID: turnId },
      __loopDirectory: { path },
      __loopSkill: [],
    });
    expect(args).not.toHaveProperty('description');
    expect((await claimOnce()).deviceArgumentsJson).toBeUndefined();
  });
  it.each(['cwd', 'env', 'sandbox', '__loopSkill', '__loopDirectory', 'credentialKey'])(
    'does not allow a skill to supply %s',
    async (key) => {
      await expect(
        setup('execScript', { command: 'pwd', description: 'Read directory', [key]: 'injected' }),
      ).rejects.toThrow();
    },
  );
  it('reveals the effective path only to its owner and binds the claim without rewriting model arguments', async () => {
    const { decideOnce, claimOnce, current, argumentsJson } = await setup();
    expect((await current()).pendingActions).toMatchObject([
      { workingDirectory: path, arguments: argumentsJson },
    ]);
    expect(
      (await pendingActions(db, deployment, { userId }, { topicId })).items[0].action
        .workingDirectory,
    ).toEqual(path);
    expect((await pendingActions(db, deployment, { userId: 'other' }, { topicId })).items).toEqual(
      [],
    );
    await db.update(devices).set({ lastSeenAt: new Date() }).where(eq(devices.deviceId, deviceId));
    await db.update(topics).set({ title: 'updated' }).where(eq(topics.id, topicId));
    await decideOnce();
    const result = await claimOnce();
    expect(result.action?.proposal?.call?.argumentsJson).toBe(argumentsJson);
    expect(JSON.parse(result.deviceArgumentsJson!)).toEqual({
      cwd: path,
      path: path + '/docs/info.txt',
      __loopDirectory: { root: path, path },
    });
    const replay = await claimOnce();
    expect(replay.alreadyDispatched).toBe(true);
    expect(replay.deviceArgumentsJson).toBeUndefined();
  });
  it('requires directory capability before proposing work on a bound root', async () => {
    await expect(setup('readFile', { path: 'note.txt' }, new Set())).rejects.toMatchObject({
      code: 'PRECONDITION_FAILED',
    });
  });
  it.each([true, false])(
    'blocks a directory change before dispatch (approved=%s)',
    async (approved) => {
      const { turnId, decideOnce, claimOnce, current } = await setup();
      if (approved) await decideOnce();
      await db.update(devices).set({ defaultCwd: '/next' }).where(eq(devices.deviceId, deviceId));
      expect((await current()).pendingActions[0].workingDirectory).toBeUndefined();
      if (approved) {
        const closed = await claimOnce();
        expect(closed).toMatchObject({
          action: { status: 'expired' },
          alreadyDispatched: true,
          grant: '',
        });
        expect(closed.deviceArgumentsJson).toBeUndefined();
      } else await decideOnce();
      expect(await readTool(db, turnId, actionId)).toMatchObject({
        status: 'expired',
        dispatchedAt: null,
      });
    },
  );
  it.each(['runCommand', 'execScript'])(
    'rejects a home-wide %s search before approval and on replay',
    async (apiName) => {
      const { claimOnce, current, registerOnce, turnId } = await setup(apiName, {
        command: 'find ~ -name README.md',
        description: 'Locate a README',
      });
      const result = (await registerOnce()).actions[0];
      expect(result.status).toBe('rejected');
      expect(result.decisionContent).toContain('Command not run');
      expect(result.decisionContent).not.toContain(path);
      expect((await current()).pendingActions).toHaveLength(0);
      const cards = await db
        .select({ content: messages.content, metadata: messages.metadata })
        .from(messages)
        .where(and(eq(messages.topicId, topicId), eq(messages.role, 'tool')));
      expect(cards).toMatchObject([
        {
          content: result.decisionContent,
          metadata: { toolExecutionTimeMs: 0, toolResultSuccess: false },
        },
      ]);
      await expect(claimOnce()).rejects.toThrow();
      expect((await readTool(db, turnId, actionId))!.dispatchedAt ?? null).toBeNull();
    },
  );
  it('allows relative searches inside the authorized topic directory', async () => {
    const { claimOnce, decideOnce } = await setup('runCommand', {
      command: 'find . -name README.md',
      description: 'Locate a project README',
      cwd: '/',
    });
    await decideOnce();
    expect(JSON.parse((await claimOnce()).deviceArgumentsJson!)).toMatchObject({
      command: 'find . -name README.md',
      cwd: path,
    });
  });
  it('binds the command identity and sandbox on the host', async () => {
    const { decideOnce, claimOnce, turnId } = await setup('runCommand', {
      command: 'pwd',
      description: 'locate',
      sandbox: false,
      sandboxNetwork: true,
      sandboxRoot: '/tmp',
      env: { LOBEHUB_OPERATION_ID: 'other', VARIABLE: 'yes' },
      topicId: 'other',
      agentId: 'other',
    });
    await decideOnce();
    const args = JSON.parse((await claimOnce()).deviceArgumentsJson!);
    expect(args).toMatchObject({
      cwd: path,
      sandbox: true,
      sandboxNetwork: false,
      agentId,
      topicId,
      env: { VARIABLE: 'yes', LOBEHUB_OPERATION_ID: turnId, LOBEHUB_TOPIC_ID: topicId },
    });
    expect(args).not.toHaveProperty('sandboxRoot');
  });
});

describe('long device results', () => {
  const content = Array.from({ length: 300 }, (_, i) => `line ${i} of the file`).join('\n');

  it.each([true, false])(
    'shortens the text for the model and keeps it readable (documents=%s)',
    async (readable) => {
      await db
        .update(agents)
        .set({ chatConfig: { newTopicHarness: 'go-v1', toolResultMaxLength: 1000 } })
        .where(eq(agents.id, agentId));
      const { turnId, decideOnce, claimOnce } = await setup();
      await decideOnce();
      const { grant } = await claimOnce();
      if (readable)
        await withLockedTurn(db, deployment, turnId, async (turn) => {
          const { plan, sources } = await readPlanBundle(turn);
          plan.tools.push(
            create(ToolDefinitionSchema, { name: 'docs', namespace: AgentDocumentsIdentifier }),
          );
          await storePlan(turn.db, turnId, turn.state.branchId!, plan, undefined, sources);
        });
      const receipt = makeReceipt(
        actionId,
        'dispatch-dir',
        'device-dispatch-dir',
        'completed',
        JSON.stringify({ state: { path }, success: true, content }),
        1,
        2,
      );
      const saved = await acceptWorkerReceipt(
        db,
        deployment,
        create(InvokeToolRequestSchema, { turnId, actionId, epoch: 1n, grant }),
        receipt,
      );
      expect(saved.content?.startsWith('line 0 of the file')).toBe(true);
      expect(saved.content).not.toContain('line 80 ');
      expect(saved.content?.includes('Full content archived')).toBe(readable);
      const stored = await db
        .select({ id: documents.id })
        .from(documents)
        .where(and(eq(documents.userId, userId), eq(documents.content, content)));
      expect(stored).toHaveLength(readable ? 1 : 0);
      // Later turns read the text that this turn received.
      const [card] = await db
        .select({ content: messages.content, state: messagePlugins.state })
        .from(messages)
        .innerJoin(messagePlugins, eq(messagePlugins.id, messages.id))
        .where(eq(messages.topicId, topicId));
      expect(card).toEqual({ content: saved.content, state: { path } });
    },
  );

  it('leaves a short result unchanged', async () => {
    const { turnId, decideOnce, claimOnce } = await setup();
    await decideOnce();
    const { grant } = await claimOnce();
    const body = JSON.stringify({ success: true, content });
    const saved = await acceptWorkerReceipt(
      db,
      deployment,
      create(InvokeToolRequestSchema, { turnId, actionId, epoch: 1n, grant }),
      makeReceipt(actionId, 'dispatch-dir', 'r', 'completed', body, 1, 2),
    );
    expect(saved.content).toBeUndefined();
  });
});

describe('immutable device file versions', () => {
  const version = 'a'.repeat(64);
  const body = (resourceVersion = version) => new Response(JSON.stringify({ resourceVersion }));
  it.each([
    {
      api: 'writeFile',
      args: { path: 'note.txt', content: 'private' },
      targets: { path: path + '/note.txt' },
    },
    {
      api: 'editFile',
      args: { file_path: 'note.txt', old_string: 'old', new_string: 'private' },
      targets: { file_path: path + '/note.txt' },
    },
    {
      api: 'moveFiles',
      args: { items: [{ oldPath: 'note.txt', newPath: 'new.txt' }] },
      targets: { items: [{ oldPath: path + '/note.txt', newPath: path + '/new.txt' }] },
    },
  ])(
    'binds $api at registration and replays without refreshing an approval',
    async ({ api, args, targets }) => {
      const probe = vi.fn(async (_url: string, _init: RequestInit) => body());
      vi.stubGlobal('fetch', probe);
      const { current, decideOnce, claimOnce, registerOnce } = await setup(api, args);
      const [url, init] = probe.mock.calls[0];
      expect(url).toBe(deployment.LOOP_DEVICE_GATEWAY_URL + '/loop/v1/file-version');
      expect(init).toMatchObject({ method: 'POST', redirect: 'error' });
      const raw = init.body as string;
      expect(JSON.parse(raw)).toEqual({
        api,
        args: targets,
        __loopDirectory: { path, root: path },
      });
      const { payload } = await jwtVerify(
        new Headers(init.headers).get('authorization')!.slice(7),
        new TextEncoder().encode(deployment.LOOP_GATEWAY_JWT_SECRET),
        { issuer: 'urn:lobehub:loop', audience: 'urn:lobehub:loop:file-version' },
      );
      expect(payload).toMatchObject({ sub: userId, deviceId, bodyDigest: sha256(raw) });
      expect(payload.exp! - payload.iat!).toBe(30);
      expect(payload).not.toHaveProperty('deviceOwnerId');
      probe.mockImplementation(async () => body('b'.repeat(64)));
      await registerOnce();
      expect((await current()).pendingActions[0]).toMatchObject({
        workingDirectory: path,
        resourceVersion: version,
      });
      expect(
        (await pendingActions(db, deployment, { userId }, { topicId })).items[0].action
          .resourceVersion,
      ).toBe(version);
      await expect(decideOnce()).rejects.toThrow();
      await expect(decideOnce('b'.repeat(64))).rejects.toThrow();
      await decideOnce(version);
      const delivery = await claimOnce();
      expect(JSON.parse(delivery.deviceArgumentsJson!).__loopDirectory).toEqual({
        path,
        root: path,
        resourceVersion: version,
      });
      expect((await claimOnce()).deviceArgumentsJson).toBeUndefined();
      expect(probe).toHaveBeenCalledTimes(1);
    },
  );
  it.each([false, true])('blocks unversioned historical writes (approved=%s)', async (approved) => {
    vi.stubGlobal('fetch', async () => body());
    const { turnId, decideOnce, claimOnce } = await setup('writeFile', {
      path: 'note.txt',
      content: 'new',
    });
    if (approved) await decideOnce(version);
    await withLockedTurn(db, deployment, turnId, (turn) =>
      changeTool(turn.db, actionId, { resourceVersion: null }, turnId),
    );
    await expect(approved ? claimOnce() : decideOnce(version)).rejects.toThrow();
    expect((await readTool(db, turnId, actionId))!.dispatchedAt ?? null).toBeNull();
  });
  it.each([
    { api: 'writeFile', args: { path: 'x'.repeat(4097), content: 'private' } },
    {
      api: 'moveFiles',
      args: {
        items: Array.from({ length: 33 }, (_, i) => ({ newPath: 'b' + i, oldPath: 'a' + i })),
      },
    },
  ])('rejects oversized $api requests before reaching the device', async ({ api, args }) => {
    const probe = vi.fn(async () => body());
    vi.stubGlobal('fetch', probe);
    await expect(setup(api, args)).rejects.toThrow();
    expect(probe).not.toHaveBeenCalled();
  });
  it('revalidates the grant after reading device metadata and before revealing the group', async () => {
    vi.stubGlobal('fetch', async () => {
      await db.update(devices).set({ defaultCwd: '/next' }).where(eq(devices.deviceId, deviceId));
      return body();
    });
    const { turnId, current } = await setup('writeFile', { path: 'note.txt', content: 'new' });
    // The model learns that its tool changed. Nobody is asked to approve it.
    const refused = (await readTool(db, turnId, actionId))!;
    expect(refused).toMatchObject({ status: 'rejected', blockedError: { code: 'TOOL_CHANGED' } });
    expect(refused.resourceVersion ?? null).toBeNull();
    expect((await current()).pendingActions).toEqual([]);
  });
  it.each([200, 403])(
    'fails closed before registration if version proof is invalid (%s)',
    async (status) => {
      vi.stubGlobal(
        'fetch',
        async () =>
          new Response(JSON.stringify({ resourceVersion: version, private: 'hidden' }), { status }),
      );
      await expect(setup('writeFile', { path: 'note.txt', content: 'new' })).rejects.toThrow(
        'File version unavailable',
      );
      expect([...runtimeFixture.values.values()].some((rows) => rows.has('tool:' + actionId))).toBe(
        false,
      );
    },
  );
});
