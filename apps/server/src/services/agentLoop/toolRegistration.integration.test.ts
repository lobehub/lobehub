import './runtime.testHelper';

import { create } from '@bufbuild/protobuf';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import { UserModel } from '@/database/models/user';
import {
  agentInterventions,
  agentOperations,
  agents,
  messagePlugins,
  messages,
  users,
} from '@/database/schemas';
import {
  ClaimRequestSchema,
  RegisterRequestSchema,
} from '@/server/modules/AgentLoop/proto/action_pb';
import { SyncRequestSchema } from '@/server/modules/AgentLoop/proto/control_pb';
import { SaveProgressRequestSchema } from '@/server/modules/AgentLoop/proto/dispatch_pb';
import type { Plan } from '@/server/modules/AgentLoop/proto/plan_pb';

import { claim, register } from './actions';
import { listTurnTools } from './execution/toolRequests';
import { saveProgress } from './progress';
import { sha256 } from './state';
import { decideForOwner } from './successor';
import { withLockedTurn } from './transaction';
import { createAdmissionFixture, createTurnFixture, workerProfile } from './turnFixture';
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

// Only discovery is simulated. Row clocks, projection and refresh are real.
type Tool = { parameters?: object; required?: boolean };
let catalog: Record<string, Tool> = {};
vi.mock('../aiAgent/pipeline/toolDiscovery', () => ({
  discoverTools: async () => ({
    toolsResult: { enabledToolIds: Object.keys(catalog) },
    tools: Object.entries(catalog).map(([name, tool]) => ({
      type: 'function',
      function: {
        name: name + '____write____mcp',
        parameters: tool.parameters ?? { type: 'object' },
      },
    })),
    toolManifestMap: Object.fromEntries(
      Object.entries(catalog).map(([name, tool]) => [
        name,
        {
          identifier: name,
          type: 'mcp',
          api: [{ name: 'write', humanIntervention: tool.required ? 'required' : undefined }],
        },
      ]),
    ),
    toolSourceMap: Object.fromEntries(Object.keys(catalog).map((name) => [name, 'mcp'])),
    toolExecutorMap: {},
  }),
}));

const db = await getTestDB();
const agentId = 'loop-register-agent';
const userId = 'loop-register-user';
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
const send = createAdmissionFixture(
  db,
  deployment,
  userId,
  agentId,
  'tpc_loop_register',
  'msg_loop_register_user',
  'msg_loop_register_reply',
);
const fixture = createTurnFixture({ db, deployment, send, store, userId });

beforeEach(async () => {
  catalog = { a: {} };
  await db.insert(users).values({ id: userId });
  await db
    .insert(agents)
    .values({ id: agentId, userId, chatConfig: { newTopicHarness: 'go-v1' }, plugins: ['a'] });
});
afterEach(async () => {
  await db.delete(agentOperations).where(eq(agentOperations.userId, userId));
  await db.delete(users).where(eq(users.id, userId));
});

type Call = { name: string; args: string };
async function start(
  tools: Record<string, Tool>,
  approvalMode: 'allow-list' | 'manual' = 'manual',
) {
  catalog = tools;
  const { turnId, acquired, dispatch } = await fixture(false, {
    disableTools: false,
    userInterventionConfig: { approvalMode },
  });
  await dispatch();
  const plan = acquired.plan!;
  const propose = (calls: Call[], using: Plan = plan) => {
    const proposals = calls.map(({ name, args }, index) => {
      const tool = using.tools.find((item) => item.name === name);
      return {
        actionId: 'action-' + index,
        attemptId: 'model-1',
        originTurn: turnId,
        ownerTurn: turnId,
        iterationNo: 1,
        dispatchId: 'dispatch-' + index,
        target: tool?.target ?? '',
        definitionVersion: tool?.version ?? 0n,
        deadlineMs: BigInt(Date.now() + 120000),
        argsDigest: Buffer.from(sha256(args), 'hex'),
        call: { index, id: 'call-' + index, name, argumentsJson: args },
      };
    });
    const request = create(SaveProgressRequestSchema, {
      turnId,
      epoch: acquired.epoch,
      historyRev: acquired.historyRev,
      registrationId: 'reg',
      versions: using.versions,
      proposals,
      run: {
        attemptId: 'model-1',
        iterationNo: 1,
        requestKey: 'request1',
        model: acquired.model,
        provider: acquired.provider,
        response: { role: 'assistant', id: 'response-1', toolCalls: proposals.map((p) => p.call) },
      },
    });
    return { proposals, request, save: () => saveProgress(db, deployment, request) };
  };
  const sync = () =>
    store.sync(
      create(SyncRequestSchema, {
        turnId,
        epoch: acquired.epoch,
        lastApplied: 1n,
        historyRev: acquired.historyRev,
        workerId: 'worker',
        versions: plan.versions,
      }),
    );
  return { turnId, plan, propose, sync };
}
const card = async (callId: string) =>
  (
    await db
      .select({
        content: messages.content,
        error: messagePlugins.error,
        apiName: messagePlugins.apiName,
        identifier: messagePlugins.identifier,
        intervention: messagePlugins.intervention,
      })
      .from(messagePlugins)
      .innerJoin(messages, eq(messages.id, messagePlugins.id))
      .where(eq(messagePlugins.toolCallId, callId))
  )[0];
const write = (name: string) => name + '____write____mcp';

describe('tool registration', () => {
  it.each([
    'https://json-schema.org/draft/2020-12/schema',
    'https://json-schema.org/draft/2019-09/schema',
    'http://json-schema.org/draft-07/schema#',
    undefined,
  ])('accepts valid arguments under the dialect the tool declares (%s)', async ($schema) => {
    const parameters = { $schema, type: 'object', properties: { n: { type: 'number' } } };
    const { propose } = await start({ a: { parameters } });
    const { actions } = await propose([{ name: write('a'), args: '{"n":1}' }]).save();
    expect(actions[0].status).toBe('approved');
  });

  it('explains invalid arguments to the model', async () => {
    const parameters = {
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      type: 'object',
      properties: { n: { type: 'number' } },
    };
    const { propose } = await start({ a: { parameters } });
    const { actions } = await propose([
      { name: write('a'), args: '{"n":1}' },
      { name: write('a'), args: '{"n":"x"}' },
    ]).save();
    expect(actions.map((a) => a.status)).toEqual(['approved', 'rejected']);
    expect(actions[1].decisionContent).toContain('/n must be number');
  });

  it('lets the server validate a schema that cannot be compiled', async () => {
    const { propose } = await start({
      a: { parameters: { type: 'object', properties: { n: { $ref: 'https://x.test/n.json' } } } },
    });
    const { actions } = await propose([{ name: write('a'), args: '{"n":1}' }]).save();
    expect(actions[0].status).toBe('approved');
  });

  it('answers unusable calls without failing the rest of the group', async () => {
    const { turnId, propose } = await start({
      a: { parameters: { type: 'object', properties: { n: {} }, required: ['n'] } },
      b: {},
    });
    const { request, save, proposals } = propose([
      { name: 'missing____run', args: '{}' },
      { name: write('a'), args: '{"n":' },
      { name: write('a'), args: '' },
      { name: write('b'), args: '' },
    ]);
    const { actions } = await save();
    expect(actions.map((a) => a.status)).toEqual(['rejected', 'rejected', 'rejected', 'approved']);
    expect(actions.map((a) => a.proposal)).toEqual(request.proposals);
    expect(actions[0].decisionContent).toContain('missing____run');
    expect(actions[1].decisionContent).toContain('The received arguments string was:\n{"n":');
    expect(actions[2].decisionContent).toContain('empty arguments string');
    // A lost response is replayed even though no definition matches the call.
    expect((await save()).actions).toEqual(actions);
    const { epoch, registrationId, versions } = request;
    const again = create(RegisterRequestSchema, {
      turnId,
      epoch,
      registrationId,
      versions,
      proposals,
    });
    const replayed = await withLockedTurn(db, deployment, turnId, (turn) => register(turn, again));
    expect(replayed.actions).toEqual(actions);
    expect(await card('call-0')).toMatchObject({
      content: actions[0].decisionContent,
      error: { code: 'TOOL_NOT_FOUND' },
      identifier: 'missing',
      apiName: 'run',
      intervention: null,
    });
    expect(await card('call-1')).toMatchObject({ error: { code: 'TRUNCATED_ARGUMENTS' } });
  });

  it('records the approval mode that asked for consent', async () => {
    const { turnId, propose } = await start({ a: { required: true } }, 'allow-list');
    await propose([{ name: write('a'), args: '{}' }]).save();
    const rows = await db
      .select({ mode: agentInterventions.approvalMode })
      .from(agentInterventions)
      .where(eq(agentInterventions.operationId, turnId));
    expect(rows).toEqual([{ mode: 'allow-list' }]);
  });
});

describe('a plan that changes while the model is answering', () => {
  const revoke = async (tools: Record<string, Tool>) => {
    catalog = tools;
    await db
      .update(agents)
      .set({ plugins: Object.keys(tools) })
      .where(eq(agents.id, agentId));
  };

  it('answers calls to replaced tools and keeps the turn running', async () => {
    const { plan, propose, sync } = await start({ a: {}, b: {} });
    await revoke({ b: {} });
    const { save } = propose([{ name: write('a'), args: '{}' }]);
    const { actions } = await save();
    expect(actions[0]).toMatchObject({ status: 'rejected', executor: plan.tools[0].executor });
    expect(actions[0].decisionContent).toContain('changed before this call ran');
    expect((await save()).actions).toEqual(actions);
    expect((await sync()).plan?.tools.map((t) => t.namespace)).toEqual(['b']);
  });

  it('keeps calls valid when only personal preferences change', async () => {
    const { turnId, propose } = await start({ a: { required: true } });
    const user = new UserModel(db, userId);
    await user.updateSetting({ tts: { openAI: { sttModel: 'whisper-1' } } } as never);
    const { actions } = await propose([{ name: write('a'), args: '{}' }]).save();
    expect(actions[0].status).toBe('pending');
    await user.mergeToolInterventionSetting({ appendAllowList: ['a/write'] });
    await decideForOwner(
      db,
      deployment,
      turnId,
      'action-0',
      { version: 1, decision: 'approve', commandId: 'approve' },
      userId,
      async () => {},
    );
    expect((await claimOnce(turnId, actions[0], 2n)).action?.status).toBe('claimed');
  });

  it('returns an expired action instead of an error when it can no longer be claimed', async () => {
    const { turnId, propose } = await start({ a: {}, b: {} });
    const { actions } = await propose([{ name: write('a'), args: '{}' }]).save();
    expect(actions[0].status).toBe('approved');
    await revoke({ b: {} });
    const result = await claimOnce(turnId, actions[0], 1n);
    expect(result).toMatchObject({
      action: { status: 'expired', version: 2n, proposal: actions[0].proposal },
      alreadyDispatched: true,
      grant: '',
    });
    expect(result.action?.decisionContent).toContain('changed before this call ran');
    expect(await listTurnTools(db, turnId)).toMatchObject([
      { status: 'expired', dispatchedAt: null },
    ]);
  });
});

const claimOnce = (
  turnId: string,
  action: Awaited<ReturnType<typeof saveProgress>>['actions'][number],
  version: bigint,
) =>
  withLockedTurn(db, deployment, turnId, (turn) =>
    claim(
      turn,
      deployment,
      create(ClaimRequestSchema, {
        turnId,
        epoch: 1n,
        claimId: 'claim',
        actionId: action.proposal!.actionId,
        version,
        executor: action.executor,
        target: action.proposal!.target,
        argsDigest: action.proposal!.argsDigest,
        dispatchId: action.proposal!.dispatchId,
      }),
    ),
  );
