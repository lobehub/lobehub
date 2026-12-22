import { create, toBinary } from '@bufbuild/protobuf';
import { LobeActivatorManifest } from '@lobechat/builtin-tool-activator';
import { SkillsIdentifier, SkillsManifest } from '@lobechat/builtin-tool-skills';
import { type LobeToolManifest, ToolsEngine } from '@lobechat/context-engine';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { grantReceipts } from '@/database/models/agentTurn/authorization';
import { toolResults } from '@/database/models/agentTurn/toolRequests';
import { MessageModel } from '@/database/models/message';
import {
  agentLoopOutbox,
  agentOperations,
  agents,
  agentSkills,
  documents,
  environments,
  messagePlugins,
  messages,
  projectEnvironments,
  projects,
  users,
  works,
  workVersions,
} from '@/database/schemas';
import {
  ClaimRequestSchema,
  InvokeToolRequestSchema,
  RegisterRequestSchema,
} from '@/server/modules/AgentLoop/proto/action_pb';
import { SyncRequestSchema } from '@/server/modules/AgentLoop/proto/control_pb';
import {
  CommitRequestSchema,
  ModelResultSchema,
  StreamModelRequestSchema,
} from '@/server/modules/AgentLoop/proto/loop_pb';
import type { Plan } from '@/server/modules/AgentLoop/proto/plan_pb';
import { ToolExecutionService } from '@/server/services/toolExecution';

import { claim, decide, register } from './actions';
import { clearDeliveries } from './delivery.testHelper';
import { storePlan } from './plan';
import { forgetPlan } from './planProjection';
import { singleConnectionTestDB } from './singleConnection.testHelper';
import { PlanChanged } from './sources';
import { sha256 } from './state';
import { invokeTool } from './toolAdapter';
import { readCurrentPlanBundle, readPlanBundle, withLockedTurn } from './transaction';
import { createAdmissionFixture, createTurnFixture, workerProfile } from './turnFixture';
import { TurnStore } from './turnStore';

// Exercise the real resource mapping and skill gates. Only the file bytes
// are external, and an unauthorized lookup must never reach storage.
const readFile = vi.hoisted(() => vi.fn<(hash: string) => Promise<string>>());
vi.mock('@/server/services/file', () => ({
  FileService: class {
    getFileContentByHash = readFile;
  },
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
      'code.v1',
    ]),
  ),
}));
vi.mock('@/server/utils/scheduleAfterResponse', () => ({ afterUnscoped: vi.fn() }));

// Replace external discovery with two manifests and a policy. Use the actual
// ToolsEngine, SQL transactions, grant checks, approval and turn sync.
let available: string[] = [];
const docTool = 'lobe-agent-documents';
let activeBuiltin: 'lobe-activator' | typeof docTool | typeof SkillsIdentifier = 'lobe-activator';
function discover() {
  const schemas: LobeToolManifest[] = [
    LobeActivatorManifest,
    ...(activeBuiltin === SkillsIdentifier ? [SkillsManifest] : []),
    ...(activeBuiltin === docTool
      ? [
          {
            type: 'builtin' as const,
            identifier: docTool,
            meta: { title: 'Documents' },
            api: [
              {
                name: 'createDocument',
                description: 'Create a document',
                parameters: { type: 'object' as const, properties: {} },
                humanIntervention: 'always' as const,
              },
            ],
          },
        ]
      : []),
    ...available.map((identifier) => ({
      api: [
        {
          name: 'ask',
          description: 'private tool schema ' + identifier,
          parameters: { type: 'object' as const, properties: {} },
        },
      ],
      type: 'mcp' as const,
      identifier,
      meta: { title: identifier },
      systemRole: 'reference for ' + identifier,
    })),
  ];
  const toolsEngine = new ToolsEngine({
    manifestSchemas: schemas,
    enableChecker: ({ pluginId, context, model }) =>
      pluginId === 'lobe-activator' ||
      pluginId === activeBuiltin ||
      (model !== 'text-model' && pluginId !== 'denied' && !!context?.isExplicitActivation),
  });
  const toolsResult = toolsEngine.generateToolsDetailed({
    model: 'model',
    provider: 'provider',
    toolIds: [activeBuiltin],
  });
  return {
    executionPlan: { target: 'sandbox', kind: 'sandbox' },
    toolsEngine,
    toolsResult,
    tools: toolsResult.tools,
    agentPlugins: ['lobe-activator'],
    toolExecutorMap: {},
    toolManifestMap: Object.fromEntries(schemas.map((item) => [item.identifier, item])),
    toolSourceMap: Object.fromEntries(schemas.map((item) => [item.identifier, item.type])),
  };
}
vi.mock('../aiAgent/pipeline/toolDiscovery', () => ({ discoverTools: async () => discover() }));

const db = await singleConnectionTestDB();
const agentId = 'agt_loop_activation';
const userId = 'loop-activation-user';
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
  'tpc_loop_activate',
  'msg_loop_active_a',
  'msg_loop_active_b',
);
const fixture = createTurnFixture({ db, deployment, send, store, userId });
beforeEach(async () => {
  activeBuiltin = 'lobe-activator';
  available = ['catalog', 'denied', 'second'];
  await db.insert(users).values({ id: userId });
  await db
    .insert(agents)
    .values({ id: agentId, userId, chatConfig: { newTopicHarness: 'go-v1' }, plugins: available });
});
afterEach(async () => {
  vi.restoreAllMocks();
  await clearDeliveries(db, userId);
  await db.delete(agentOperations).where(eq(agentOperations.userId, userId));
  if (activeBuiltin === docTool) {
    await db.delete(projectEnvironments).where(eq(projectEnvironments.projectId, 'prj_loop_docs'));
    await db.delete(environments).where(eq(environments.userId, userId));
    await db.delete(projects).where(eq(projects.userId, userId));
  }
  await db.delete(users).where(eq(users.id, userId));
});

async function start(apiName: string, args: object, options?: Parameters<typeof send>[0]) {
  const { turnId, acquired, dispatch } = await fixture(false, {
    disableTools: false,
    ...(activeBuiltin === docTool && { appContext: { projectId: 'prj_loop_docs' } }),
    ...options,
  });
  await dispatch();
  const plan = acquired.plan!;
  const tool = plan.tools.find((t) => t.namespace === activeBuiltin && t.apiName === apiName)!;
  expect(tool).toMatchObject({
    executor: 'adapter',
    approvalRequired: activeBuiltin !== 'lobe-activator' || apiName === 'activateTools',
  });
  const argsDigest = Buffer.from(sha256(JSON.stringify(args)), 'hex');
  const actionId = 'directory-action';
  const dispatchId = 'directory-dispatch';
  const call = { id: 'call', name: tool.name, argumentsJson: JSON.stringify(args) };
  await withLockedTurn(db, deployment, turnId, (turn) =>
    register(
      turn,
      create(RegisterRequestSchema, {
        turnId,
        epoch: 1n,
        registrationId: 'directory-registration',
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
  if (tool.approvalRequired)
    await withLockedTurn(db, deployment, turnId, (turn) =>
      decide(turn, actionId, { version: 1, commandId: 'approval', decision: 'approve' }, userId),
    );
  const grant = await withLockedTurn(db, deployment, turnId, (turn) =>
    claim(
      turn,
      deployment,
      create(ClaimRequestSchema, {
        turnId,
        epoch: 1n,
        actionId,
        version: tool.approvalRequired ? 2n : 1n,
        claimId: 'directory-claim',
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
    grant: grant.grant,
  });
  const invoke = async (signal = new AbortController().signal) => {
    const frames = [];
    for await (const frame of invokeTool(db, deployment, request, signal)) frames.push(frame);
    expect(frames[0].receiptPersisted).toBe(false);
    expect(frames.at(-1)).toMatchObject({ complete: true, receiptPersisted: true });
    return JSON.parse(frames.at(-1)!.receipt!.resultJson);
  };
  const sync = (versions = plan.versions) =>
    store.sync(
      create(SyncRequestSchema, {
        turnId,
        epoch: 1n,
        lastApplied: 1n,
        historyRev: acquired.historyRev,
        workerId: 'worker',
        versions,
      }),
    );
  const bundle = () =>
    withLockedTurn(db, deployment, turnId, (turn) => readCurrentPlanBundle(turn));
  const finish = async () => {
    const receipt = await invoke();
    const step = await sync();
    const second = create(StreamModelRequestSchema, {
      turnId,
      epoch: 1n,
      attemptId: 'model-2',
      requestKey: 'request-2',
      model: acquired.model,
      provider: acquired.provider,
      iterationNo: 2,
      plan: step.plan ?? plan,
      planDigest: 'digest2',
    });
    await dispatch(second);
    const version = step.commands.find((c) => c.kind === 'receipt')?.action?.version;
    expect(version).toBeDefined();
    const result = create(ModelResultSchema, {
      attemptId: 'model-2',
      outputText: 'enabled',
      finishReason: 'stop',
      causeId: plan.causeId,
      runs: [
        {
          iterationNo: 1,
          attemptId: 'model-1',
          model: acquired.model,
          provider: acquired.provider,
          response: { id: 'first', role: 'assistant', toolCalls: [call] },
        },
        {
          iterationNo: 2,
          attemptId: 'model-2',
          model: acquired.model,
          provider: acquired.provider,
          inputs: [
            {
              id: actionId + '/' + version,
              role: 'tool',
              toolCallId: call.id,
              content: JSON.stringify(receipt),
            },
          ],
          response: { id: 'second', role: 'assistant', content: 'enabled' },
        },
      ],
    });
    const saved = create(CommitRequestSchema, {
      turnId,
      epoch: 1n,
      historyRev: acquired.historyRev,
      seenSeq: step.acceptedSeq,
      commitId: 'activation-commit',
      digest: Buffer.from(sha256(toBinary(ModelResultSchema, result)), 'hex'),
      delta: { case: 'result', value: result },
    });
    await store.commit(saved);
    if (activeBuiltin === docTool) await store.commit(saved);
  };
  return { turnId, plan, invoke, sync, bundle, finish };
}

const directory = (plan: Plan) =>
  plan.materials.find((m) => m.id === 'available_tools')?.text ?? '';
async function pendingKinds(turnId: string) {
  const events = await db
    .select({ kind: agentLoopOutbox.kind })
    .from(agentLoopOutbox)
    .where(eq(agentLoopOutbox.turnId, turnId));
  return events.map((e) => e.kind);
}

describe('scoped activation', () => {
  it.each(['retained', 'cold', 'unselected', 'removed', 'revoked'] as const)(
    'uses the resolved skill pool for a later turn reading a library reference (%s)',
    async (mode) => {
      activeBuiltin = SkillsIdentifier;
      // A cold compiler reloads the agent instead of the admission fixture.
      await db
        .update(agents)
        .set({ model: 'model', provider: 'provider', systemRole: 'role', plugins: [] })
        .where(eq(agents.id, agentId));
      const id = 'skill_loop_reference';
      const identifier = 'library-report';
      const file = 'references/report.md';
      const body = 'permitted report';
      readFile.mockReset().mockResolvedValue(body);
      await db.insert(agentSkills).values({
        id,
        identifier,
        name: 'Library Report',
        userId,
        source: 'user',
        content: 'Read references/report.md',
        description: 'A library report',
        resources: { [file]: { fileHash: 'abc', size: body.length } },
      });
      const first = await fixture(false, { disableTools: false, selectedSkillIds: [identifier] });
      await first.dispatch();
      await first.commit(1n);
      const topicId = 'tpc_loop_activate';
      const history = await new MessageModel(db, userId).query({ topicId });
      const head = history.find((message) => message.content === 'answer')!.id;
      if (mode === 'removed') {
        await db.update(agentSkills).set({ isDeleted: true }).where(eq(agentSkills.id, id));
        // Keep the API enabled through an unrelated skill. The old id must
        // be filtered even when the model can still call readReference.
        await db.insert(agentSkills).values({
          identifier: 'remaining',
          name: 'Remaining',
          userId,
          source: 'user',
          content: 'Still available',
          description: 'Another library skill',
        });
      }
      if (mode === 'unselected') {
        await db.insert(agentSkills).values({
          id: 'skill_other',
          identifier: 'library-hidden',
          name: 'Hidden',
          userId,
          source: 'user',
          content: 'Other',
          description: 'A different skill',
          resources: { [file]: { fileHash: 'xyz', size: body.length } },
        });
      }
      const { plan, invoke, bundle, turnId } = await start(
        'readReference',
        { id: mode === 'unselected' ? 'skill_other' : id, path: file },
        {
          commandId: 'continue-skills',
          appContext: { topicId },
          prompt: 'Continue',
          selectedSkillIds: mode === 'removed' ? ['remaining'] : undefined,
          clientIds: {
            assistantMessageId: 'msg_refs_a',
            userMessageId: 'msg_refs_u',
            userMessageParentId: head,
          },
        },
      );
      expect(plan.materials.some((m) => m.id === 'skill:' + identifier)).toBe(mode !== 'removed');
      const { sources } = await bundle();
      const offered = sources?.runSkillIds ?? [];
      expect(offered.includes(identifier)).toBe(mode !== 'removed');
      expect(offered).not.toContain('library-hidden');
      if (mode === 'revoked') {
        await db.update(agentSkills).set({ isDeleted: true }).where(eq(agentSkills.id, id));
        await expect(invoke()).rejects.toBeInstanceOf(PlanChanged);
        expect(readFile).not.toHaveBeenCalled();
        return;
      }
      if (mode === 'cold')
        await withLockedTurn(db, deployment, turnId, async (turn) => forgetPlan(turn));
      const result = await invoke();
      if (mode === 'retained' || mode === 'cold') {
        expect(result).toMatchObject({ success: true, content: body });
        expect(readFile).toHaveBeenCalledExactlyOnceWith('abc');
      } else {
        expect(result.success).toBe(false);
        expect(readFile).not.toHaveBeenCalled();
      }
    },
  );
  it('registers a host Work at the committed tool message with its authorized runtime scope', async () => {
    activeBuiltin = docTool;
    await db.insert(projects).values({ id: 'prj_loop_docs', userId, name: 'Sample' });
    const [doc] = await db
      .insert(documents)
      .values({
        content: 'Body',
        fileType: 'text/markdown',
        source: 'loop.md',
        sourceType: 'api',
        title: 'Loop doc',
        totalCharCount: 4,
        totalLineCount: 1,
        userId,
      })
      .returning();
    const execute = vi.spyOn(ToolExecutionService.prototype, 'executeTool').mockResolvedValue({
      success: true,
      content: 'created',
      executionTime: 2,
      workRegistration: {
        action: 'register',
        type: 'document',
        document: { changeType: 'created', documentId: doc.id, toolName: 'createDocument' },
      },
    });
    const { finish, turnId } = await start('createDocument', {});
    await finish();
    expect(execute.mock.calls[0][1]).toMatchObject({
      executionPlan: { kind: 'sandbox', target: 'sandbox' },
      projectId: 'prj_loop_docs',
      toolCallId: 'call',
      toolManifestMap: { [docTool]: { identifier: docTool } },
      userId,
      agentId,
    });
    const [card] = await db
      .select({ id: messagePlugins.id, tool: messagePlugins.identifier })
      .from(messagePlugins)
      .where(eq(messagePlugins.userId, userId));
    expect(card.tool).toBe(docTool);
    const versions = await db
      .select({
        messageId: workVersions.messageId,
        toolCallId: workVersions.toolCallId,
        op: workVersions.rootOperationId,
        counts: workVersions.cumulativeUsage,
      })
      .from(workVersions)
      .innerJoin(works, eq(works.id, workVersions.workId))
      .where(eq(works.resourceId, doc.id));
    expect(versions).toEqual([
      {
        messageId: card.id,
        toolCallId: 'call',
        op: turnId,
        counts: expect.objectContaining({
          usage: expect.objectContaining({
            llm: expect.objectContaining({ tokens: expect.objectContaining({ total: 5 }) }),
          }),
        }),
      },
    ]);
    const [record] = await db
      .select({ content: messages.content })
      .from(messages)
      .where(eq(messages.id, card.id));
    expect(record.content).toBe('created');
  });
  it('preserves the wake if the response channel has already closed', async () => {
    const { invoke, sync, turnId } = await start('activateTools', {
      identifiers: ['catalog'],
      reason: 'show',
    });
    const controller = new AbortController();
    const inFlight = invoke(controller.signal);
    controller.abort();
    await inFlight;
    expect(await pendingKinds(turnId)).toContain('receipt');
    expect((await sync()).commands.filter((c) => c.kind === 'receipt')).toHaveLength(1);
  });

  it('commits activation and receipt together and removes a grant after a refresh', async () => {
    const { invoke, plan, turnId, sync, bundle } = await start('activateTools', {
      identifiers: ['catalog____ask____mcp', 'catalog', 'denied'],
      reason: 'read',
    });
    expect(plan.tools.map((t) => t.namespace)).toEqual(['lobe-activator']);
    expect(JSON.parse(directory(plan)).available_tools).toEqual(['catalog', 'second']);
    expect(directory(plan)).not.toContain('private tool schema');
    expect(plan.materials.some((item) => item.text.includes('reference for catalog'))).toBe(false);
    const result = await invoke();
    expect(await pendingKinds(turnId)).not.toContain('receipt');
    expect(await pendingKinds(turnId)).toContain('watch');
    expect(result.state).toMatchObject({
      activatedTools: [{ identifier: 'catalog', apiCount: 1 }],
      notFound: ['denied'],
    });
    await expect(invoke()).rejects.toThrow();
    const after = await sync();
    expect(after.plan?.tools.map((t) => t.namespace)).toEqual(['lobe-activator', 'catalog']);
    expect(after.plan?.materials.some((item) => item.text.includes('reference for catalog'))).toBe(
      true,
    );
    expect(directory(after.plan!)).not.toContain('catalog');
    expect((await sync(after.plan?.versions)).plan).toBeUndefined();
    expect((await bundle()).sources?.activatedToolIds).toEqual(['catalog']);
    const receipts = await db
      .select({ seq: toolResults.acceptedSeq })
      .from(toolResults)
      .where(eq(toolResults.actionId, 'directory-action'));
    const changes = await db
      .select({ anchor: grantReceipts.anchor })
      .from(grantReceipts)
      .where(eq(grantReceipts.turnId, turnId));
    expect(receipts).toHaveLength(1);
    expect(changes.map((row) => row.anchor).sort()).toEqual([1, receipts[0].seq]);
    available = ['second'];
    await db.update(agents).set({ plugins: available }).where(eq(agents.id, agentId));
    const revoked = await sync(after.plan?.versions);
    expect(revoked.plan?.tools.map((t) => t.namespace)).toEqual(['lobe-activator']);
    expect((await bundle()).sources?.activatedToolIds).toBeUndefined();
  });
  it.each(['selected', 'explicit', 'sibling'] as const)(
    'exports an activation and continues only its own branch (%s)',
    async (mode) => {
      const { finish } = await start('activateTools', {
        identifiers: ['catalog'],
        reason: 'inspect files',
      });
      await finish();
      const topicId = 'tpc_loop_activate';
      const history = await new MessageModel(db, userId).query({ topicId });
      const row = history.find((message) => message.role === 'tool');
      expect(row?.plugin).toMatchObject({ identifier: 'lobe-activator', apiName: 'activateTools' });
      expect(row?.pluginState).toMatchObject({
        status: 'completed',
        activatedTools: [{ identifier: 'catalog' }],
      });
      expect(JSON.stringify(row?.pluginState)).not.toContain('private tool schema');
      const head = history.find((message) => message.content === 'enabled')!.id;
      const sibling = 'msg_directory_sibling';
      if (mode === 'sibling')
        await db.insert(messages).values({
          id: sibling,
          topicId,
          agentId,
          userId,
          role: 'assistant',
          content: 'other branch',
          parentId: 'msg_loop_active_a',
        });
      const next = await fixture(false, {
        commandId: 'follow-directory',
        prompt: 'continue',
        disableTools: false,
        appContext: { topicId },
        clientIds: {
          assistantMessageId: 'msg_loop_continue_a',
          userMessageId: 'msg_loop_continue_u',
          userMessageParentId: mode === 'sibling' ? sibling : head,
        },
        parentMessageId: mode === 'explicit' ? head : undefined,
      });
      const resumed = next.acquired.plan!;
      const same = mode !== 'sibling';
      expect(resumed.tools.some((t) => t.namespace === 'catalog')).toBe(same);
      expect(
        next.acquired.messages.some(
          (message) => message.role === 'tool' && message.toolCallId === 'call',
        ),
      ).toBe(same);
    },
  );
  it('does not activate a hidden or unsupported tool and skips empty revisions', async () => {
    const { invoke, sync, bundle } = await start('activateTools', {
      identifiers: ['denied'],
      reason: 'check',
    });
    expect((await invoke()).state.notFound).toEqual(['denied']);
    expect((await sync()).plan).toBeUndefined();
    expect((await bundle()).sources?.activatedToolIds).toBeUndefined();
  });
  it('pages the allowed directory and keeps search read-only', async () => {
    available = [
      ...Array.from({ length: 40 }, (_, n) => 'entry' + String(n).padStart(2, '0')),
      'denied',
    ];
    const { invoke, sync, plan, turnId } = await start('searchTools', {
      query: 'entry',
      offset: 32,
    });
    expect(JSON.parse(directory(plan)).available_tools).toHaveLength(32);
    const result = JSON.parse((await invoke()).content);
    expect(result.items).toHaveLength(8);
    expect(await pendingKinds(turnId)).not.toContain('receipt');
    const reads = await sync();
    expect(reads.commands.filter((c) => c.kind === 'receipt')).toHaveLength(1);
    expect((await sync()).commands).toEqual(reads.commands);
    expect(result.items[7]).toMatchObject({ identifier: 'entry39' });
    expect((await sync()).plan).toBeUndefined();
  });
  it('re-checks a historical tool on a model change before the next call', async () => {
    const { turnId, invoke, sync, bundle } = await start('activateTools', {
      identifiers: ['catalog'],
      reason: 'show',
    });
    await invoke();
    const prior = (await bundle()).plan;
    await withLockedTurn(db, deployment, turnId, async (turn) => {
      const { plan } = await readPlanBundle(turn);
      plan.route!.model = 'text-model';
      await storePlan(turn.db, turnId, turn.state.branchId!, plan);
    });
    await expect(bundle()).rejects.toThrow();
    const next = await sync(prior.versions);
    expect(next.plan!.tools.map((t) => t.namespace)).toEqual(['lobe-activator']);
    expect(directory(next.plan!)).toBe('');
    expect((await bundle()).sources?.projectedModel).toEqual(['provider', 'text-model']);
  });
});
