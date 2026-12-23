import './runtime.testHelper';

import { create } from '@bufbuild/protobuf';
import { AgentDocumentsManifest } from '@lobechat/builtin-tool-agent-documents';
import { LobeAgentManifest } from '@lobechat/builtin-tool-lobe-agent';
import { ToolsEngine } from '@lobechat/context-engine';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { UserModel } from '@/database/models/user';
import { UserPersonaModel } from '@/database/models/userMemory/persona';
import {
  agentOperations,
  agents,
  documents,
  messagePlugins,
  messages,
  users,
} from '@/database/schemas';
import {
  ClaimRequestSchema,
  InvokeToolRequestSchema,
  RegisterRequestSchema,
} from '@/server/modules/AgentLoop/proto/action_pb';
import { BuiltinToolsExecutor } from '@/server/services/toolExecution/builtin';

import type * as ArchiveToolResult from '../toolExecution/archiveToolResult';
import { claim, register } from './actions';
import { readTool } from './execution/toolRequests';
import { acceptWorkerReceipt } from './receipt.testHelper';
import { singleConnectionTestDB } from './singleConnection.testHelper';
import { sha256 } from './state';
import { invokeTool } from './toolAdapter';
import { notices } from './toolNotices';
import { withLockedTurn } from './transaction';
import { createAdmissionFixture, createTurnFixture, workerProfile } from './turnFixture';
import { TurnStore } from './turnStore';

const setup = vi.hoisted(() => ({
  archiveFailures: 0,
  documents: true,
  defaultTimeoutMs: undefined as number | undefined,
}));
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
vi.mock('../toolExecution/archiveToolResult', async (original) => {
  const actual = await original<typeof ArchiveToolResult>();
  return {
    ...actual,
    archiveToolResultIfNeeded: (params: Parameters<typeof actual.archiveToolResultIfNeeded>[0]) => {
      if (setup.archiveFailures && setup.archiveFailures--) throw new Error('connection lost');
      return actual.archiveToolResultIfNeeded(params);
    },
  };
});
vi.mock('@/server/modules/S3', () => ({
  FileS3: class {},
  S3: class {},
}));
vi.mock('@/server/utils/scheduleAfterResponse', () => ({ afterUnscoped: vi.fn() }));
vi.mock('../aiAgent/pipeline/toolDiscovery', () => ({
  discoverTools: async () => {
    const manifests = [
      {
        ...LobeAgentManifest,
        api: LobeAgentManifest.api
          .filter((api) => api.name === 'createTodos')
          .map((api) => ({ ...api, defaultTimeoutMs: setup.defaultTimeoutMs })),
      },
      ...(setup.documents ? [AgentDocumentsManifest] : []),
    ];
    const toolsEngine = new ToolsEngine({ manifestSchemas: manifests, enableChecker: () => true });
    const toolsResult = toolsEngine.generateToolsDetailed({
      model: 'model',
      provider: 'provider',
      toolIds: manifests.map((manifest) => manifest.identifier),
    });
    return {
      executionPlan: { target: 'sandbox', kind: 'sandbox' },
      toolsEngine,
      toolsResult,
      tools: toolsResult.tools,
      agentPlugins: manifests.map((manifest) => manifest.identifier),
      toolExecutorMap: {},
      toolManifestMap: Object.fromEntries(manifests.map((m) => [m.identifier, m])),
      toolSourceMap: Object.fromEntries(manifests.map((m) => [m.identifier, 'builtin'])),
    };
  },
}));

const db = await singleConnectionTestDB();
const agentId = 'agt_loop_results';
const userId = 'loop-results-user';
const topicId = 'tpc_loop_results';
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
  'msg_results_user',
  'msg_results_assistant',
);
const fixture = createTurnFixture({ db, deployment, send, store, userId });
const execute = vi.spyOn(BuiltinToolsExecutor.prototype, 'execute');

beforeEach(async () => {
  setup.documents = true;
  setup.defaultTimeoutMs = undefined;
  execute.mockReset();
  await db.insert(users).values({ id: userId });
  await db.insert(agents).values({
    id: agentId,
    userId,
    chatConfig: { newTopicHarness: 'go-v1', toolResultMaxLength: 1000 },
    plugins: ['lobe-agent'],
  });
});
afterEach(async () => {
  await db.delete(agentOperations).where(eq(agentOperations.userId, userId));
  await db.delete(users).where(eq(users.id, userId));
});

const actionId = 'act-result';
const dispatchId = 'dispatch-result';

/** Register and claim one call. The result is produced by the mocked runtime. */
async function start(args: object = {}) {
  const { turnId, acquired, dispatch, commit } = await fixture(false, { disableTools: false });
  await dispatch();
  const plan = acquired.plan!;
  const tool = plan.tools.find((item) => item.apiName === 'createTodos')!;
  const argumentsJson = JSON.stringify({ adds: ['one'], ...args });
  const argsDigest = Buffer.from(sha256(argumentsJson), 'hex');
  const call = { id: 'call-result', name: tool.name, argumentsJson };
  await withLockedTurn(db, deployment, turnId, (turn) =>
    register(
      turn,
      create(RegisterRequestSchema, {
        turnId,
        epoch: 1n,
        registrationId: 'batch',
        versions: plan.versions,
        proposals: [
          {
            actionId,
            dispatchId,
            definitionVersion: tool.version,
            originTurn: turnId,
            ownerTurn: turnId,
            iterationNo: 1,
            target: tool.target,
            deadlineMs: BigInt(Date.now() + 120000),
            argsDigest,
            call,
          },
        ],
      }),
    ),
  );
  const { grant } = await withLockedTurn(db, deployment, turnId, (turn) =>
    claim(
      turn,
      deployment,
      create(ClaimRequestSchema, {
        turnId,
        epoch: 1n,
        actionId,
        version: 1n,
        claimId: 'claim',
        executor: tool.executor,
        target: tool.target,
        argsDigest,
      }),
    ),
  );
  const request = create(InvokeToolRequestSchema, {
    turnId,
    epoch: 1n,
    actionId,
    dispatchId,
    definitionVersion: tool.version,
    target: tool.target,
    call,
    grant,
  });
  const invoke = async () => {
    const frames = [];
    for await (const frame of invokeTool(db, deployment, request, new AbortController().signal))
      frames.push(frame);
    const receipt = frames.at(-1)!.receipt!;
    await acceptWorkerReceipt(db, deployment, request, receipt);
    return { status: receipt.status, result: JSON.parse(receipt.resultJson) };
  };
  return { commit, invoke, turnId };
}
const card = async () =>
  (
    await db
      .select({
        content: messages.content,
        metadata: messages.metadata,
        error: messagePlugins.error,
        state: messagePlugins.state,
      })
      .from(messages)
      .innerJoin(messagePlugins, eq(messagePlugins.id, messages.id))
      .where(eq(messages.userId, userId))
  )[0];

describe('long tool results', () => {
  const content = Array.from({ length: 300 }, (_, i) => 'line ' + i + ' of the long result').join(
    '\n',
  );
  const archives = async () =>
    (
      await db
        .select({ content: documents.content })
        .from(documents)
        .where(eq(documents.userId, userId))
    ).filter((item) => item.content === content);

  it('uses the length set on the agent and keeps the full text readable', async () => {
    execute.mockResolvedValue({ content, success: true });
    const { invoke } = await start();
    const { result } = await invoke();
    expect(result.content.startsWith('line 0 of the long result')).toBe(true);
    expect(result.content).not.toContain('line 60 ');
    expect(result.content).toContain('Full content archived');
    expect(await archives()).toHaveLength(1);
    // Later turns read the same text that this turn received.
    expect((await card()).content).toBe(result.content);
  });

  it('only shortens the text if the run cannot read an archive', async () => {
    setup.documents = false;
    execute.mockResolvedValue({ content, success: true });
    const { invoke } = await start();
    const { result } = await invoke();
    expect(result.content).not.toContain('line 60 ');
    expect(result.content).not.toContain('archived');
    expect(await archives()).toHaveLength(0);
  });
});

describe('time allowed for a tool', () => {
  it.each([
    { name: 'the common default', expected: 120_000 },
    { name: 'the default of the tool', defaultTimeoutMs: 600_000, expected: 600_000 },
    {
      name: 'the value in the call',
      args: { timeout: 300_000 },
      defaultTimeoutMs: 600_000,
      expected: 300_000,
    },
    { name: 'the upper limit', args: { timeout: 7_200_000 }, expected: 800_000 },
    { name: 'a short value in the call', args: { timeout: 5000 }, expected: 5000 },
  ])('uses $name', async ({ args, defaultTimeoutMs, expected }) => {
    setup.defaultTimeoutMs = defaultTimeoutMs;
    execute.mockResolvedValue({ content: 'done', success: true });
    const { invoke, turnId } = await start(args);
    const left = (await readTool(db, turnId, actionId))!.expiresAt!.getTime() - Date.now();
    // The tool reports its own timeout before the call is closed.
    expect(left).toBeGreaterThan(expected);
    expect(left).toBeLessThan(Math.max(60_000, expected) + 10_000);
    await invoke();
    expect(execute.mock.calls[0][1]).toMatchObject({ executionTimeoutMs: expected });
  });
});

it('keeps the result of a finished tool if its archive cannot be prepared', async () => {
  execute.mockResolvedValue({ content: 'x'.repeat(100_000), success: true });
  const { invoke } = await start();
  setup.archiveFailures = 1;
  const { result, status } = await invoke();
  expect(setup.archiveFailures).toBe(0);
  expect(status).toBe('completed');
  expect(result.content.startsWith('xxx')).toBe(true);
  expect(result.content.length).toBeLessThan(100_000);
});

describe('stored fields of a tool result', () => {
  it('stores the error of a failed built-in tool', async () => {
    const error = { code: 'LIMIT', message: 'too many' };
    execute.mockResolvedValue({ content: 'too many', error, success: false });
    const { invoke } = await start();
    expect((await invoke()).status).toBe('failed');
    expect((await card()).error).toMatchObject(error);
  });

  it("keeps the tool's own status in its state", async () => {
    const state = { background: true, status: 'pending' };
    execute.mockResolvedValue({ content: 'started', state, success: true });
    const { invoke } = await start();
    await invoke();
    const stored = await card();
    expect(stored.state).toEqual(state);
    expect(stored.metadata).toMatchObject({ loopAction: { status: 'completed' } });
  });
});

describe('tool usage of a turn', () => {
  it('counts a call under its plugin and API name', async () => {
    execute.mockResolvedValue({ content: 'done', success: true });
    const { commit, invoke, turnId } = await start();
    await invoke();
    await commit(2n);
    const [{ usage }] = await db
      .select({ usage: agentOperations.usage })
      .from(agentOperations)
      .where(eq(agentOperations.id, turnId));
    expect(usage).toMatchObject({
      tools: { byTool: [{ calls: 1, name: 'lobe-agent/createTodos' }], totalCalls: 1 },
    });
  });
});

describe('a setting that changes after the claim', () => {
  it('still runs a tool that did not change', async () => {
    execute.mockResolvedValue({ content: 'done', success: true });
    const { invoke } = await start();
    await new UserPersonaModel(db, userId).upsertPersona({ persona: 'style' });
    expect(await invoke()).toMatchObject({ status: 'completed', result: { content: 'done' } });
  });

  it('answers a call whose tool changed without running it', async () => {
    const { invoke } = await start();
    await new UserModel(db, userId).updateSetting({
      tool: { uninstalledBuiltinTools: ['lobe-web-browsing'] },
    });
    expect(await invoke()).toMatchObject({
      status: 'failed',
      result: { content: notices.changed, error: { code: 'TOOL_CHANGED' }, success: false },
    });
    expect(execute).not.toHaveBeenCalled();
    expect((await card()).content).toBe(notices.changed);
  });
});
