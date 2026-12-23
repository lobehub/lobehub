import './runtime.testHelper';

import { create } from '@bufbuild/protobuf';
import { RequestTrigger } from '@lobechat/types';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import {
  agentOperations,
  agents,
  agentShares,
  userConnectors,
  userConnectorTools,
  users,
} from '@/database/schemas';
import { challenge, startDurableServer } from '@/libs/mcp/__tests__/fixtures/durableServer';
import {
  ClaimRequestSchema,
  InvokeToolRequestSchema,
} from '@/server/modules/AgentLoop/proto/action_pb';
import { SyncRequestSchema } from '@/server/modules/AgentLoop/proto/control_pb';
import { SaveProgressRequestSchema } from '@/server/modules/AgentLoop/proto/dispatch_pb';
import type { Plan } from '@/server/modules/AgentLoop/proto/plan_pb';

import { ComposioService } from '../composio';
import { claim } from './actions';
import { saveProgress } from './progress';
import { sha256 } from './state';
import { invokeTool } from './toolAdapter';
import { notices } from './toolNotices';
import { executeConnector } from './toolSessions/connector';
import { withLockedTurn } from './transaction';
import { createAdmissionFixture, createTurnFixture, workerProfile } from './turnFixture';
import { TurnStore } from './turnStore';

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
      { chatConfig: { toolMode }, plugins: [target, 'gmail'] },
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

async function register(turn: Awaited<ReturnType<typeof open>>, apiName: string, args: object) {
  const { acquired, plan, turnId } = turn;
  const tool = plan.tools.find((item) => item.apiName === apiName)!;
  const argumentsJson = JSON.stringify(args);
  const call = { id: 'share-call', name: tool.name, argumentsJson };
  const argsDigest = Buffer.from(sha256(argumentsJson), 'hex');
  const ids = { actionId: 'share-action', dispatchId: 'share-dispatch' };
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
        response: { id: 'first', role: 'assistant', toolCalls: [call] },
      },
      epoch: 1n,
      versions: plan.versions,
      registrationId: 'share-registration',
      proposals: [
        {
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
        },
      ],
    }),
  );
  return { action: actions[0], argsDigest, call, ids, tool };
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
  it('offers what the creator granted, except tools that wait for an approval', async () => {
    const { plan } = await open();
    expect(offered(plan)).toEqual(['ask', 'write']);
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
    const turn = await open(grants, 'agent');
    expect(offered(turn.plan)).toEqual([]);
    const invoke = await prepare(turn, 'activateTools', {
      identifiers: [target, 'lobe-task'],
      reason: 'answer the visitor',
    });
    const result = await invoke();
    expect(result.state).toMatchObject({
      activatedTools: [{ identifier: target, apiCount: 2 }],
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
    expect(offered(plan!)).toEqual(['ask', 'write']);
  });

  it('runs a tool that asks first only if the visitor turned approvals off', async () => {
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

  it('answers a call that would wait for a decision nobody can make', async () => {
    const turn = await open(grants, 'custom', 'allow-list');
    const { action } = await register(turn, 'ask', {});
    expect(action).toMatchObject({
      status: 'rejected',
      decisionContent: expect.stringContaining('cannot wait for user interaction'),
    });
  });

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
