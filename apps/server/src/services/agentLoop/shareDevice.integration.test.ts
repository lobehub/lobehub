import './runtime.testHelper';

import { create } from '@bufbuild/protobuf';
import { Code } from '@connectrpc/connect';
import { LocalSystemIdentifier } from '@lobechat/builtin-tool-local-system';
import { RemoteDeviceIdentifier } from '@lobechat/builtin-tool-remote-device';
import { RequestTrigger } from '@lobechat/types';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import {
  agentOperations,
  agents,
  type AgentShareConfig,
  agentShares,
  devices,
  userConnectors,
  userConnectorTools,
  users,
} from '@/database/schemas';
import { ClaimRequestSchema } from '@/server/modules/AgentLoop/proto/action_pb';
import { SaveProgressRequestSchema } from '@/server/modules/AgentLoop/proto/dispatch_pb';

import { claim } from './actions';
import { readTool } from './execution/toolRequests';
import { saveProgress } from './progress';
import { sha256 } from './state';
import { withLockedTurn } from './transaction';
import { createAdmissionFixture, createTurnFixture, workerProfile } from './turnFixture';
import { TurnStore } from './turnStore';

const listDevices = vi.hoisted(() => vi.fn());
vi.mock('./delivery', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  viewService: () => ({ listDevices }),
}));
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
      'child.v1',
      'code.v1',
      'visitor.v1',
      'device.v1',
      'device-directory.v1',
      'mcp.device.v1',
    ]),
  ),
}));
vi.mock('@/server/services/agentSignal', () => ({ enqueueAgentSignalSourceEvent: vi.fn() }));
vi.mock('@/server/utils/scheduleAfterResponse', () => ({ afterUnscoped: vi.fn() }));

const db = await getTestDB();
const userId = 'loop-share-device-owner';
const visitorUserId = 'loop-share-device-visitor';
const agentId = 'agt_loop_share_device';
const topicId = 'tpc_loop_share_device';
const deviceId = 'creator-laptop';
const target = 'mcp-on-laptop';
const deployment = {
  LOOP_DEPLOYMENT_ID: 'share-device',
  LOOP_DEVICE_GATEWAY_URL: 'http://localhost:10003',
  LOOP_DEVICE_RECEIPT_TOKEN: 'r'.repeat(32),
  LOOP_ENABLED_AGENTS: [agentId],
  LOOP_ENABLED_USERS: [userId],
  LOOP_GATEWAY_JWT_SECRET: 'g'.repeat(32),
  LOOP_GATEWAY_URL: 'http://localhost:10001',
  LOOP_SERVICE_TOKEN: 's'.repeat(32),
  LOOP_WORKER_URL: 'http://localhost:10002',
};
const store = new TurnStore(db, deployment);
const agencyConfig = { boundDeviceId: deviceId, executionTarget: 'device' as const };
const fixture = createTurnFixture({
  db,
  deployment,
  send: createAdmissionFixture(
    db,
    deployment,
    userId,
    agentId,
    topicId,
    'msg_share_device_user',
    'msg_share_device_assistant',
    { agencyConfig, chatConfig: { toolMode: 'custom' }, plugins: [target, LocalSystemIdentifier] },
  ),
  store,
  userId,
  workerFeatures: ['device.v1', 'device-directory.v1', 'mcp.device.v1'],
});

beforeEach(async () => {
  vi.stubEnv('KEY_VAULTS_SECRET', Buffer.alloc(32, 42).toString('base64'));
  listDevices.mockReset().mockResolvedValue({
    items: [
      {
        deviceId,
        authority: 'go',
        capabilitiesJson: '{"loopMcpV1":true,"loopDirectoryV1":true}',
        platform: 'linux',
        routeVersion: 3n,
        sessionEpoch: 1n,
      },
    ],
  });
  await db.insert(users).values([{ id: userId }, { id: visitorUserId }]);
  await db.insert(agents).values({
    agencyConfig,
    chatConfig: { newTopicHarness: 'go-v1', toolMode: 'custom' },
    id: agentId,
    model: 'model',
    plugins: [target, LocalSystemIdentifier],
    provider: 'provider',
    userId,
  });
  await db.insert(devices).values({
    defaultCwd: '/home/creator/project',
    deviceId,
    identitySource: 'machine-id',
    platform: 'linux',
    userId,
  });
  const [{ id }] = await db
    .insert(userConnectors)
    .values({
      agentId,
      identifier: target,
      mcpConnectionType: 'http',
      mcpServerUrl: 'http://127.0.0.1:8000/mcp',
      metadata: { boundDeviceId: deviceId, connectVia: 'device' },
      name: 'MCP on the laptop',
      sourceType: 'custom',
      status: 'connected',
      userId,
    })
    .returning({ id: userConnectors.id });
  await db.insert(userConnectorTools).values({
    crudType: 'read',
    inputSchema: { type: 'object' },
    permission: 'auto',
    toolName: 'ask',
    userConnectorId: id,
    userId,
  });
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await db.delete(agentOperations).where(eq(agentOperations.userId, userId));
  await db.delete(users).where(eq(users.id, userId));
  await db.delete(users).where(eq(users.id, visitorUserId));
});

const toolGrants = [{ identifier: target }];
async function open(deviceAccess: AgentShareConfig['deviceAccess']) {
  const shareConfig = { deviceAccess, toolGrants };
  const [share] = await db
    .insert(agentShares)
    .values({ agentId, shareConfig, visibility: 'link' })
    .returning({ shareId: agentShares.id });
  const turn = await fixture(false, {
    deviceId,
    disableTools: false,
    interactiveStart: false,
    shareGate: {
      ...share,
      agentId,
      canUseDevice: deviceAccess === 'everyone',
      shareConfig,
      visitorUserId,
    },
    trigger: RequestTrigger.AgentShare,
    userInterventionConfig: { approvalMode: 'auto-run' },
  });
  await turn.dispatch();
  return { ...turn, plan: turn.acquired.plan!, shareId: share.shareId };
}

describe('the device of a shared agent', () => {
  it('gives the visitor the tools of the device the agent runs on, never a choice of device', async () => {
    const { plan } = await open('everyone');
    const spaces = new Set(plan.tools.map((tool) => tool.namespace));
    expect(spaces).toContain(LocalSystemIdentifier);
    expect(spaces).toContain(target);
    expect(spaces).not.toContain(RemoteDeviceIdentifier);
    const onDevice = plan.tools.filter((tool) => tool.executor === 'device');
    expect(new Set(onDevice.map((tool) => tool.target))).toEqual(new Set([deviceId]));
  });

  it('gives nothing on the device without that permission', async () => {
    const { plan } = await open('none');
    expect(plan.tools.filter((tool) => tool.executor === 'device')).toEqual([]);
    expect(plan.tools.some((tool) => tool.namespace === target)).toBe(false);
  });

  it('gives no sub-agent and no code mode', async () => {
    const { plan } = await open('everyone');
    expect(plan.tools.filter((tool) => ['child', 'code'].includes(tool.executor))).toEqual([]);
  });

  it.each([true, false])(
    'checks the permission again before each call (still allowed=%s)',
    async (kept) => {
      const { acquired, plan, shareId, turnId } = await open('everyone');
      const calls = ['readFile', 'ask'].map((apiName, index) => {
        const tool = plan.tools.find((item) => item.apiName === apiName)!;
        const argumentsJson = apiName === 'readFile' ? '{"path":"notes.md"}' : '{}';
        const argsDigest = Buffer.from(sha256(argumentsJson), 'hex');
        const call = { argumentsJson, id: 'call-' + index, index, name: tool.name };
        return { actionId: 'action-' + index, argsDigest, call, tool };
      });
      const { actions } = await saveProgress(
        db,
        deployment,
        create(SaveProgressRequestSchema, {
          epoch: 1n,
          historyRev: acquired.historyRev,
          proposals: calls.map(({ actionId, argsDigest, call, tool }) => ({
            actionId,
            argsDigest,
            attemptId: 'model-1',
            call,
            deadlineMs: BigInt(Date.now() + 120_000),
            definitionVersion: tool.version,
            dispatchId: 'dispatch-' + actionId,
            iterationNo: 1,
            originTurn: turnId,
            ownerTurn: turnId,
            target: tool.target,
          })),
          registrationId: 'share-device',
          run: {
            attemptId: 'model-1',
            iterationNo: 1,
            model: acquired.model,
            provider: acquired.provider,
            requestKey: 'request1',
            response: { id: 'first', role: 'assistant', toolCalls: calls.map(({ call }) => call) },
          },
          turnId,
          versions: plan.versions,
        }),
      );
      expect(actions.map(({ status }) => status)).toEqual(['approved', 'approved']);

      if (!kept)
        await db
          .update(agentShares)
          .set({ shareConfig: { deviceAccess: 'none', toolGrants } })
          .where(eq(agentShares.id, shareId));

      for (const { actionId, argsDigest, tool } of calls) {
        const attempt = withLockedTurn(db, deployment, turnId, (turn) =>
          claim(
            turn,
            deployment,
            create(ClaimRequestSchema, {
              actionId,
              argsDigest,
              claimId: 'claim-' + actionId,
              epoch: 1n,
              executor: tool.executor,
              target: tool.target,
              turnId,
              version: 1n,
            }),
          ),
        );
        if (kept) expect((await attempt).grant).toBeTruthy();
        else await attempt.catch((error) => expect(error.code).toBe(Code.PermissionDenied));
        expect((await readTool(db, turnId, actionId))!.status).toBe(kept ? 'claimed' : 'expired');
      }
    },
  );
});
