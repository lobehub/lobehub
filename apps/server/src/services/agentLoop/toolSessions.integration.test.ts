import './runtime.testHelper';

import { create } from '@bufbuild/protobuf';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import { AgentModel } from '@/database/models/agent';
import { ConnectorModel } from '@/database/models/connector';
import { ConnectorToolModel } from '@/database/models/connectorTool';
import {
  agentOperations,
  agents,
  devices,
  messagePlugins,
  messages,
  userConnectors,
  userConnectorTools,
  users,
} from '@/database/schemas';
import { challenge, startDurableServer, task } from '@/libs/mcp/__tests__/fixtures/durableServer';
import {
  ClaimRequestSchema,
  InvokeToolRequestSchema,
  ReceiptSchema,
} from '@/server/modules/AgentLoop/proto/action_pb';
import { SaveProgressRequestSchema } from '@/server/modules/AgentLoop/proto/dispatch_pb';
import { ModelResultSchema } from '@/server/modules/AgentLoop/proto/loop_pb';
import { ToolDefinitionSchema } from '@/server/modules/AgentLoop/proto/plan_pb';
import * as mcpFlags from '@/server/services/mcp/featureGate';

import { claim } from './actions';
import { codeName, includeCodeMode } from './code/definition';
import { codeHistory, decideProxy, proxyId } from './code/ledger';
import { resumeCode } from './code/run';
import { changeInteraction, dueInteractions, readSession } from './execution/interactions';
import { readTool } from './execution/toolRequests';
import { persistHistory } from './history';
import { submitCommand } from './inbox';
import { loopOperationStatus } from './operationStatus';
import { storePlan } from './plan';
import { saveProgress } from './progress';
import { acceptWorkerReceipt } from './receipt.testHelper';
import { decode, sha256 } from './state';
import { invokeTool } from './toolAdapter';
import { getLoopAppState } from './toolSessions/appAccess';
import { deviceMcpProof, redeemDeviceMcp, redeemForGateway } from './toolSessions/device';
import { cancelToolSessions, drainToolSessions, resumeSession } from './toolSessions/resume';
import { answerInput, getInput } from './toolSessions/state';
import { readPlan, withLockedTurn } from './transaction';
import {
  createAdmissionFixture,
  createParkFixture,
  createTurnFixture,
  workerProfile,
} from './turnFixture';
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
let beforeRead: ((method: string) => Promise<void>) | undefined;
vi.mock('@/libs/mcp/ssrf', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  mcpSsrfSafeFetch: async (url: string | URL, init: RequestInit) => {
    if (String(url) !== server.url) throw new Error('Only local test MCP traffic is allowed.');
    const result = await fetch(url, init);
    if (beforeRead && typeof init.body === 'string') await beforeRead(JSON.parse(init.body).method);
    return result;
  },
}));

beforeEach(async () => {
  vi.clearAllMocks();
  vi.stubEnv('KEY_VAULTS_SECRET', Buffer.alloc(32, 42).toString('base64'));
  await db.insert(users).values({ id: userId });
  await db
    .insert(agents)
    .values({ id: agentId, userId, chatConfig: { newTopicHarness: 'go-v1' }, plugins: [target] });
});
afterEach(async () => {
  beforeRead = undefined;
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await server?.close();
  await db.delete(agentOperations).where(eq(agentOperations.userId, userId));
  await db.delete(users).where(eq(users.id, userId));
});

let currentTurnId: string;
async function start(source?: string, immediate = false, deviceId?: string) {
  if (deviceId)
    await db
      .insert(devices)
      .values({ deviceId, userId, identitySource: 'machine-id', platform: 'linux' });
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
      ...(deviceId && { metadata: { boundDeviceId: deviceId, connectVia: 'device' } }),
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
  if (source)
    await db.insert(userConnectorTools).values({
      userId,
      userConnectorId: connector.id,
      toolName: 'write',
      crudType: 'write',
      inputSchema: { type: 'object' },
      permission: 'needs_approval',
    });
  const root = await fixture();
  const { turnId } = root;
  currentTurnId = turnId;
  await root.dispatch();
  const { versions, tool } = await withLockedTurn(db, deployment, turnId, async (turn) => {
    const plan = await readPlan(turn);
    plan.tools.push(
      create(ToolDefinitionSchema, {
        name: 'mcp',
        namespace: target,
        apiName: 'ask',
        executor: deviceId ? 'device' : 'mcp',
        version: 1n,
        scopes: deviceId ? ['mcp', 'plugin', 'mcp.device.v1'] : [],
        target: deviceId ?? target,
        waitInTurn: true,
        timeoutMs: 60000n,
        schemaJson: '{"type":"object"}',
      }),
    );
    if (deviceId) plan.features.push('device.v1', 'mcp.device.v1');
    if (source) {
      plan.features.push('code.v1');
      plan.tools.push(
        create(ToolDefinitionSchema, {
          name: 'write',
          apiName: 'write',
          namespace: target,
          target,
          executor: 'mcp',
          version: 2n,
          approvalRequired: true,
          schemaJson: '{"type":"object"}',
          timeoutMs: 60000n,
        }),
      );
      plan.tools = includeCodeMode(plan.tools, true);
    }
    await storePlan(turn.db, turnId, turn.state.branchId!, plan);
    return {
      versions: plan.versions,
      tool: plan.tools.find((item) => item.name === (source ? codeName : 'mcp'))!,
    };
  });
  const argumentsJson = source ? JSON.stringify({ source }) : '{}';
  const call = { id: 'source-call', name: tool.name, argumentsJson };
  const argsDigest = Buffer.from(sha256(argumentsJson), 'hex');
  await saveProgress(
    db,
    deployment,
    create(SaveProgressRequestSchema, {
      turnId,
      historyRev: root.acquired.historyRev,
      run: {
        attemptId: 'model-1',
        iterationNo: 1,
        requestKey: 'request1',
        model: root.acquired.model,
        provider: root.acquired.provider,
        response: { id: 'first', role: 'assistant', toolCalls: [call] },
      },
      epoch: 1n,
      versions,
      registrationId: 'reg-mcp',
      proposals: [
        {
          actionId,
          attemptId: 'model-1',
          originTurn: turnId,
          ownerTurn: turnId,
          target: tool.target,
          iterationNo: 1,
          deadlineMs: BigInt(Date.now() + 120000),
          definitionVersion: tool.version,
          dispatchId,
          argsDigest,
          call,
        },
      ],
    }),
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
        executor: tool.executor,
        target: tool.target,
        argsDigest,
      }),
    ),
  );
  const request = create(InvokeToolRequestSchema, {
    epoch: 1n,
    actionId,
    dispatchId,
    turnId,
    target: tool.target,
    call,
    definitionVersion: tool.version,
    grant: grant.grant,
  });
  const invoke = async () => {
    const frames = [];
    for await (const frame of invokeTool(db, deployment, request, new AbortController().signal))
      frames.push(frame);
    return frames;
  };
  const frames = deviceId ? [] : await invoke();
  const final = frames.at(-1)?.receipt;
  if (final) await acceptWorkerReceipt(db, deployment, request, final);
  if (!immediate) expect(final).toBeUndefined();
  return { turnId, invoke, final, grant: grant.grant };
}

async function session() {
  return (await readSession(db, currentTurnId, actionId, deployment.LOOP_DEPLOYMENT_ID))!;
}
async function receipt() {
  const stored = await readTool(db, currentTurnId, actionId);
  if (!stored?.receipt) return;
  return { id: stored.id, seq: stored.acceptedSeq!, value: decode(ReceiptSchema, stored.receipt) };
}
const patchSession = (value: Parameters<typeof changeInteraction>[2]) =>
  withLockedTurn(db, deployment, currentTurnId, (turn) =>
    changeInteraction(turn.db, actionId, value),
  );
async function due(owner: string) {
  const { version } = await session();
  await patchSession({ nextDue: 'now' });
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
  it('reports a private MCP prompt only while the owner can answer a parked turn', async () => {
    server = await startDurableServer(() => ({
      inputRequests: { prompt: challenge() },
      requestState: 'private-prompt',
      resultType: 'input_required',
    }));
    const { turnId } = await start();
    const status = () => loopOperationStatus(db, deployment, { userId }, turnId);
    expect(await status()).toMatchObject({
      currentState: { status: 'running' },
      needsHumanInput: false,
    });
    await store.park(createParkFixture(turnId, actionId).park);
    const pending = await pendingActions(db, deployment, { userId }, { topicId });
    expect(pending.items).toMatchObject([{ action: { actionId, inputRequired: true } }]);
    const waiting = await status();
    expect(waiting).toMatchObject({
      currentState: { status: 'waiting_for_human' },
      needsHumanInput: true,
    });
    expect(JSON.stringify(waiting)).not.toContain('private-prompt');
    await expect(
      loopOperationStatus(db, deployment, { userId: 'other' }, turnId),
    ).rejects.toThrow();
    await answerInput(db, deployment, { userId }, actionId, response);
    expect(await status()).toMatchObject({
      currentState: { status: 'waiting_for_async_tool' },
      needsHumanInput: false,
    });
  });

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
      {
        action: {
          actionId,
          status: 'claimed',
          inputRequired: true,
          inputRound: 1,
          inputVersion: 1,
        },
      },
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
  it.each([false, true])(
    'shortens a long result to the length set on the agent (after an answer: %s)',
    async (answered) => {
      const text = Array.from({ length: 300 }, (_, i) => 'line ' + i + ' of the page').join('\n');
      await db
        .update(agents)
        .set({ chatConfig: { newTopicHarness: 'go-v1', toolResultMaxLength: 1000 } })
        .where(eq(agents.id, agentId));
      server = await startDurableServer(({ params }) =>
        !answered || params.inputResponses
          ? { content: [{ type: 'text', text }] }
          : {
              resultType: 'input_required',
              inputRequests: { prompt: challenge() },
              requestState: 'private-request',
            },
      );
      const { turnId } = await start(undefined, !answered);
      if (answered) {
        await answerInput(db, deployment, { userId }, actionId, response);
        await due(turnId);
      }
      const { content } = JSON.parse((await receipt())!.value.resultJson);
      expect(content).toContain('line 0 of the page');
      expect(content).not.toContain('line 60 ');
      expect(content).toContain('of 300 lines');
    },
  );
  it('queues a reply immediately across hosts with opposite clock skew', async () => {
    server = await startDurableServer(({ params }) =>
      params.inputResponses
        ? { content: [{ type: 'text', text: 'ok' }] }
        : {
            resultType: 'input_required',
            inputRequests: { prompt: challenge() },
            requestState: 'private-request',
          },
    );
    const { turnId, invoke } = await start();
    await expect(invoke()).rejects.toThrow();
    const ready = async (connection = db) =>
      (await dueInteractions(connection, deployment.LOOP_DEPLOYMENT_ID, 16)).find(
        (row) => row.actionId === actionId,
      );
    expect(await ready()).toBeUndefined();
    const checkClocks = async (connection: typeof db) => {
      const clock = Date.now();
      vi.useFakeTimers({ toFake: ['Date'] });
      try {
        vi.setSystemTime(clock + 5_000);
        await answerInput(connection, deployment, { userId }, actionId, response);
        vi.setSystemTime(clock - 5_000);
        const job = await ready(connection);
        expect(job).toMatchObject({ owner: turnId });
        await resumeSession(connection, deployment, job!);
      } finally {
        vi.useRealTimers();
      }
    };

    await checkClocks(db);
    expect((await session()).phase).toBe('closed');
    expect(await ready()).toBeUndefined();
    expect(server.requests.filter((r) => r.method === 'tools/call')).toHaveLength(2);
  });
  it('binds every form and URL answer, never forwarding private URL content', async () => {
    const url = 'https://fixture.invalid/authorize?key=private-url';
    server = await startDurableServer(({ params }) =>
      params.inputResponses
        ? { content: [{ type: 'text', text: 'ok' }] }
        : {
            resultType: 'input_required',
            requestState: 'private-state',
            inputRequests: {
              prompt: challenge(),
              confirm: {
                method: 'elicitation/create',
                params: { mode: 'url', url, message: 'Confirm' },
              },
            },
          },
    );
    const { turnId } = await start();
    const input = await getInput(db, deployment, { userId }, actionId);
    expect(input.requests.confirm).toMatchObject({ mode: 'url', url });
    const list = await pendingActions(db, deployment, { userId }, { topicId });
    expect(JSON.stringify(list)).not.toContain('private-url');
    await expect(answerInput(db, deployment, { userId }, actionId, response)).rejects.toThrow();
    await expect(
      answerInput(db, deployment, { userId }, actionId, {
        ...response,
        responses: {
          ...response.responses,
          confirm: { action: 'accept', content: { secret: 'private' } },
        },
      }),
    ).rejects.toThrow();
    const body = {
      ...response,
      responses: { ...response.responses, confirm: { action: 'accept' as const } },
    };
    await answerInput(db, deployment, { userId }, actionId, body);
    await due(turnId);
    const actual = server.requests.filter((r) => r.method === 'tools/call');
    expect(actual).toHaveLength(2);
    expect(actual[1].params.inputResponses).toEqual(body.responses);
    expect(JSON.stringify(actual[1])).not.toContain('private-url');
    expect((await session()).phase).toBe('closed');
  });
  it('stops at ten rounds, refusing an eleventh challenge without a new dispatch', async () => {
    let count = 0;
    server = await startDurableServer(() => ({
      resultType: 'input_required',
      requestState: 'state-' + ++count,
      inputRequests: { prompt: challenge() },
    }));
    const { turnId } = await start();
    for (let round = 1; round <= 10; round++) {
      const current = await session();
      expect(current).toMatchObject({ phase: 'input', round });
      await answerInput(db, deployment, { userId }, actionId, {
        ...response,
        version: current.version,
        round,
        commandId: 'answer-' + round,
      });
      await due(turnId);
    }
    expect(count).toBe(11);
    expect((await session()).phase).toBe('closed');
    await expect(getInput(db, deployment, { userId }, actionId)).rejects.toThrow();
    expect(
      server.requests.filter((r) => r.method === 'tools/call' && !r.params.inputResponses),
    ).toHaveLength(1);
  }, 30_000);
  it('refuses duplicate request keys bound to a consumed state', async () => {
    server = await startDurableServer(() => ({
      resultType: 'input_required',
      requestState: 'same-state',
      inputRequests: { prompt: challenge() },
    }));
    const { turnId } = await start();
    await answerInput(db, deployment, { userId }, actionId, response);
    await due(turnId);
    expect((await session()).phase).toBe('closed');
    expect(server.requests.filter((r) => r.method === 'tools/call')).toHaveLength(2);
  });
  it.each([
    ['tasks/get', 'other host'],
    ['tasks/update', 'other host'],
    ['tasks/update', 'same host'],
    ['tasks/update', 'revoked'],
  ])(
    'Stop cancels an authorized private task once while %s awaits a reply (%s)',
    async (blocked, host) => {
      const created = new Date().toISOString();
      server = await startDurableServer(({ method }) => {
        if (method === 'tools/call') return { resultType: 'task', ...task('working', created) };
        if (blocked === 'tasks/get' && method === blocked)
          return {
            ...task('completed', created),
            result: { resultType: 'complete', content: [{ type: 'text', text: 'late-success' }] },
          };
        if (method === 'tasks/get')
          return { ...task('input_required', created), inputRequests: { prompt: challenge() } };
        if (method === 'tasks/cancel') return task('cancelled', created);
        return {};
      }, true);
      const { turnId } = await start();
      if (blocked === 'tasks/update') {
        await due(turnId);
        await answerInput(db, deployment, { userId }, actionId, {
          ...response,
          version: (await session()).version,
        });
      }
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      let waiting = false;
      beforeRead = async (method) => {
        if (method !== blocked) return;
        waiting = true;
        await gate;
      };
      const local = host === 'same host';
      const running = local ? drainToolSessions(db, deployment) : due(turnId);
      let stoppedAt = 0;
      try {
        await vi.waitFor(() => expect(waiting).toBe(true), { timeout: 5000 });
        expect((await session()).phase).toBe(blocked === 'tasks/update' ? 'executing' : 'reading');
        if (host === 'revoked')
          await db.delete(userConnectors).where(eq(userConnectors.userId, userId));
        const stopped = await withLockedTurn(db, deployment, turnId, (turn) =>
          submitCommand(turn, { kind: 'stop', commandId: 'stop-in-flight' }, userId),
        );
        stoppedAt = stopped.result.acceptedSeq;
        await cancelToolSessions(db, turnId);
        if (local) {
          await vi.waitFor(
            async () => {
              await drainToolSessions(db, deployment);
              expect(server.requests.some(({ method }) => method === 'tasks/cancel')).toBe(true);
            },
            { timeout: 5000 },
          );
        } else {
          const job = { owner: turnId, actionId, version: (await session()).version };
          await Promise.all([
            resumeSession(db, deployment, job),
            resumeSession(db, deployment, job),
          ]);
        }
        const cancellations = server.requests.filter(({ method }) => method === 'tasks/cancel');
        expect(cancellations).toHaveLength(host === 'revoked' ? 0 : 1);
        if (host !== 'revoked')
          expect(cancellations[0].params).toMatchObject({
            taskId: task('working', created).taskId,
          });
        expect(JSON.stringify(cancellations)).not.toContain('private-answer');
      } finally {
        release();
        await running;
      }
      expect(await session()).toMatchObject({ phase: 'closed', checkpoint: null });
      if (blocked === 'tasks/get') {
        expect(await receipt()).toMatchObject({
          seq: stoppedAt,
          value: {
            actionId,
            dispatchId,
            status: 'completed',
            resultJson: expect.stringContaining('late-success'),
          },
        });
        await withLockedTurn(db, deployment, turnId, async ({ state }) => {
          expect(state).toMatchObject({ stopRequested: true, acceptedSeq: stoppedAt });
        });
      } else expect(await receipt()).toBeUndefined();
      expect(server.requests.filter(({ method }) => method === 'tools/call')).toHaveLength(1);
      expect(server.requests.filter(({ method }) => method === 'tasks/update')).toHaveLength(
        blocked === 'tasks/update' ? 1 : 0,
      );
    },
  );
  it('does not cancel a handle that expired while reauthorizing the connector', async () => {
    const created = new Date().toISOString();
    server = await startDurableServer(
      () => ({ resultType: 'task', ...task('working', created) }),
      true,
    );
    const { turnId } = await start();
    await withLockedTurn(db, deployment, turnId, (turn) =>
      submitCommand(turn, { kind: 'stop', commandId: 'stop-before-expiry' }, userId),
    );
    const clock = vi.spyOn(Date, 'now');
    let expired = false;
    beforeRead = async (method) => {
      if (method !== 'tools/list') return;
      expired = true;
      clock.mockReturnValue(Date.parse(created) + 121_000);
    };
    try {
      await due(turnId);
    } finally {
      clock.mockRestore();
    }
    expect(expired).toBe(true);
    expect(await session()).toMatchObject({ phase: 'closed', checkpoint: null });
    expect(server.requests.filter(({ method }) => method.startsWith('tasks/'))).toHaveLength(0);
    expect(server.requests.filter(({ method }) => method === 'tools/call')).toHaveLength(1);
  });
  it('does not replay the task or its private answer when the original handle expires', async () => {
    const created = new Date().toISOString();
    let updated = false;
    server = await startDurableServer(({ method }) => {
      if (method === 'tools/call') return { resultType: 'task', ...task('working', created) };
      if (method === 'tasks/update') {
        updated = true;
        return {};
      }
      if (!updated)
        return { ...task('input_required', created), inputRequests: { prompt: challenge() } };
      return { ...task('working', created), ttlMs: 0 };
    }, true);
    const { turnId } = await start();
    await due(turnId);
    await answerInput(db, deployment, { userId }, actionId, {
      ...response,
      version: (await session()).version,
    });
    await due(turnId);
    expect(await session()).toMatchObject({ phase: 'closed', checkpoint: null });
    expect(await receipt()).toMatchObject({
      id: actionId,
      value: { status: 'unknown', resultJson: expect.stringContaining('task expired') },
    });
    expect(
      server.requests
        .map(({ method }) => method)
        .filter((method) => method.startsWith('tasks/') || method === 'tools/call'),
    ).toEqual(['tools/call', 'tasks/get', 'tasks/update', 'tasks/get']);
  });
  it('restores the remote task on a new connection and revokes it after uninstall', async () => {
    const created = new Date().toISOString();
    server = await startDurableServer(
      ({ method }) =>
        method === 'tools/call'
          ? { resultType: 'task', ...task('working', created) }
          : { ...task('input_required', created), inputRequests: { prompt: challenge() } },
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

describe('Code Mode private action ledger', () => {
  it('commits the complete proxy ledger together with the immediate parent receipt', async () => {
    server = await startDurableServer(() => ({ content: [{ type: 'text', text: 'done' }] }));
    const { final, invoke } = await start('return await tools.mcp({})', true);
    expect(final?.status).toBe('completed');
    expect(JSON.parse(final!.resultJson)).toMatchObject({
      state: { codeActions: [{ name: 'mcp', status: 'completed' }] },
    });
    expect(await receipt()).toBeTruthy();
    await expect(invoke()).rejects.toThrow();
    expect(server.requests.filter((req) => req.method === 'tools/call')).toHaveLength(1);
  });
  it.each(['uninstall', 'approve', 'reject'] as const)(
    'keeps the first write exactly once across %s while the VM is gone',
    async (mode) => {
      server = await startDurableServer(({ params }) => ({
        content: [{ type: 'text', text: params.name === 'ask' ? 'value' : 'written' }],
      }));
      const { turnId, invoke } = await start(
        'const first=await tools.mcp({});await tools.write({key:first.content});return await tools.mcp({})',
      );
      const history = () =>
        withLockedTurn(db, deployment, turnId, (turn) => codeHistory(turn, actionId));
      await expect(invoke()).rejects.toThrow();
      expect(await history()).toMatchObject([
        { status: 'completed', position: 1 },
        { status: 'pending', position: 2 },
      ]);
      const pending = await pendingActions(db, deployment, { userId }, { topicId });
      const child = proxyId(turnId, actionId, 2);
      expect(pending.items.find((item) => item.action.actionId === child)?.action).toMatchObject({
        status: 'pending',
        name: 'write',
        arguments: '{"key":"value"}',
        parentActionId: actionId,
      });
      if (mode === 'uninstall')
        await db.delete(userConnectors).where(eq(userConnectors.userId, userId));
      const respond = () =>
        withLockedTurn(db, deployment, turnId, (turn) =>
          decideProxy(
            turn,
            actionId,
            child,
            {
              version: 1,
              decision: mode === 'reject' ? 'reject' : 'approve',
              commandId: 'proxy-choice',
            },
            userId,
          ),
        );
      const decisions = await Promise.all([respond(), respond()]);
      expect(decisions.map((d) => d.duplicate).sort()).toEqual([false, true]);
      const scope = { db, deployment, turnId, actionId };
      const { version } = await session();
      await Promise.all([resumeCode(scope, version), resumeCode(scope, version)]);
      await resumeCode(scope, version);
      expect((await session()).phase).toBe('closed');
      expect(await history()).toMatchObject([
        { status: 'completed', position: 1 },
        {
          status: mode === 'reject' ? 'rejected' : mode === 'approve' ? 'completed' : 'cancelled',
          position: 2,
        },
      ]);
      expect(
        server.requests.filter((req) => req.method === 'tools/call').map((req) => req.params.name),
      ).toEqual(mode === 'approve' ? ['ask', 'write'] : ['ask']);
      expect(await receipt()).toBeTruthy();
    },
  );
});

describe('Device MCP single-dispatch authorization', () => {
  it('only the registered caller with the derived claim proof can redeem once', async () => {
    server = await startDurableServer(() => ({}));
    const deviceId = 'bound-loop-device';
    const { turnId, grant } = await start(undefined, false, deviceId);
    const request = {
      deviceId,
      turnId,
      dispatchId,
      actionId,
      toolCallId: 'source-call',
      proof: deviceMcpProof(grant),
    };
    const redeem = (override = {}) =>
      redeemDeviceMcp(db, deployment, { userId }, { ...request, ...override });
    await expect(redeem({ proof: '0'.repeat(64) })).rejects.toThrow();
    await expect(redeem({ deviceId: 'another' })).rejects.toThrow();
    await expect(redeem({ toolCallId: 'another' })).rejects.toThrow();
    await expect(redeem({ expiresAtMs: Date.now() - 1 })).rejects.toThrow();
    await expect(redeemDeviceMcp(db, deployment, { userId: 'other' }, request)).rejects.toThrow();
    const pair = await Promise.allSettled([redeem(), redeem()]);
    expect(pair.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(pair.find((r) => r.status === 'fulfilled')).toMatchObject({
      value: {
        invocation: {
          apiName: 'ask',
          arguments: '{}',
          params: { type: 'http', url: server.url },
        },
      },
    });
    expect(server.requests).toHaveLength(0);
    expect((await session()).checkpoint).toBeNull();
  });

  it('lets the gateway redeem once for a client of the previous protocol', async () => {
    server = await startDurableServer(() => ({}));
    const deviceId = 'old-client-device';
    const { turnId, grant } = await start(undefined, false, deviceId);
    const request = {
      actionId,
      deviceId,
      dispatchId,
      expiresAtMs: Date.now() + 60_000,
      proof: deviceMcpProof(grant),
      toolCallId: 'source-call',
      turnId,
      userId,
    };
    for (const other of [
      { userId: 'other' },
      { deviceId: 'unregistered' },
      { workspaceId: 'elsewhere' },
      { proof: '0'.repeat(64) },
    ])
      await expect(redeemForGateway(db, deployment, { ...request, ...other })).rejects.toThrow();
    // Exactly the fields of the `mcp` request that these clients read.
    expect(await redeemForGateway(db, deployment, request)).toEqual({
      apiName: 'ask',
      arguments: '{}',
      identifier: target,
      params: expect.objectContaining({ type: 'http', url: server.url }),
    });
    await expect(redeemForGateway(db, deployment, request)).rejects.toThrow();
  });
});

describe('authorized MCP App views', () => {
  const result = () => ({
    content: [{ type: 'text', text: 'ordinary', _meta: { secret: 'view-only-block' } }],
    _meta: { secret: 'view-only-key' },
    structuredContent: { answer: 5 },
  });
  const app = {
    'ui': { resourceUri: 'ui://app/details' },
    'lobehub/ui': { preferredModelDisplayMode: 'inline' },
  };
  const context = () => ({
    userId,
    serverDB: db,
    agentModel: new AgentModel(db, userId),
    connectorModel: new ConnectorModel(db, userId),
    connectorToolModel: new ConnectorToolModel(db, userId),
  });
  it.each([true, false])(
    'separates private App results from model history across pause=%s',
    async (paused) => {
      const enabled = vi.spyOn(mcpFlags, 'isMcpAppsEnabled').mockResolvedValue(true);
      server = await startDurableServer(
        ({ params }) =>
          paused && !params.inputResponses
            ? {
                resultType: 'input_required',
                inputRequests: { prompt: challenge() },
                requestState: 'form-secret',
              }
            : result(),
        false,
        {},
        undefined,
        app,
      );
      const { turnId, final } = await start(undefined, !paused);
      if (paused) {
        const pending = await getInput(db, deployment, { userId }, actionId);
        await answerInput(db, deployment, { userId }, actionId, {
          ...response,
          version: pending.version,
        });
        await due(turnId);
      } else expect(final?.status).toBe('completed');
      const privateSession = await session();
      expect(privateSession?.phase).toBe('closed');
      expect(privateSession?.checkpoint).toBeTruthy();
      expect(privateSession?.checkpoint).not.toContain('view-only');
      const stored = (await readTool(db, turnId, actionId))!;
      const raw = Buffer.from(stored.receipt!, 'base64').toString('utf8');
      expect(raw).toContain('ordinary');
      expect(raw).not.toContain('view-only');
      const call = { id: 'source-call', name: 'mcp', argumentsJson: '{}' };
      await withLockedTurn(db, deployment, turnId, async (turn) => {
        const plan = await readPlan(turn);
        await persistHistory(
          turn,
          create(ModelResultSchema, {
            runs: [
              {
                iterationNo: 1,
                attemptId: 'model-1',
                response: { role: 'assistant', id: 'first', toolCalls: [call] },
              },
              {
                iterationNo: 2,
                attemptId: 'second',
                inputs: [
                  {
                    role: 'tool',
                    toolCallId: call.id,
                    id: actionId + '/' + stored.version,
                    content: final?.resultJson ?? 'ordinary',
                  },
                ],
                response: { role: 'assistant', id: 'second', content: 'answer' },
              },
            ],
          }),
          plan,
          undefined,
          null,
        );
      });
      const [anchor] = await db
        .select({ id: messages.id, content: messages.content, state: messagePlugins.state })
        .from(messagePlugins)
        .innerJoin(messages, eq(messagePlugins.id, messages.id))
        .where(eq(messages.userId, userId));
      expect(anchor.state).toMatchObject({ loopMcpApp: true });
      expect(JSON.stringify(anchor)).not.toContain('view-only');
      const request = {
        agentId,
        messageId: anchor.id,
        toolCallId: call.id,
        identifier: target,
        apiName: 'ask',
      };
      const ctx = context();
      const get = () => getLoopAppState(ctx, deployment, request);
      const view = await get();
      expect(view?.mcpApp).toMatchObject({
        resourceUri: app.ui.resourceUri,
        preferredModelDisplayMode: 'inline',
      });
      expect(JSON.stringify(view)).toContain('view-only-key');
      expect(await get()).toEqual(view);
      await patchSession({ checkpoint: 'unverified' });
      expect(await get()).toBeNull();
      await patchSession({ checkpoint: privateSession.checkpoint });
      expect(await get()).toEqual(view);
      expect(await getLoopAppState({ ...ctx, userId: 'other' }, deployment, request)).toBeNull();
      expect(
        await getLoopAppState({ ...ctx, workspaceId: 'wrong' }, deployment, request),
      ).toBeNull();
      expect(await getLoopAppState(ctx, undefined, request)).toBeNull();
      expect(
        await getLoopAppState(ctx, deployment, { ...request, toolCallId: 'other' }),
      ).toBeNull();
      enabled.mockResolvedValue(false);
      expect(await get()).toBeNull();
      enabled.mockResolvedValue(true);
      await db
        .update(userConnectorTools)
        .set({ permission: 'disabled' })
        .where(eq(userConnectorTools.userId, userId));
      expect(await get()).toBeNull();
      await db
        .update(userConnectorTools)
        .set({ permission: 'auto' })
        .where(eq(userConnectorTools.userId, userId));
      await db
        .update(userConnectors)
        .set({ mcpServerUrl: server.url + '/changed' })
        .where(eq(userConnectors.userId, userId));
      expect(await get()).toBeNull();
      await db.delete(userConnectors).where(eq(userConnectors.userId, userId));
      expect(await get()).toBeNull();
      expect(server.requests.filter((req) => req.method === 'tools/call')).toHaveLength(
        paused ? 2 : 1,
      );
    },
  );
  it('falls back to text when the private view exceeds its storage limit', async () => {
    vi.spyOn(mcpFlags, 'isMcpAppsEnabled').mockResolvedValue(true);
    server = await startDurableServer(
      () => ({ ...result(), _meta: { note: 'x'.repeat(530000) } }),
      false,
      {},
      undefined,
      app,
    );
    const { final } = await start(undefined, true);
    expect(final?.status).toBe('completed');
    expect(final?.resultJson).toContain('ordinary');
    expect(await session()).toBeUndefined();
  });
});
