import './runtime.testHelper';

import { create } from '@bufbuild/protobuf';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import { UserModel } from '@/database/models/user';
import { agentOperations, agents, users } from '@/database/schemas';
import {
  ClaimRequestSchema,
  RegisterRequestSchema,
} from '@/server/modules/AgentLoop/proto/action_pb';
import { ToolCallSchema } from '@/server/modules/AgentLoop/proto/plan_pb';

import { claim, decide, register } from './actions';
import { inheritApprovalPreference } from './approvalPreference';
import { readTool } from './execution/toolRequests';
import { evaluateIntervention, frozenIntervention } from './intervention';
import { readLaunch } from './planProjection';
import { decideForOwner, deliverDecision } from './successor';
import { readPlan, withLockedTurn } from './transaction';
import {
  createAdmissionFixture,
  createTurnFixture,
  registerBrowserFixture,
  workerProfile,
} from './turnFixture';
import { TurnStore } from './turnStore';

vi.mock('./capabilities', async (original) => ({
  ...(await original<object>()),
  negotiate: vi.fn(async () =>
    workerProfile([
      'turn.v1',
      'sync.v1',
      'park.v1',
      'view.v1',
      'context.v1',
      'trace.v1',
      'actions.v1',
      'tools.v1',
      'switch.v1',
    ]),
  ),
}));
vi.mock('@/server/utils/scheduleAfterResponse', () => ({ afterUnscoped: vi.fn() }));

const db = await getTestDB();
const agentId = 'loop-prefs-agent';
const userId = 'loop-prefs-user';
const deployment = {
  LOOP_DEPLOYMENT_ID: 'test',
  LOOP_ENABLED_AGENTS: [agentId],
  LOOP_ENABLED_USERS: [userId],
  LOOP_GATEWAY_JWT_SECRET: 'g'.repeat(32),
  LOOP_GATEWAY_URL: 'http://localhost:10001',
  LOOP_SERVICE_TOKEN: 's'.repeat(32),
  LOOP_WORKER_URL: 'http://localhost:10002',
};
const store = new TurnStore(db, deployment);
const topicId = 'tpc_loop_prefs';
const userMessageId = 'msg_loop_prefs_user';
const reply = 'msg_loop_prefs_reply';
const send = createAdmissionFixture(db, deployment, userId, agentId, topicId, userMessageId, reply);
const fixture = createTurnFixture({ db, deployment, send, store, userId });

beforeEach(async () => {
  await db.insert(users).values({ id: userId });
  await db.insert(agents).values({ id: agentId, userId, chatConfig: { newTopicHarness: 'go-v1' } });
});
afterEach(async () => {
  await db.delete(agentOperations).where(eq(agentOperations.userId, userId));
  await db.delete(users).where(eq(users.id, userId));
});

const preferences = new UserModel(db, userId);
const approve = { version: 1, decision: 'approve', commandId: 'approve-card' } as const;
const attempt = async (id: string) => {
  const { plan } = await readLaunch(db, id);
  const tool = plan.tools.find((item) => item.name === 'read')!;
  return evaluateIntervention(
    plan,
    tool,
    create(ToolCallSchema, { name: 'read', argumentsJson: '{}' }),
  );
};

describe('owner intervention preferences at a continuation', () => {
  it.each([{ appendAllowList: ['reader/read'] }, { approvalMode: 'auto-run' as const }])(
    'uses the remembered setting on future calls only %#',
    async (setting) => {
      await preferences.mergeToolInterventionSetting(setting);
      const { turnId, actionId, argsDigest, acquired } = await registerBrowserFixture(
        db,
        deployment,
        fixture,
      );
      expect((await attempt(turnId)).status).toBe('pending');
      const resolution = await withLockedTurn(db, deployment, turnId, (turn) =>
        decide(turn, actionId, approve, userId),
      );
      await deliverDecision(db, deployment, resolution.eventId!);
      expect((await attempt(turnId)).status).toBe('approved');
      const after = (await readLaunch(db, turnId)).plan.interventionJson;
      const request = create(ClaimRequestSchema, {
        turnId,
        epoch: 1n,
        claimId: 'claim',
        actionId,
        version: 2n,
        executor: 'browser',
        target: 'reader',
        argsDigest,
      });
      const granted = await withLockedTurn(db, deployment, turnId, (turn) =>
        claim(turn, deployment, request, true),
      );
      expect(granted.alreadyDispatched).toBe(false);
      const nextGroup = create(RegisterRequestSchema, {
        turnId,
        epoch: 1n,
        registrationId: 'next',
        versions: acquired.plan?.versions,
        proposals: [0, 1].map((index) => ({
          actionId: actionId + '-' + index,
          dispatchId: 'dispatch-' + index,
          originTurn: turnId,
          ownerTurn: turnId,
          iterationNo: 2,
          target: 'reader',
          deadlineMs: BigInt(Date.now() + 60000),
          definitionVersion: 1n,
          argsDigest,
          call: { index, id: 'call-' + index, name: 'read', argumentsJson: '{}' },
        })),
      });
      const next = await withLockedTurn(db, deployment, turnId, (turn) =>
        register(turn, nextGroup),
      );
      expect(next.actions.map((action) => action.status)).toEqual(['approved', 'approved']);
      await preferences.mergeToolInterventionSetting({ appendAllowList: ['other/writer'] });
      await withLockedTurn(db, deployment, turnId, (turn) =>
        inheritApprovalPreference(turn, turn, userId, resolution.eventId!),
      );
      expect((await readLaunch(db, turnId)).plan.interventionJson).toBe(after);
    },
  );
  const claimApproved = (turnId: string, actionId: string, argsDigest: Uint8Array) =>
    withLockedTurn(db, deployment, turnId, (turn) =>
      claim(
        turn,
        deployment,
        create(ClaimRequestSchema, {
          turnId,
          epoch: 1n,
          claimId: 'claim',
          actionId,
          version: 2n,
          executor: 'browser',
          target: 'reader',
          argsDigest,
        }),
        true,
      ),
    );
  // "Don't ask again" saves the allow list first and then approves the call.
  it('runs the approved call after its tool is added to the allow list', async () => {
    await preferences.mergeToolInterventionSetting({ approvalMode: 'manual' });
    const { turnId, actionId, argsDigest } = await registerBrowserFixture(db, deployment, fixture);
    await preferences.mergeToolInterventionSetting({ appendAllowList: ['reader/read'] });
    const resolution = await withLockedTurn(db, deployment, turnId, (turn) =>
      decide(turn, actionId, approve, userId),
    );
    await deliverDecision(db, deployment, resolution.eventId!);
    expect((await attempt(turnId)).status).toBe('approved');
    expect(await claimApproved(turnId, actionId, argsDigest)).toMatchObject({
      action: { status: 'claimed' },
      alreadyDispatched: false,
    });
  });
  it('fences a pending tool whose permission was withdrawn and restored', async () => {
    await preferences.mergeToolInterventionSetting({ approvalMode: 'manual' });
    const { turnId, actionId, argsDigest } = await registerBrowserFixture(db, deployment, fixture);
    const original = await preferences.getUserSettings();
    await preferences.updateSetting({ tool: { uninstalledBuiltinTools: ['reader'] } });
    await preferences.updateSetting({ tool: original?.tool });
    const resolution = await withLockedTurn(db, deployment, turnId, (turn) =>
      decide(turn, actionId, approve, userId),
    );
    expect(resolution.eventId).toBeUndefined();
    expect(await readTool(db, turnId, actionId)).toMatchObject({
      status: 'expired',
      dispatchedAt: null,
    });
    await expect(claimApproved(turnId, actionId, argsDigest)).rejects.toThrow('REVOKED');
  });
  it('moves remembered preferences into an authorized successor without rewriting its parent', async () => {
    await preferences.mergeToolInterventionSetting({ appendAllowList: ['reader/read'] });
    const { turnId, actionId, commit } = await registerBrowserFixture(
      db,
      deployment,
      fixture,
      false,
    );
    await commit(1n);
    const next = await decideForOwner(
      db,
      deployment,
      turnId,
      actionId,
      approve,
      userId,
      async () => {},
    );
    expect(next.turnId).not.toBe(turnId);
    expect((await attempt(next.turnId)).status).toBe('approved');
    expect((await attempt(turnId)).status).toBe('pending');
  });
  it('never imports another actor, a visitor owner or an unrelated workspace preference', async () => {
    await preferences.mergeToolInterventionSetting({ approvalMode: 'auto-run' });
    const { turnId } = await registerBrowserFixture(db, deployment, fixture);
    await withLockedTurn(db, deployment, turnId, async (turn) => {
      await inheritApprovalPreference(turn, turn, 'other', 'actor');
      const shared = {
        ...turn,
        state: {
          ...turn.state,
          agentShare: { agentId, shareId: 'shared', visitorUserId: 'visitor' },
        },
      };
      await inheritApprovalPreference(shared, shared, userId, 'visitor');
      const channel = {
        ...turn,
        row: {
          ...turn.row,
          appContext: {
            channelBinding: {
              version: 1 as const,
              executionUserId: userId,
              requesterId: 'foreign',
              kind: 'sponsored' as const,
            },
          },
        },
      };
      await inheritApprovalPreference(channel, channel, userId, 'channel');
      const foreign = { ...turn, row: { ...turn.row, workspaceId: 'other' } };
      await expect(inheritApprovalPreference(turn, foreign, userId, 'workspace')).rejects.toThrow(
        'REVOKED',
      );
      expect(frozenIntervention(await readPlan(turn))).toEqual({ approvalMode: 'manual' });
    });
  });
});
