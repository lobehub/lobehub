import { create } from '@bufbuild/protobuf';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import {
  agentLoopAdmissions,
  agentLoopReceipts,
  agentLoopToolSessions as sessions,
  agentOperations,
  agents,
  userConnectors,
  userConnectorTools,
  users,
} from '@/database/schemas';
import { challenge, startDurableServer, task } from '@/libs/mcp/__tests__/fixtures/durableServer';
import {
  ClaimRequestSchema,
  InvokeToolRequestSchema,
  RegisterRequestSchema,
} from '@/server/modules/AgentLoop/proto/action_pb';
import { ToolDefinitionSchema } from '@/server/modules/AgentLoop/proto/plan_pb';

import { claim, register } from './actions';
import { storePlan } from './plan';
import { sha256 } from './state';
import { invokeTool } from './toolAdapter';
import { resumeSession } from './toolSessions/resume';
import { answerInput, getInput } from './toolSessions/state';
import { readPlan, withLockedTurn } from './transaction';
import { createAdmissionFixture, createTurnFixture, workerProfile } from './turnFixture';
import { TurnStore } from './turnStore';
import { pendingActions } from './views';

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
      'switch.v1',
      'context.v1',
      'trace.v1',
      'actions.v1',
      'tools.v1',
      'child.v1',
    ]),
  ),
}));
vi.mock('@/server/services/agentSignal', () => ({ enqueueAgentSignalSourceEvent: vi.fn() }));
vi.mock('@/server/utils/scheduleAfterResponse', () => ({ afterUnscoped: vi.fn() }));

const db = await getTestDB();
const userId = 'loop-mcp-user',
  agentId = 'agt_loop_mcp',
  topicId = 'tpc_loop_mcp';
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
  topicId,
  'msg_parent_user',
  'msg_parent_assistant',
);
const fixture = createTurnFixture({ db, userId, deployment, store, send });
const actionId = 'mcp-action',
  dispatchId = 'mcp-dispatch',
  target = 'mcp-local';
let server: Awaited<ReturnType<typeof startDurableServer>>;
vi.mock('@/libs/mcp/ssrf', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  mcpSsrfSafeFetch: async (url: string | URL, init: RequestInit) => {
    if (String(url) !== server.url) throw new Error('Only local test MCP traffic is allowed.');
    return fetch(url, init);
  },
}));

beforeEach(async () => {
  vi.clearAllMocks();
  vi.stubEnv('KEY_VAULTS_SECRET', Buffer.alloc(32, 42).toString('base64'));
  await db.insert(users).values({ id: userId });
  await db.insert(agents).values({ id: agentId, userId, plugins: [target] });
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await server?.close();
  await db.delete(agentLoopAdmissions).where(eq(agentLoopAdmissions.userId, userId));
  await db.delete(agentOperations).where(eq(agentOperations.userId, userId));
  await db.delete(users).where(eq(users.id, userId));
});

async function start() {
  const [connector] = await db
    .insert(userConnectors)
    .values({
      agentId,
      userId,
      identifier: target,
      name: 'local MCP',
      sourceType: 'custom',
      mcpConnectionType: 'http',
      mcpServerUrl: server.url,
      status: 'connected',
    })
    .returning({ id: userConnectors.id });
  await db.insert(userConnectorTools).values({
    userId,
    userConnectorId: connector.id,
    toolName: 'ask',
    crudType: 'read',
    inputSchema: { type: 'object' },
    permission: 'auto',
  });
  const root = await fixture();
  const { turnId } = root;
  await root.dispatch();
  const versions = await withLockedTurn(db, deployment, turnId, async (turn) => {
    const plan = await readPlan(turn);
    plan.tools.push(
      create(ToolDefinitionSchema, {
        name: 'mcp',
        namespace: target,
        apiName: 'ask',
        executor: 'mcp',
        version: 1n,
        target,
        waitInTurn: true,
        timeoutMs: 60000n,
        schemaJson: '{"type":"object"}',
      }),
    );
    await storePlan(turn.db, turnId, turn.state.branchId!, plan);
    return plan.versions;
  });
  const argumentsJson = '{}';
  const call = { id: 'source-call', name: 'mcp', argumentsJson };
  const argsDigest = Buffer.from(sha256(argumentsJson), 'hex');
  await withLockedTurn(db, deployment, turnId, (turn) =>
    register(
      turn,
      create(RegisterRequestSchema, {
        turnId,
        epoch: 1n,
        versions,
        registrationId: 'reg-mcp',
        proposals: [
          {
            actionId,
            originTurn: turnId,
            ownerTurn: turnId,
            target,
            runNo: 1,
            deadlineMs: BigInt(Date.now() + 120000),
            definitionVersion: 1n,
            dispatchId,
            argsDigest,
            call,
          },
        ],
      }),
    ),
  );
  const grant = await withLockedTurn(db, deployment, turnId, (turn) =>
    claim(
      turn,
      deployment,
      create(ClaimRequestSchema, {
        turnId,
        epoch: 1n,
        claimId: 'claim-mcp',
        actionId,
        version: 1n,
        executor: 'mcp',
        target,
        argsDigest,
      }),
    ),
  );
  const request = create(InvokeToolRequestSchema, {
    epoch: 1n,
    actionId,
    dispatchId,
    turnId,
    target,
    call,
    definitionVersion: 1n,
    grant: grant.grant,
  });
  const invoke = async () => {
    const frames = [];
    for await (const frame of invokeTool(db, deployment, request, new AbortController().signal))
      frames.push(frame);
    return frames;
  };
  const frames = await invoke();
  expect(frames.at(-1)?.receipt).toBeUndefined();
  return { turnId, invoke };
}

async function session() {
  const [item] = await db
    .select({
      phase: sessions.phase,
      version: sessions.version,
      checkpoint: sessions.checkpoint,
      round: sessions.round,
    })
    .from(sessions)
    .where(eq(sessions.actionId, actionId));
  return item;
}
async function receipt() {
  const [result] = await db
    .select({ id: agentLoopReceipts.actionId })
    .from(agentLoopReceipts)
    .where(eq(agentLoopReceipts.actionId, actionId));
  return result;
}
async function due(owner: string) {
  const { version } = await session();
  await db.update(sessions).set({ nextDue: new Date() }).where(eq(sessions.actionId, actionId));
  const run = () => resumeSession(db, deployment, { owner, version, actionId });
  await Promise.all([run(), run()]);
}
const response = {
  version: 1,
  round: 1,
  commandId: 'input-one',
  responses: { prompt: { action: 'accept' as const, content: { answer: 'private-answer' } } },
};
describe('Durable private MCP continuation', () => {
  it('only the owner can respond once to one round, no lost reply can duplicate the external call', async () => {
    server = await startDurableServer(({ params }) =>
      params.inputResponses
        ? { content: [{ type: 'text', text: 'ok' }] }
        : {
            resultType: 'input_required',
            inputRequests: { prompt: challenge() },
            requestState: 'private-request-1',
          },
    );
    const { turnId, invoke } = await start();
    await expect(invoke()).rejects.toThrow();
    expect((await session()).checkpoint).not.toContain('private-request-1');
    const pending = await pendingActions(db, deployment, { userId }, { topicId });
    expect(pending.items).toMatchObject([
      { action: { actionId, status: 'claimed', inputRequired: true } },
    ]);
    expect(JSON.stringify(pending)).not.toContain('private-request-1');
    await expect(getInput(db, deployment, { userId: 'other' }, actionId)).rejects.toThrow();
    const input = await getInput(db, deployment, { userId }, actionId);
    expect(input).toMatchObject({
      round: 1,
      version: 1,
      requests: { prompt: { message: 'question' } },
    });
    await expect(
      answerInput(db, deployment, { userId }, actionId, { ...response, responses: {} }),
    ).rejects.toThrow();
    const submit = () => answerInput(db, deployment, { userId }, actionId, response);
    const results = await Promise.all([submit(), submit()]);
    expect(results.map((r) => r.duplicate).sort()).toEqual([false, true]);
    expect((await session()).checkpoint).not.toContain('private-answer');
    expect((await session()).phase).toBe('queued');
    await due(turnId);
    expect((await session()).phase).toBe('closed');
    expect((await session()).checkpoint).toBeNull();
    expect(await receipt()).toBeTruthy();
    expect(server.requests.filter((r) => r.method === 'tools/call')).toHaveLength(2);
    expect((await submit()).duplicate).toBe(true);
  });
  it('restores the remote task on a new connection and revokes it after uninstall', async () => {
    server = await startDurableServer(
      ({ method }) =>
        method === 'tools/call'
          ? { resultType: 'task', ...task('working') }
          : { ...task('input_required'), inputRequests: { prompt: challenge() } },
      true,
    );
    const { turnId } = await start();
    expect((await session()).phase).toBe('poll');
    await due(turnId);
    expect((await session()).phase).toBe('input');
    const count = server.requests.length;
    await answerInput(db, deployment, { userId }, actionId, {
      ...response,
      version: (await session()).version,
    });
    await db.delete(userConnectors).where(eq(userConnectors.userId, userId));
    await due(turnId);
    expect((await session()).phase).toBe('closed');
    expect(server.requests).toHaveLength(count);
    expect(server.requests.filter((r) => r.method === 'tools/call')).toHaveLength(1);
  });
});
