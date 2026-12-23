import './runtime.testHelper';

import { create } from '@bufbuild/protobuf';
import { Code } from '@connectrpc/connect';
import { RequestTrigger } from '@lobechat/types';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import { toolCardId } from '@/database/models/agentTurn/messageLinks';
import {
  agentInterventionResolutions,
  agentOperations,
  agents,
  agentShares,
  messagePlugins,
  messages,
  userConnectors,
  userConnectorTools,
  users,
} from '@/database/schemas';
import { challenge, startDurableServer } from '@/libs/mcp/__tests__/fixtures/durableServer';
import * as loopConfiguration from '@/server/modules/AgentLoop/configuration';
import {
  ClaimRequestSchema,
  InvokeToolRequestSchema,
  ProposalSchema,
} from '@/server/modules/AgentLoop/proto/action_pb';
import { SyncRequestSchema } from '@/server/modules/AgentLoop/proto/control_pb';
import { SaveProgressRequestSchema } from '@/server/modules/AgentLoop/proto/dispatch_pb';
import type { Plan } from '@/server/modules/AgentLoop/proto/plan_pb';

import { ComposioService } from '../composio';
import { claim } from './actions';
import { readTool } from './execution/toolRequests';
import { saveProgress } from './progress';
import { decode, sha256 } from './state';
import { invokeTool } from './toolAdapter';
import { notices } from './toolNotices';
import { executeConnector } from './toolSessions/connector';
import { withLockedTurn } from './transaction';
import { createAdmissionFixture, createTurnFixture, workerProfile } from './turnFixture';
import { TurnStore } from './turnStore';
import { decideForVisitor, type VisitorDecisionParams } from './visitorDecision';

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
      'visitor.v1',
    ]),
  ),
}));
vi.mock('@/server/services/agentSignal', () => ({ enqueueAgentSignalSourceEvent: vi.fn() }));
vi.mock('@/server/utils/scheduleAfterResponse', () => ({ afterUnscoped: vi.fn() }));

const db = await getTestDB();
const userId = 'loop-share-owner';
const visitorUserId = 'loop-share-visitor';
const agentId = 'agt_loop_share_tools';
const target = 'mcp-shared';
const publicUrl = 'https://mcp.example.test/mcp';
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
/** An agent with its own tool list has its tools from the start. In agent mode
 * the model activates a connector first. */
const fixtures = (toolMode: 'agent' | 'custom') =>
  createTurnFixture({
    db,
    deployment,
    send: createAdmissionFixture(
      db,
      deployment,
      userId,
      agentId,
      'tpc_loop_share_tools',
      'msg_share_user',
      'msg_share_assistant',
      { chatConfig: { toolMode }, plugins: [target, 'gmail', 'lobe-agent'] },
    ),
    store,
    userId,
  });

let server: Awaited<ReturnType<typeof startDurableServer>>;
vi.mock('@/libs/mcp/ssrf', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  mcpSsrfSafeFetch: async (url: string | URL, init: RequestInit) => {
    if (String(url) !== publicUrl && String(url) !== server.url)
      throw new Error('Only local test MCP traffic is allowed.');
    return fetch(server.url, init);
  },
}));
const calls = () => server.requests.filter((request) => request.method === 'tools/call');

let connectorId: string;
beforeEach(async () => {
  vi.stubEnv('KEY_VAULTS_SECRET', Buffer.alloc(32, 42).toString('base64'));
  await db.insert(users).values([{ id: userId }, { id: visitorUserId }]);
  await db.insert(agents).values({
    id: agentId,
    userId,
    model: 'model',
    provider: 'provider',
    chatConfig: { newTopicHarness: 'go-v1' },
    plugins: [target, 'gmail'],
  });
  [{ id: connectorId }] = await db
    .insert(userConnectors)
    .values({
      agentId,
      userId,
      identifier: target,
      name: 'shared MCP',
      sourceType: 'custom',
      mcpConnectionType: 'http',
      mcpServerUrl: publicUrl,
      status: 'connected',
    })
    .returning({ id: userConnectors.id });
  const tool = { userId, userConnectorId: connectorId, inputSchema: { type: 'object' } };
  await db.insert(userConnectorTools).values([
    { ...tool, toolName: 'ask', crudType: 'read', permission: 'auto' },
    { ...tool, toolName: 'write', crudType: 'write', permission: 'auto' },
    { ...tool, toolName: 'approve', crudType: 'write', permission: 'needs_approval' },
    { ...tool, toolName: 'withheld', crudType: 'read', permission: 'auto' },
  ]);
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await server?.close();
  await db.delete(agentOperations).where(eq(agentOperations.userId, userId));
  await db.delete(users).where(eq(users.id, userId));
  await db.delete(users).where(eq(users.id, visitorUserId));
});

const grants = [{ identifier: target, apis: ['ask', 'write', 'approve'] }];
async function open(
  toolGrants: { apis?: string[]; identifier: string }[] = grants,
  toolMode: 'agent' | 'custom' = 'custom',
  approvalMode?: 'allow-list' | 'auto-run',
) {
  await db
    .update(agents)
    .set({ chatConfig: { newTopicHarness: 'go-v1', toolMode } })
    .where(eq(agents.id, agentId));
  const shareConfig = { toolGrants };
  const [share] = await db
    .insert(agentShares)
    .values({ agentId, visibility: 'link', shareConfig })
    .returning({ shareId: agentShares.id });
  const turn = await fixtures(toolMode)(false, {
    disableTools: false,
    interactiveStart: false,
    shareGate: { ...share, agentId, canUseDevice: false, shareConfig, visitorUserId },
    trigger: RequestTrigger.AgentShare,
    ...(approvalMode && { userInterventionConfig: { approvalMode } }),
  });
  await turn.dispatch();
  return { ...turn, plan: turn.acquired.plan!, shareId: share.shareId };
}
const offered = (plan: Plan, identifier = target) =>
  plan.tools.filter((tool) => tool.namespace === identifier).map((tool) => tool.apiName);

async function propose(
  { acquired, plan, turnId }: Awaited<ReturnType<typeof open>>,
  requests: [apiName: string, args: object][],
) {
  const calls = requests.map(([apiName, args], index) => {
    const tool = plan.tools.find((item) => item.apiName === apiName)!;
    const argumentsJson = JSON.stringify(args);
    const suffix = index ? '-' + index : '';
    return {
      argsDigest: Buffer.from(sha256(argumentsJson), 'hex'),
      call: { id: 'share-call' + suffix, name: tool.name, argumentsJson, index },
      ids: { actionId: 'share-action' + suffix, dispatchId: 'share-dispatch' + suffix },
      tool,
    };
  });
  const { actions } = await saveProgress(
    db,
    deployment,
    create(SaveProgressRequestSchema, {
      turnId,
      historyRev: acquired.historyRev,
      run: {
        attemptId: 'model-1',
        iterationNo: 1,
        requestKey: 'request1',
        model: acquired.model,
        provider: acquired.provider,
        response: { id: 'first', role: 'assistant', toolCalls: calls.map(({ call }) => call) },
      },
      epoch: 1n,
      versions: plan.versions,
      registrationId: 'share-registration',
      proposals: calls.map(({ argsDigest, call, ids, tool }) => ({
        ...ids,
        attemptId: 'model-1',
        originTurn: turnId,
        ownerTurn: turnId,
        target: tool.target,
        iterationNo: 1,
        deadlineMs: BigInt(Date.now() + 120_000),
        definitionVersion: tool.version,
        argsDigest,
        call,
      })),
    }),
  );
  return calls.map((item, index) => ({ ...item, action: actions[index] }));
}
async function register(turn: Awaited<ReturnType<typeof open>>, apiName: string, args: object) {
  return (await propose(turn, [[apiName, args]]))[0];
}
async function prepare(turn: Awaited<ReturnType<typeof open>>, apiName: string, args = {}) {
  const { turnId } = turn;
  const { action, argsDigest, call, ids, tool } = await register(turn, apiName, args);
  expect(action.status).toBe('approved');
  const { grant } = await withLockedTurn(db, deployment, turnId, (locked) =>
    claim(
      locked,
      deployment,
      create(ClaimRequestSchema, {
        turnId,
        epoch: 1n,
        claimId: 'share-claim',
        actionId: ids.actionId,
        version: 1n,
        executor: tool.executor,
        target: tool.target,
        argsDigest,
      }),
    ),
  );
  return async () => {
    const request = create(InvokeToolRequestSchema, {
      ...ids,
      epoch: 1n,
      turnId,
      target: tool.target,
      call,
      definitionVersion: tool.version,
      grant,
    });
    const frames = [];
    for await (const frame of invokeTool(db, deployment, request, new AbortController().signal))
      frames.push(frame);
    const { receipt } = frames.at(-1)!;
    return { status: receipt?.status, ...JSON.parse(receipt?.resultJson ?? '{}') };
  };
}

describe('connector tools of a share visitor', () => {
  it('offers what the creator granted, and the turn waits for every approval', async () => {
    const { plan } = await open();
    expect(offered(plan)).toEqual(['approve', 'ask', 'write']);
    // A visitor has no later turn that could receive the answer.
    expect(plan.tools.every((tool) => tool.waitInTurn)).toBe(true);
  });
  it('offers nothing without a grant', async () => {
    const { plan } = await open([]);
    expect(offered(plan)).toEqual([]);
  });

  it.each(['ask', 'write'])('runs a granted tool (%s)', async (apiName) => {
    server = await startDurableServer(() => ({ content: [{ type: 'text', text: 'the answer' }] }));
    const invoke = await prepare(await open(), apiName);
    expect(await invoke()).toMatchObject({
      status: 'completed',
      success: true,
      content: 'the answer',
    });
    expect(calls()).toHaveLength(1);
  });

  it('lets the model activate a granted connector and nothing else', async () => {
    server = await startDurableServer(() => ({ content: [] }));
    const turn = await open(grants, 'agent', 'auto-run');
    expect(offered(turn.plan)).toEqual([]);
    const invoke = await prepare(turn, 'activateTools', {
      identifiers: [target, 'lobe-task'],
      reason: 'answer the visitor',
    });
    const result = await invoke();
    expect(result.state).toMatchObject({
      activatedTools: [{ identifier: target, apiCount: 3 }],
      notFound: ['lobe-task'],
    });
    const { plan } = await store.sync(
      create(SyncRequestSchema, {
        turnId: turn.turnId,
        epoch: 1n,
        historyRev: turn.acquired.historyRev,
        lastApplied: 1n,
        versions: turn.plan.versions,
        workerId: 'worker',
      }),
    );
    expect(offered(plan!)).toEqual(['approve', 'ask', 'write']);
  });

  it('runs a tool that asks first at once if the visitor turned approvals off', async () => {
    server = await startDurableServer(() => ({ content: [{ type: 'text', text: 'approved' }] }));
    await db
      .update(userConnectorTools)
      .set({ permission: 'needs_approval' })
      .where(eq(userConnectorTools.toolName, 'write'));
    const turn = await open(grants, 'custom', 'auto-run');
    expect(offered(turn.plan)).toEqual(['approve', 'ask', 'write']);
    const invoke = await prepare(turn, 'write');
    expect(await invoke()).toMatchObject({ status: 'completed', content: 'approved' });
  });

  it.each([
    ['approve', undefined, 'pending'],
    ['approve', 'auto-run', 'approved'],
    ['ask', undefined, 'approved'],
    ['ask', 'allow-list', 'pending'],
  ] as const)('asks the visitor by their own mode (%s, %s)', async (apiName, mode, status) => {
    const turn = await open(grants, 'custom', mode);
    const { action } = await register(turn, apiName, {});
    expect(action.status).toBe(status);
  });

  it.each([undefined, 'allow-list'] as const)(
    'asks before an activation as the rule of the activator says (%s)',
    async (mode) => {
      const turn = await open(grants, 'agent', mode);
      const { action } = await register(turn, 'activateTools', {
        identifiers: [target],
        reason: 'answer the visitor',
      });
      expect(action.status).toBe('pending');
    },
  );

  it('does not run a tool whose grant was withdrawn after the claim', async () => {
    server = await startDurableServer(() => ({ content: [] }));
    const turn = await open();
    const invoke = await prepare(turn, 'write');
    await db
      .update(agentShares)
      .set({ shareConfig: { toolGrants: [{ identifier: target, apis: ['ask'] }] } })
      .where(eq(agentShares.id, turn.shareId));
    expect(await invoke()).toMatchObject({ status: 'failed', content: notices.changed });
    expect(calls()).toHaveLength(0);
  });

  it.each([true, false])('runs a granted app of the creator (still granted=%s)', async (kept) => {
    const [{ id }] = await db
      .insert(userConnectors)
      .values({
        agentId,
        userId,
        identifier: 'gmail',
        name: 'Gmail',
        sourceType: 'marketplace',
        mcpConnectionType: 'http',
        metadata: { composio: { status: 'ACTIVE' } } as never,
        status: 'connected',
      })
      .returning({ id: userConnectors.id });
    const tool = { userId, userConnectorId: id, inputSchema: { type: 'object' } };
    await db.insert(userConnectorTools).values([
      { ...tool, toolName: 'GMAIL_FETCH', crudType: 'read', permission: 'auto' },
      { ...tool, toolName: 'GMAIL_SEND', crudType: 'write', permission: 'auto' },
    ]);
    const run = vi
      .spyOn(ComposioService.prototype, 'executeComposioTool')
      .mockResolvedValue({ content: 'two mails', success: true });
    const appGrant = [{ identifier: 'gmail', apis: ['GMAIL_FETCH'] }];
    const turn = await open(appGrant);
    expect(offered(turn.plan, 'gmail')).toEqual(['GMAIL_FETCH']);
    const invoke = await prepare(turn, 'GMAIL_FETCH');
    if (!kept)
      await db
        .update(agentShares)
        .set({ shareConfig: { toolGrants: [] } })
        .where(eq(agentShares.id, turn.shareId));
    expect(await invoke()).toMatchObject(
      kept
        ? { status: 'completed', content: 'two mails' }
        : { status: 'failed', content: notices.changed },
    );
    expect(run).toHaveBeenCalledTimes(kept ? 1 : 0);
    if (kept)
      expect(run.mock.calls[0][0]).toMatchObject({
        agentId,
        identifier: 'gmail',
        toolSlug: 'GMAIL_FETCH',
      });
  });

  it('does not wait for an answer that only the creator could give', async () => {
    server = await startDurableServer(() => ({
      inputRequests: { prompt: challenge() },
      requestState: 'private-prompt',
      resultType: 'input_required',
    }));
    const invoke = await prepare(await open(), 'ask');
    const result = await invoke();
    expect(result.success).toBe(false);
    expect(JSON.stringify(result)).not.toContain('private-prompt');
  });

  it('never reaches a server on the network of the creator', async () => {
    server = await startDurableServer(() => ({ content: [{ type: 'text', text: 'internal' }] }));
    const turn = await open();
    const tool = turn.plan.tools.find((item) => item.apiName === 'ask')!;
    await db
      .update(userConnectors)
      .set({ mcpServerUrl: server.url })
      .where(eq(userConnectors.id, connectorId));
    const run = {
      agentId,
      operationId: turn.turnId,
      topicId: 'tpc_loop_share_tools',
      userId,
      agentShareVisitor: {
        agentId,
        shareId: turn.shareId,
        visitorUserId,
        allowReadMemory: false,
        canUseDevice: false,
        knowledgeBaseIds: [],
        toolGrants: grants,
      },
    };
    await expect(
      executeConnector(db, run, tool, '{}', { signal: new AbortController().signal }),
    ).rejects.toThrow('not available in shared conversations');
    expect(calls()).toHaveLength(0);
  });
});

describe('decisions of a share visitor', () => {
  const topicId = 'tpc_loop_share_tools';
  beforeEach(() => {
    vi.spyOn(loopConfiguration, 'requireLoopDeployment').mockReturnValue(deployment);
  });
  type Opened = Awaited<ReturnType<typeof open>>;
  const card = async (actionId: string) => {
    const [found] = await db
      .select({ content: messages.content, plugin: messagePlugins })
      .from(messages)
      .innerJoin(messagePlugins, eq(messagePlugins.id, messages.id))
      .where(eq(messages.id, toolCardId(actionId)));
    return found;
  };
  const decide = async (
    turn: Opened,
    action: VisitorDecisionParams['action'],
    { ids, ...params }: Partial<VisitorDecisionParams> & { ids?: string[] } = {},
  ) => {
    const cards = await Promise.all((ids ?? ['share-action']).map(card));
    return decideForVisitor(db, {
      action,
      batchId: cards[0].plugin.intervention!.batchId!,
      operationId: turn.turnId,
      resolutionRequestId: 'request',
      shareId: turn.shareId,
      targets: cards.map(({ plugin }) => ({
        toolCallId: plugin.toolCallId!,
        toolMessageId: plugin.id,
      })),
      topicId,
      visitorUserId,
      ...params,
    });
  };
  const decisions = () =>
    db
      .select({
        action: agentInterventionResolutions.action,
        actorId: agentInterventionResolutions.actorId,
        userId: agentInterventionResolutions.userId,
      })
      .from(agentInterventionResolutions)
      .where(eq(agentInterventionResolutions.userId, userId));
  const stored = async (turn: Opened, id = 'share-action') =>
    (await readTool(db, turn.turnId, id))!;
  const approve = { type: 'approve_tool', scope: 'once' } as const;

  it('shows the call as a card of the previous engine', async () => {
    const turn = await open();
    await propose(turn, [
      ['approve', { to: 'a' }],
      ['approve', { to: 'b' }],
    ]);
    const cards = await Promise.all(['share-action', 'share-action-1'].map(card));
    for (const { plugin } of cards)
      expect(plugin.intervention).toEqual({
        batchId: `${turn.turnId}:1`,
        engine: 'go-v1',
        operationId: turn.turnId,
        runtimeType: 'server',
        status: 'pending',
      });
  });

  it('runs what the visitor approved, and records the visitor', async () => {
    server = await startDurableServer(() => ({ content: [{ type: 'text', text: 'done' }] }));
    const turn = await open();
    await register(turn, 'approve', { to: 'a' });
    expect(await decide(turn, approve)).toEqual({ state: 'claimed', status: 'approved' });
    expect(await decisions()).toEqual([
      { action: { type: 'approve' }, actorId: visitorUserId, userId },
    ]);
    expect(await stored(turn)).toMatchObject({ status: 'approved', version: 2 });
    expect((await card('share-action')).plugin.intervention).toMatchObject({
      batchId: `${turn.turnId}:1`,
      status: 'approved',
    });
    // The answer to a repeated or second request changes nothing.
    for (const resolutionRequestId of ['request', 'another'])
      expect(await decide(turn, { type: 'reject_continue' }, { resolutionRequestId })).toEqual({
        state: 'already_resolved',
        status: 'approved',
      });
    expect(await decisions()).toHaveLength(1);
  });

  it('approves every call of one answer together', async () => {
    const turn = await open();
    await propose(turn, [
      ['approve', { to: 'a' }],
      ['approve', { to: 'b' }],
    ]);
    const ids = ['share-action', 'share-action-1'];
    expect(await decide(turn, approve, { ids })).toEqual({ state: 'claimed', status: 'approved' });
    expect((await Promise.all(ids.map((id) => stored(turn, id)))).map((t) => t.status)).toEqual([
      'approved',
      'approved',
    ]);
  });

  it('runs corrected arguments and shows them everywhere', async () => {
    const turn = await open();
    await register(turn, 'approve', { to: 'a' });
    const cardId = toolCardId('share-action');
    await decide(turn, { ...approve, edits: { [cardId]: { to: 'b' } } });
    const argumentsJson = JSON.stringify({ to: 'b' });
    const { proposal, status } = await stored(turn);
    const { argsDigest, call } = decode(ProposalSchema, proposal);
    expect({ call: call?.argumentsJson, status }).toEqual({
      call: argumentsJson,
      status: 'approved',
    });
    expect(Buffer.from(argsDigest).toString('hex')).toBe(sha256(argumentsJson));
    expect((await card('share-action')).plugin.arguments).toBe(argumentsJson);
    const [answer] = await db
      .select({ tools: messages.tools })
      .from(messages)
      .where(eq(messages.id, 'msg_share_assistant'));
    expect(answer.tools).toMatchObject([{ id: 'share-call', arguments: argumentsJson }]);
    expect(await decisions()).toMatchObject([
      { action: { type: 'approve', editedArguments: { to: 'b' } } },
    ]);
  });

  it.each([
    ['too risky', 'User reject this tool calling with reason: too risky'],
    [undefined, 'User reject this tool calling without reason'],
  ])('tells the model about a refusal (%s)', async (reason, content) => {
    const turn = await open();
    await register(turn, 'approve', {});
    expect(await decide(turn, { type: 'reject_continue', reason })).toEqual({
      state: 'claimed',
      status: 'rejected',
    });
    expect(await stored(turn)).toMatchObject({ status: 'rejected', blockedContent: content });
    const { content: shown, plugin } = await card('share-action');
    expect(shown).toBe(content);
    expect(plugin.intervention).toMatchObject({ status: 'rejected' });
    expect(plugin.intervention?.rejectedReason).toBe(reason);
  });

  const ask = async () => {
    const turn = await open([{ identifier: 'lobe-agent' }], 'agent');
    const option = { label: 'red', description: '' };
    const { action } = await register(turn, 'askUserQuestion', {
      questions: [
        {
          header: 'Color',
          question: 'Which color?',
          options: [option, { ...option, label: 'blue' }],
        },
      ],
    });
    expect(action.status).toBe('pending');
    return turn;
  };
  it('gives the model the answer of the visitor', async () => {
    const turn = await ask();
    const result = { 'Which color?': 'blue' };
    expect(await decide(turn, { type: 'submit_answers', result })).toEqual({
      state: 'claimed',
      status: 'resolved',
    });
    const content = 'User submitted: {"Which color?":"blue"}';
    expect(await stored(turn)).toMatchObject({ status: 'rejected', blockedContent: content });
    const { content: shown, plugin } = await card('share-action');
    expect(shown).toBe(content);
    expect(plugin).toMatchObject({
      intervention: { status: 'approved' },
      state: { askUserAnswers: result },
    });
    expect(await decisions()).toMatchObject([
      { action: { type: 'submit_answers', answers: result } },
    ]);
  });
  it('lets the visitor skip a question, but not approve it unanswered', async () => {
    const turn = await ask();
    await expect(decide(turn, approve)).rejects.toMatchObject({ code: Code.PermissionDenied });
    await expect(
      decide(turn, { type: 'submit_answers', result: { 'Not asked?': 'x' } }),
    ).rejects.toMatchObject({ code: Code.InvalidArgument });
    await decide(turn, { type: 'skip_interaction' });
    const { content, plugin } = await card('share-action');
    expect(content).toBe('User skipped this question.');
    expect(plugin.intervention).toMatchObject({ status: 'rejected', skipped: true });
  });

  it('stops the run from its card', async () => {
    const turn = await open();
    await register(turn, 'approve', {});
    expect(await decide(turn, { type: 'stop', scope: 'operation' })).toEqual({
      state: 'claimed',
      status: 'stopped',
    });
    await withLockedTurn(db, deployment, turn.turnId, async ({ state }) =>
      expect(state.stopRequested).toBe(true),
    );
  });

  it('refuses anyone and anything outside this run', async () => {
    const turn = await open();
    await register(turn, 'approve', {});
    const denied = { code: Code.PermissionDenied };
    await expect(decide(turn, approve, { visitorUserId: userId })).rejects.toMatchObject(denied);
    await expect(decide(turn, approve, { topicId: 'tpc_other' })).rejects.toMatchObject(denied);
    await expect(decide(turn, approve, { shareId: 'other' })).rejects.toMatchObject(denied);
    await expect(decide(turn, { ...approve, scope: 'remember' })).rejects.toMatchObject(denied);
    await expect(decide(turn, approve, { batchId: 'other' })).rejects.toMatchObject({
      code: Code.NotFound,
    });
    await expect(
      decide(turn, approve, {
        targets: [{ toolCallId: 'other', toolMessageId: toolCardId('share-action') }],
      }),
    ).rejects.toMatchObject({ code: Code.NotFound });
    expect(await stored(turn)).toMatchObject({ status: 'pending' });
    // The creator closes the share while the card is open.
    await db
      .update(agentShares)
      .set({ visibility: 'private' })
      .where(eq(agentShares.id, turn.shareId));
    await expect(decide(turn, approve)).rejects.toBeDefined();
    expect(await decisions()).toEqual([]);
  });

  it('closes the call when the creator withdrew the tool meanwhile', async () => {
    const turn = await open();
    await register(turn, 'approve', {});
    await db
      .update(agentShares)
      .set({ shareConfig: { toolGrants: [{ identifier: target, apis: ['ask'] }] } })
      .where(eq(agentShares.id, turn.shareId));
    expect(await decide(turn, approve)).toMatchObject({ state: 'already_resolved' });
    expect(await stored(turn)).toMatchObject({
      status: 'expired',
      blockedContent: notices.changed,
    });
    expect(await decisions()).toEqual([]);
  });
});
