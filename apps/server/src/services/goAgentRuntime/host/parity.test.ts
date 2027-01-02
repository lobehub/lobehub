// @vitest-environment node
import {
  type AgentState,
  createAgentRuntimeExecutors,
  type ToolRunResult,
} from '@lobechat/agent-runtime';
import { ToolCallProcessor } from '@lobechat/context-engine';
import { eq } from 'drizzle-orm';
import { pick } from 'es-toolkit';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MessageModel } from '@/database/models/message';
import { agentOperations, chatGroups, messagePlugins, messages } from '@/database/schemas';
import { buildHost } from '@/server/modules/AgentRuntime/buildHost';
import type { RuntimeExecutorContext } from '@/server/modules/AgentRuntime/context';
import * as executorHelpers from '@/server/modules/AgentRuntime/executorHelpers';
import { hookDispatcher } from '@/server/services/agentRuntime/hooks';
import { ToolExecutionService } from '@/server/services/toolExecution';
import { BuiltinToolsExecutor } from '@/server/services/toolExecution/builtin';
import { classifyToolError } from '@/server/services/toolExecution/errorClassification';
import { activatorRuntime } from '@/server/services/toolExecution/serverRuntimes/activator';
import type { ToolExecutionContext } from '@/server/services/toolExecution/types';

import { getTestDB } from '../../../../../../packages/database/src/core/getTestDB';
import { childKey } from '../identity';
import {
  call,
  clean,
  cleanOnceBeforeCases,
  execute,
  executeResult,
  fullState,
  ids,
  noChildren,
  parse,
  request,
  seed,
  services,
  storedByGo,
  toolRow,
} from './host.testHelper';
import { childAnchorId } from './operation';
import { toolRunFacts, type ToolStepFacts } from './runtime';
import { ToolHost } from './toolHost';

vi.mock('@/server/services/file/impls', () => ({ createFileServiceModule: () => ({}) }));

const db = await getTestDB();
type StartMember = NonNullable<RuntimeExecutorContext['execGroupMember']>;
type StartSubAgent = NonNullable<RuntimeExecutorContext['execVirtualSubAgent']>;
type Execute = (context: ToolExecutionContext) => ToolRunResult | Promise<ToolRunResult>;

let events: { event: any; type: string }[] = [];
let contexts: ToolExecutionContext[] = [];
let registered: unknown[] = [];

cleanOnceBeforeCases(db);
beforeEach(() => {
  vi.spyOn(executorHelpers, 'registerWorkFromIntent');
});
afterEach(() => {
  hookDispatcher.unregister(ids.turn);
  vi.restoreAllMocks();
});
afterAll(() => clean(db));

function observe(run: Execute, mock?: ToolRunResult) {
  events = [];
  contexts = [];
  registered = [];
  vi.spyOn(ToolExecutionService.prototype, 'executeTool').mockImplementation(
    async (_payload, context) => {
      contexts.push(context);
      return (await run(context)) as never;
    },
  );
  hookDispatcher.unregister(ids.turn);
  hookDispatcher.register(
    ids.turn,
    (['beforeToolCall', 'afterToolCall', 'onToolCallError'] as const).map((type) => ({
      handler: async (event: any) => {
        const { mock: answer, ...rest } = event;
        events.push({ event: rest, type });
        if (type === 'beforeToolCall' && mock) answer(mock);
      },
      id: type,
      type,
    })),
  );
}

/** Runs the call through the previous engine's own executor and message rows. */
async function previous(
  state: AgentState,
  run: Execute,
  mock?: ToolRunResult,
  tool = call,
  execGroupMember: StartMember = vi.fn(),
  { approved = false, execVirtualSubAgent = vi.fn() as StartSubAgent } = {},
) {
  // An approved call already has its row, and runs on it.
  await seed(db, { operation: { trigger: state.origin!.trigger }, tool, toolRow: approved });
  if (state.origin!.groupId)
    await db.insert(chatGroups).values({ id: state.origin!.groupId, userId: ids.user });
  observe(run, mock);
  const host = buildHost({
    abortSignal: new AbortController().signal,
    agentShareVisitor: state.principal?.actor?.shareVisitor,
    cancelVirtualSubAgent: vi.fn(),
    execGroupMember,
    execVirtualSubAgent,
    billingAgentId: ids.agent,
    hookDispatcher,
    isInterrupted: async () => false,
    messageModel: new MessageModel(db, ids.user),
    operationId: ids.turn,
    serverDB: db,
    stepIndex: 1,
    streamManager: {
      publishStreamChunk: async () => {},
      publishStreamEvent: async () => {},
    } as never,
    toolExecutionService: new ToolExecutionService({
      builtinToolsExecutor: {} as never,
      mcpService: {} as never,
    }),
    topicId: ids.topic,
    userId: ids.user,
  } as RuntimeExecutorContext);
  let error: unknown;
  await createAgentRuntimeExecutors(host).call_tool!(
    {
      payload: {
        parentMessageId: approved ? ids.tool : ids.assistant,
        skipCreateToolMessage: approved,
        toolCalling: { ...tool },
      },
      type: 'call_tool',
    },
    state,
  ).catch((thrown) => {
    error = thrown;
  });
  const [row] = await db
    .select({ id: messages.id })
    .from(messages)
    .where(eq(messages.parentId, ids.assistant));
  const stored = row && (await toolRow(db, row.id));
  return { contexts, error, events, registered, row: stored };
}

async function current(
  state: AgentState,
  run: Execute,
  {
    mock,
    step,
    tool = call,
  }: { mock?: ToolRunResult; step?: Partial<ToolStepFacts>; tool?: typeof call } = {},
) {
  await seed(db, { tool });
  observe(run, mock);
  const host = new ToolHost(services(db));
  const own = state.operationToolSet!.manifestMap[tool.identifier] as unknown as Record<
    string,
    unknown
  >;
  const { mcpParams: _connection, ...manifest } = own ?? {};
  const facts: Partial<ToolStepFacts> = {
    activatedToolIds: state.activatedStepTools?.map(({ id }) => id),
    cost: state.cost,
    discoveredAgentFiles: state.discoveredAgentFiles,
    model: state.modelRuntimeConfig!.model,
    provider: state.modelRuntimeConfig!.provider!,
    todoCallStreak: 0,
    usage: state.usage,
    ...step,
  };
  const result = await executeResult(
    host,
    await request(toolRunFacts(state), {
      apiName: tool.apiName,
      argumentsJson: tool.arguments,
      identifier: tool.identifier,
      manifestJson: JSON.stringify(manifest),
      source: tool.type,
      step: facts,
    }),
  );
  return { contexts, events, registered, result, row: storedByGo(result) };
}

/** Functions and rows differ by design, so only their presence is compared. */
const comparable = (context: ToolExecutionContext) => {
  const { abortSignal, mcpInteraction: _own, serverDB: _db, toolManifestMap, ...rest } = context;
  const { toolMessageId: _row, ...known } = rest as Record<string, unknown>;
  return {
    ...Object.fromEntries(
      Object.entries(known)
        .filter(([, value]) => value !== undefined)
        .map(([key, value]) => [
          key,
          ['agentMember', 'subAgent'].includes(key) ? Object.keys(value as object).sort() : value,
        ]),
    ),
    cancellable: !!abortSignal,
    toolIds: Object.keys(toolManifestMap).sort(),
  };
};
const comparableRow = (row: any) => ({
  content: row.content,
  error: row.error ?? null,
  metadata: { ...row.metadata, turnAction: undefined },
  state: row.state ?? null,
});
/** As a webhook receives it. */
const toJson = (value: unknown) => parse(JSON.stringify(value));
/** Fresh calls had no row yet in the previous engine. */
const comparableEvents = (list: typeof events) =>
  list.map(({ event, type }) => ({
    event: toJson({ ...event, toolMessageId: undefined }),
    type,
  }));

const ok: ToolRunResult = { content: 'done', state: { value: 1 }, success: true };

describe('ExecuteTool against the previous engine', () => {
  it.each([
    ['a complete run', fullState()],
    [
      'an evaluation',
      fullState({
        origin: { ...fullState().origin, trigger: 'eval' },
        plan: { eval: { memory: {} } },
      }),
    ],
    [
      'a share visitor',
      fullState({
        principal: {
          actor: {
            shareVisitor: {
              agentId: ids.agent,
              shareId: 'share',
              toolGrants: [],
              visitorUserId: 'visitor',
            },
          },
        },
      }),
    ],
    [
      'a plain run',
      fullState({
        activatedStepTools: [],
        binding: undefined,
        discoveredAgentFiles: undefined,
        plan: undefined,
        principal: undefined,
        world: {},
      }),
    ],
  ])('gives the tool the same context in %s', async (_name, state) => {
    const before = await previous(state, () => ok);
    const visitor = state.principal?.actor?.shareVisitor;
    await seed(db, { operation: { trigger: state.origin!.trigger } });
    observe(() => ok);
    const host = new ToolHost(services(db));
    await executeResult(
      host,
      await request(toolRunFacts(state), {
        manifestJson: JSON.stringify(state.operationToolSet!.manifestMap['lobe-agent']),
        scope: {
          agentId: ids.agent,
          topicId: ids.topic,
          userId: ids.user,
          visitor: visitor && { shareId: visitor.shareId, userId: visitor.visitorUserId },
        },
        step: {
          activatedToolIds: state.activatedStepTools?.map(({ id }) => id),
          discoveredAgentFiles: state.discoveredAgentFiles,
          model: 'switched-model',
          provider: 'switched-provider',
          todoCallStreak: 0,
        },
      }),
    );
    expect(before.contexts).toHaveLength(1);
    expect(contexts).toHaveLength(1);
    expect(comparable(contexts[0])).toEqual(comparable(before.contexts[0]));
    expect(contexts[0].toolManifestMap['lobe-agent']).toEqual(
      before.contexts[0].toolManifestMap['lobe-agent'],
    );
    expect(contexts[0].toolMessageId).toBe(ids.tool);
    expect(comparableEvents(events)).toEqual(comparableEvents(before.events));
  });

  it('gives an MCP tool its connection from the sealed part', async () => {
    const tool = { ...call, apiName: 'noop', identifier: 'remote', type: 'mcp' as never };
    const before = await previous(fullState(), () => ok, undefined, tool);
    const after = await current(fullState(), () => ok, { tool });
    expect(after.contexts[0].toolManifestMap.remote).toEqual(
      before.contexts[0].toolManifestMap.remote,
    );
  });

  it('lets the activator find a tool by any name the model saw', async () => {
    const activator = 'lobe-activator';
    const api = (name: string) => ({ description: name, name, parameters: {} });
    const remote = {
      api: [api('look_up'), api('note')],
      identifier: 'remote.notes',
      meta: { title: 'Notes' },
      systemRole: 'Long.',
      type: 'mcp',
    };
    const manifestMap = {
      [activator]: { api: [api('activateTools')], identifier: activator, meta: {} },
      [remote.identifier]: remote,
    };
    const { operationToolSet } = fullState();
    const state = fullState({
      activatedStepTools: [],
      operationToolSet: { ...operationToolSet!, manifestMap } as never,
    });
    const run: Execute = async (context) =>
      (await activatorRuntime.factory(context)).activateTools(JSON.parse(tool.arguments));
    const tool = {
      ...call,
      apiName: 'activateTools',
      arguments: JSON.stringify({ identifiers: ['look_up'] }),
      identifier: activator,
    };
    // As the engine sends it: what the activator reads, and no more.
    const knownTools = Object.fromEntries(
      Object.values(manifestMap).map(({ api, identifier, meta, ...rest }) => [
        identifier,
        {
          api: api.map(({ name }) => ({ name })),
          identifier,
          meta,
          ...pick(rest as { type?: string }, ['type']),
        },
      ]),
    );
    const before = await previous(state, run, undefined, tool);
    const after = await current(state, run, { step: { knownTools } as never, tool });
    expect(before.row!.content).toContain('remote.notes.look_up, remote.notes.note');
    expect(comparableRow(after.row)).toEqual(comparableRow(before.row));
  });

  const work = { externalId: 'doc', type: 'unsupported' } as never;
  const cases: Record<string, [ToolRunResult, ToolRunResult?]> = {
    'a success': [ok],
    'a failure': [{ content: 'no', error: { kind: 'stop', message: 'no' }, success: false }],
    'a stop': [{ ...ok, stop: true }],
    'a registered work': [{ ...ok, workRegistration: work }],
    'a long result': [{ ...ok, content: 'x\n'.repeat(4000) }],
    // Its view is opened from this state, by the same route for both engines.
    'an MCP App': [
      {
        ...ok,
        state: {
          content: [],
          mcpApp: { resourceUri: 'ui://view', server: 'id', toolName: 'show' },
        },
      },
    ],
    'a mock': [ok, { content: 'mocked', state: { mocked: true }, success: true }],
  };
  it.each(Object.entries(cases))(
    'stores and reports %s the same',
    async (_name, [result, mock]) => {
      const before = await previous(fullState(), () => ({ ...result }), mock);
      const beforeWorks = vi.mocked(executorHelpers.registerWorkFromIntent).mock.calls.length;
      const after = await current(fullState(), () => ({ ...result }), { mock });
      const clean = (value: string) => value.replaceAll(/agd_\w+|[\w-]{36}/g, 'ID');
      expect({ ...comparableRow(after.row), content: clean(after.row.content) }).toEqual({
        ...comparableRow(before.row),
        content: clean(before.row!.content!),
      });
      expect(after.contexts).toHaveLength(before.contexts.length);
      expect(comparableEvents(after.events).map(({ type }) => type)).toEqual(
        comparableEvents(before.events).map(({ type }) => type),
      );
      if (result.content.length < 100)
        expect(comparableEvents(after.events)).toEqual(comparableEvents(before.events));
      expect(vi.mocked(executorHelpers.registerWorkFromIntent).mock.calls.length).toBe(
        beforeWorks * 2,
      );
    },
  );

  it('refuses a call its hook blocks, before it runs', async () => {
    const block = () =>
      vi
        .spyOn(hookDispatcher, 'evaluateToolCall')
        .mockResolvedValue({ reason: 'not allowed', status: 'blocked' } as never);
    block();
    const before = await previous(fullState(), () => ok);
    const after = await current(fullState(), () => ok);
    expect(after.contexts).toHaveLength(0);
    expect(comparableRow(after.row)).toEqual(comparableRow(before.row));
    expect(comparableEvents(after.events)).toEqual(comparableEvents(before.events));
    expect(parse(after.result.metadataJson)).toMatchObject({ attempts: 0, cost: 0 });
  });

  it('withholds a result its hook blocks, after it ran', async () => {
    vi.spyOn(hookDispatcher, 'evaluateAfterToolCall').mockResolvedValue({
      reason: 'secret inside',
      status: 'blocked',
    } as never);
    const before = await previous(fullState(), () => ok);
    const after = await current(fullState(), () => ok);
    expect(after.result.content).not.toContain('done');
    expect(comparableRow(after.row)).toEqual(comparableRow(before.row));
    expect(comparableEvents(after.events)).toEqual(comparableEvents(before.events));
    expect(parse(after.result.metadataJson)).toMatchObject({ resultBlocked: true });
  });

  it('reports a tool that throws to the same hooks', async () => {
    const fail = () => {
      throw new Error('broken');
    };
    const before = await previous(fullState(), fail);
    const after = await current(fullState(), fail);
    // The previous engine left no row here. This one answers every call.
    expect(before.row).toBeUndefined();
    expect(comparableEvents(after.events)).toEqual(comparableEvents(before.events));
    expect(after.result).toMatchObject({ content: 'broken', success: false });
  });

  it('makes the same tries and hook calls when Go sends each one', async () => {
    const answers = () => {
      let tries = 0;
      return () => ({
        content: `try ${++tries}`,
        error: { kind: 'retry', message: 'busy' },
        success: false,
      });
    };
    const before = await previous(fullState(), answers());
    expect(before.contexts).toHaveLength(3);

    await seed(db);
    observe(answers());
    const host = new ToolHost(services(db));
    const state = fullState();
    const send = async (attempt: number) =>
      executeResult(
        host,
        await request(toolRunFacts(state), {
          manifestJson: JSON.stringify(state.operationToolSet!.manifestMap['lobe-agent']),
          step: {
            attempt,
            model: 'switched-model',
            provider: 'switched-provider',
            todoCallStreak: 0,
          },
        }),
      );
    expect(parse((await send(1)).errorJson).kind).toBe('retry');
    expect(parse((await send(2)).errorJson).kind).toBe('retry');
    const last = await send(3);
    expect(contexts).toHaveLength(3);
    expect(comparableRow(storedByGo(last))).toEqual(comparableRow(before.row));
    expect(comparableEvents(events)).toEqual(comparableEvents(before.events));
  });

  it('asks the hooks again when an earlier run was lost instead of answered', async () => {
    await seed(db);
    observe(() => ok);
    const host = new ToolHost(services(db));
    await executeResult(host, await request(undefined, { step: { attempt: 2 } }));
    expect(events.map(({ type }) => type)).toEqual(['beforeToolCall', 'afterToolCall']);
  });

  describe('a sub-agent whose start throws', () => {
    const tool = {
      ...call,
      apiName: 'callSubAgent',
      arguments: JSON.stringify({ description: 'research', instruction: 'go' }),
    };
    // Only the main agent may start one.
    const state = fullState({
      origin: { ...fullState().origin, lineage: undefined, sourceMessageId: ids.assistant },
    });
    /** The tool itself, with what the executor makes of an error it throws. */
    const callSubAgent: Execute = async (context) => {
      const { error, ...result } = await new BuiltinToolsExecutor(db, ids.user).execute(
        { ...tool },
        context,
      );
      return { ...result, error: classifyToolError(error) } as ToolRunResult;
    };
    const rowsOfCall = () =>
      db
        .select({ content: messages.content, id: messages.id, state: messagePlugins.state })
        .from(messages)
        .innerJoin(messagePlugins, eq(messagePlugins.id, messages.id))
        .where(eq(messagePlugins.toolCallId, ids.toolCall));
    /** What the next request says about the call. */
    const shownToModel = async () => {
      const { messages: sent } = await new ToolCallProcessor({
        model: 'model',
        provider: 'provider',
      }).process({
        initialState: {},
        isAborted: false,
        messages: await new MessageModel(db, ids.user).query({
          agentId: ids.agent,
          topicId: ids.topic,
        }),
        metadata: {},
      } as never);
      return sent.filter(({ role }) => role === 'tool').map(({ content }) => content);
    };

    it.each([
      ['once, on a new row', false, 'thread table is locked', 1],
      ['once, on the approved row', true, 'thread table is locked', 1],
      ['on every try, on a new row', false, 'fetch failed: ECONNRESET', 3],
      ['on every try, on the approved row', true, 'fetch failed: ECONNRESET', 3],
    ])(
      'has the reason in its only row when it fails %s',
      async (_name, approved, reason, tries) => {
        const fail = () =>
          vi.fn(async () => {
            throw new Error(reason);
          });
        vi.spyOn(console, 'error').mockImplementation(() => {});
        const legacyStart = fail();
        const before = await previous(state, callSubAgent, undefined, tool, undefined, {
          approved,
          execVirtualSubAgent: legacyStart as never,
        });
        expect(before.error).toBeUndefined();
        expect(legacyStart).toHaveBeenCalledTimes(tries);
        const rows = await rowsOfCall();
        expect(rows.map(({ content }) => content)).toEqual([reason]);
        expect(rows[0].state ?? {}).not.toHaveProperty('status');
        if (approved) expect(rows[0].id).toBe(ids.tool);
        expect(await shownToModel()).toEqual([reason]);
        const legacyRow = await toolRow(db, rows[0].id);

        await seed(db, {
          operation: { appContext: { sourceMessageId: ids.assistant } },
          tool,
        });
        observe(callSubAgent);
        const startSubAgent = fail();
        const host = new ToolHost(
          services(db, { children: { ...noChildren, startSubAgent } as never }),
        );
        let last;
        for (let attempt = 1; attempt <= tries; attempt++)
          last = await executeResult(
            host,
            await request(toolRunFacts(state), {
              apiName: tool.apiName,
              argumentsJson: tool.arguments,
              step: { attempt },
            }),
          );
        expect(startSubAgent).toHaveBeenCalledTimes(tries);
        // Go answers on the row it wrote before the call. The tool added none.
        // The start marked it as waiting, which Go replaces with the result.
        expect(await rowsOfCall()).toEqual([
          { content: '', id: ids.tool, state: { status: 'pending' } },
        ]);
        expect(parse(last!.metadataJson).anchors).toBeUndefined();
        const stored = storedByGo(last!);
        expect(stored.content).toBe(legacyRow.content);
        expect(stored.error).toEqual(legacyRow.error);
        expect(stored.state ?? {}).toEqual(legacyRow.state ?? {});
      },
    );
  });

  it('starts the members of a group and leaves the same rows', async () => {
    const state = fullState({ origin: { ...fullState().origin, groupId: 'host-group' } });
    const run: Execute = async ({ agentMember }) => {
      const { startedCount } = await agentMember!.run({
        members: ['a', 'b', 'c'].map((agentId) => ({ agentId, instruction: `ask ${agentId}` })),
        mode: 'in_group',
        onComplete: 'finish',
      });
      expect(startedCount).toBe(2);
      return { content: '', deferred: true, state: { type: 'broadcast' }, success: true };
    };
    const starter = () =>
      vi.fn(async ({ agentId, key }: { agentId: string; key?: string }) =>
        agentId === 'b'
          ? { error: 'no such agent', started: false }
          : { operationId: `op_${key}`, started: true, threadId: `thread-${agentId}` },
      );
    // The IDs are the only thing that may differ.
    const known = (rows: { id: string }[], value: unknown) =>
      rows.reduce(
        (text, { id }, index) => text.replaceAll(id, `row-${index}`),
        JSON.stringify(value),
      );

    const legacyStart = starter();
    await previous(state, run, undefined, call, legacyStart as never);
    const [action] = await db
      .select({ id: messages.id })
      .from(messages)
      .where(eq(messages.parentId, ids.assistant));
    const legacyAnchors = await db
      .select({
        content: messages.content,
        error: messagePlugins.error,
        id: messages.id,
        metadata: messages.metadata,
        state: messagePlugins.state,
        toolCallId: messagePlugins.toolCallId,
      })
      .from(messages)
      .innerJoin(messagePlugins, eq(messagePlugins.id, messages.id))
      .where(eq(messages.parentId, action.id))
      .orderBy(messagePlugins.toolCallId);
    const legacyRow = await toolRow(db, action.id);

    await seed(db);
    await db.insert(chatGroups).values({ id: 'host-group', userId: ids.user });
    await db.update(agentOperations).set({ chatGroupId: 'host-group' });
    observe(run);
    const startMember = starter();
    const children = { ...noChildren, startMember } as never;
    const reply = await execute(
      new ToolHost(services(db, { children })),
      await request(toolRunFacts(state)),
    );
    if (reply.case !== 'deferred') throw new Error(`Got ${reply.case}`);
    expect(reply.value).toMatchObject({ childTurnId: '', reason: 'child' });
    const { anchors, metadata, state: rowState } = parse(reply.value.requestJson);

    expect(legacyAnchors).toHaveLength(3);
    expect(
      anchors.map(({ content = '', error = null, id, metadata, state, toolCallId }: any) => ({
        content,
        error,
        id,
        metadata,
        state,
        toolCallId,
      })),
    ).toEqual(
      legacyAnchors.map(({ metadata, ...anchor }, index) => ({
        ...anchor,
        id: childAnchorId('dispatch', `${ids.toolCall}::m${index}`),
        metadata: { groupMemberAnchor: (metadata as any).groupMemberAnchor },
      })),
    );
    expect(anchors.map((anchor: any) => [anchor.childTurnId, anchor.settled])).toEqual([
      [`op_${childKey('dispatch', 0)}`, undefined],
      [undefined, true],
      [`op_${childKey('dispatch', 2)}`, undefined],
    ]);
    expect(rowState).toEqual(legacyRow.state);
    expect(metadata).toEqual({ agentCouncil: true });
    expect((legacyRow.metadata as any).agentCouncil).toBe(true);

    const asked = (spy: ReturnType<typeof starter>, rows: { id: string }[]) =>
      spy.mock.calls.map(([params]) => {
        const { key: _own, ...rest } = params as { agentId: string; key?: string };
        return parse(known(rows, rest));
      });
    expect(asked(startMember, [{ id: ids.tool }, ...anchors])).toEqual(
      asked(legacyStart, [action, ...legacyAnchors]),
    );
  });
});
