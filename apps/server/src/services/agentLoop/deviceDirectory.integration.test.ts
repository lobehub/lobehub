import { create } from '@bufbuild/protobuf';
import { LocalSystemIdentifier, LocalSystemManifest } from '@lobechat/builtin-tool-local-system';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import {
  agentLoopActions,
  agentLoopAdmissions,
  agentOperations,
  agents,
  devices,
  topics,
  users,
} from '@/database/schemas';
import {
  ClaimRequestSchema,
  RegisterRequestSchema,
} from '@/server/modules/AgentLoop/proto/action_pb';
import { ToolDefinitionSchema } from '@/server/modules/AgentLoop/proto/plan_pb';

import { claim, decide, register } from './actions';
import { bindDeviceDirectory, directoryFeature } from './deviceDirectory';
import { storePlan } from './plan';
import { PlanChanged } from './sources';
import { sha256 } from './state';
import { readPlanBundle, withLockedTurn } from './transaction';
import { createAdmissionFixture, createTurnFixture, workerProfile } from './turnFixture';
import { TurnStore } from './turnStore';
import { pendingActions, snapshot } from './views';

vi.mock('@/business/server/agent-run/runConcurrency', () => ({
  acquireAgentRunSlot: vi.fn(async () => ({ acquired: true })),
  rebindAgentRunSlot: vi.fn(),
  releaseAgentRunSlot: vi.fn(),
  renewAgentRunSlot: vi.fn(),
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
  await db.insert(agents).values({ id: agentId, userId });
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
  await db.delete(agentLoopAdmissions).where(eq(agentLoopAdmissions.userId, userId));
  await db.delete(agentOperations).where(eq(agentOperations.userId, userId));
  await db.delete(users).where(eq(users.id, userId));
});

async function setup(
  apiName = 'readFile',
  args: Record<string, unknown> = { path: 'docs/info.txt', cwd: '/not-authorized' },
  directories = new Set([deviceId]),
) {
  const { turnId, dispatch } = await fixture();
  await dispatch();
  const argumentsJson = JSON.stringify(args);
  const argsDigest = Buffer.from(sha256(argumentsJson), 'hex');
  const name = 'lobe-local-system____' + apiName + '____builtin';
  const tool = create(ToolDefinitionSchema, {
    name,
    namespace: LocalSystemIdentifier,
    apiName,
    executor: 'device',
    target: deviceId,
    scopes: ['builtin', 'builtin'],
    schemaJson: JSON.stringify(
      LocalSystemManifest.api.find((api) => api.name === apiName)!.parameters,
    ),
    approvalRequired: true,
    waitInTurn: true,
    version: 1n,
    timeoutMs: 60000n,
  });
  await withLockedTurn(db, deployment, turnId, async (turn) => {
    const { plan, sources } = await readPlanBundle(turn);
    if (!sources || !turn.state.branchId) throw new Error('missing fixture plan');
    plan.tools = [tool];
    plan.features.push(directoryFeature);
    const input = {
      resolvedAgentId: agentId,
      agentConfig: { agencyConfig: { localSandbox: true } },
    } as Parameters<typeof bindDeviceDirectory>[1];
    sources.deviceDirectory = await bindDeviceDirectory(
      { db: turn.db, userId },
      input,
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
    return register(
      turn,
      create(RegisterRequestSchema, {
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
            runNo: 1,
            deadlineMs: BigInt(Date.now() + 60000),
            definitionVersion: tool.version,
            dispatchId: 'dispatch-dir',
            argsDigest,
            call: { id: 'call', name, argumentsJson },
          },
        ],
      }),
    );
  });
  const decideOnce = () =>
    withLockedTurn(db, deployment, turnId, (turn) =>
      decide(turn, actionId, { commandId: 'approve', decision: 'approve', version: 1 }, userId),
    );
  const claimOnce = () =>
    withLockedTurn(db, deployment, turnId, (turn) =>
      claim(
        turn,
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
      ),
    );
  const current = () =>
    withLockedTurn(db, deployment, turnId, (turn) => snapshot(turn, deployment, { userId }));
  return { turnId, decideOnce, claimOnce, current, argumentsJson };
}

describe('authorized directory and approval', () => {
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
      const { decideOnce, claimOnce, current } = await setup();
      if (approved) await decideOnce();
      await db.update(devices).set({ defaultCwd: '/next' }).where(eq(devices.deviceId, deviceId));
      expect((await current()).pendingActions[0].workingDirectory).toBeUndefined();
      await expect(approved ? claimOnce() : decideOnce()).rejects.toBeInstanceOf(PlanChanged);
      const [action] = await db
        .select({ sent: agentLoopActions.dispatchedAt })
        .from(agentLoopActions)
        .where(eq(agentLoopActions.id, actionId));
      expect(action.sent).toBeNull();
    },
  );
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
