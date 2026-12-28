// @vitest-environment node
import { create } from '@bufbuild/protobuf';
import { Code, ConnectError } from '@connectrpc/connect';
import { ABORTED_TOOL_CONTENT, type ToolRunResult } from '@lobechat/agent-runtime';
import { McpInputRequiredError } from '@lobechat/mcp-elicitation/types';
import type { ExecuteToolRequest } from '@lobechat/proto/loop/host';
import {
  type SignalRequest,
  SignalResponseSchema,
  SignalStatus,
} from '@lobechat/proto/loop/signal';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MessageModel } from '@/database/models/message';
import {
  agentOperations,
  chatGroups,
  messageGroups,
  messagePlugins,
  messages,
} from '@/database/schemas';
import { ServerBlobStore } from '@/server/modules/AgentRuntime/adapters/ServerBlobStore';
import { completeDeferredShell } from '@/server/services/agentRuntime/AgentRuntimeService/asyncShellResult';
import { hookDispatcher } from '@/server/services/agentRuntime/hooks';
import * as replay from '@/server/services/contextReplay';
import { mcpService } from '@/server/services/mcp';
import * as resume from '@/server/services/mcp/elicitation/resume';
import { type HostStore, memoryStore } from '@/server/services/redis/loopHost';
import { ToolExecutionService } from '@/server/services/toolExecution';
import type { ToolExecutionContext } from '@/server/services/toolExecution/types';
import { afterTaskStats, drainAfterTasks } from '@/server/utils/requestScope';

import { getTestDB } from '../../../../../../packages/database/src/core/getTestDB';
import type { ChildLauncher } from './children';
import {
  call,
  clean,
  collect,
  deployment,
  execute,
  executeResult,
  ids,
  noChildren,
  parse,
  request,
  scope,
  seed,
  services,
  toolRow,
} from './host.testHelper';
import { childAnchorId, childTurnId, type HostOperation } from './operation';
import { materialsAfterChild } from './refresh';
import { toolRunFacts } from './runtime';
import { SealError } from './seal';
import { type HostServices, ToolHost } from './toolHost';

vi.mock('@/server/services/file/impls', () => ({ createFileServiceModule: () => ({}) }));

const db = await getTestDB();
const ok: ToolRunResult = { content: 'done', state: { value: 1 }, success: true };
type Tool = (context: ToolExecutionContext) => Promise<ToolRunResult> | ToolRunResult;

const mockTool = (tool: Tool) =>
  vi
    .spyOn(ToolExecutionService.prototype, 'executeTool')
    .mockImplementation(async (_payload, context) => (await tool(context)) as never);

/** A tool that only ends when told to, or when it is cancelled. */
function slowTool({ obeys = true } = {}) {
  const gate = Promise.withResolvers<ToolRunResult>();
  const started = Promise.withResolvers<void>();
  let signal: AbortSignal | undefined;
  const spy = mockTool((context) => {
    signal = context.abortSignal;
    if (obeys)
      signal!.addEventListener('abort', () => gate.resolve({ content: 'stopped', success: false }));
    started.resolve();
    return gate.promise;
  });
  return { finish: gate.resolve, signal: () => signal, spy, started: started.promise };
}

beforeEach(() => seed(db));
afterEach(async () => {
  await drainAfterTasks();
  vi.restoreAllMocks();
});
afterAll(() => clean(db));

const codeOf = async (stream: AsyncIterable<unknown>) => {
  try {
    for await (const _event of stream);
  } catch (error) {
    return error instanceof ConnectError ? error.code : error;
  }
};
const never = new AbortController().signal;

describe('who a call belongs to', () => {
  it.each([
    ['another user', { ...scope, userId: 'someone' }, Code.PermissionDenied],
    ['another topic', { ...scope, topicId: 'other' }, Code.PermissionDenied],
    ['another workspace', { ...scope, workspaceId: 'team' }, Code.PermissionDenied],
    [
      'a visitor the turn was not started for',
      { ...scope, visitor: { shareId: 's', userId: 'v' } },
      Code.PermissionDenied,
    ],
  ])('refuses %s', async (_name, other, code) => {
    const tool = mockTool(() => ok);
    const host = new ToolHost(services(db));
    expect(await codeOf(host.execute(await request(undefined, { scope: other }), never))).toBe(
      code,
    );
    expect(tool).not.toHaveBeenCalled();
  });

  it('refuses facts sealed for another turn, and facts it did not seal', async () => {
    const tool = mockTool(() => ok);
    await db.insert(agentOperations).values({
      agentId: ids.agent,
      id: 'op_other',
      status: 'running',
      topicId: ids.topic,
      userId: ids.user,
    });
    const host = new ToolHost(services(db));
    const moved = await request(undefined, { turnId: 'op_other' });
    expect(await codeOf(host.execute(moved, never))).toBe(Code.InvalidArgument);
    const forged = await request(undefined, {
      runtimeJson: JSON.stringify({
        run: Buffer.from('{"tools":{}}').toString('base64'),
        step: { mode: 'single', model: 'm', provider: 'p' },
      }),
    });
    expect(await codeOf(host.execute(forged, never))).toBe(Code.InvalidArgument);
    expect(tool).not.toHaveBeenCalled();
  });

  it('starts nothing for an ended turn, but still returns what it had', async () => {
    const tool = mockTool(() => ok);
    const host = new ToolHost(services(db));
    const message = await request();
    await executeResult(host, message);
    await db
      .update(agentOperations)
      .set({ status: 'done' })
      .where(eq(agentOperations.id, ids.turn));
    expect((await executeResult(host, message)).content).toBe('done');
    const next = await request(undefined, { dispatchId: 'next' });
    expect(await codeOf(host.execute(next, never))).toBe(Code.FailedPrecondition);
    expect(tool).toHaveBeenCalledTimes(1);
  });
});

it('gives the tool the definition its call was made from, with the account to choose', async () => {
  const definition = {
    accountParam: 'account',
    api: [{ description: '', name: 'send', parameters: {} }],
    identifier: 'gmail',
    meta: {},
    type: 'builtin',
  };
  let seen: unknown;
  mockTool(({ toolManifestMap }) => {
    seen = toolManifestMap?.gmail;
    return ok;
  });
  await execute(
    new ToolHost(services(db)),
    await request(undefined, {
      apiName: 'send',
      argumentsJson: '{}',
      identifier: 'gmail',
      manifestJson: JSON.stringify(definition),
      source: 'lobehubSkill',
    }),
  );
  expect(seen).toEqual(definition);
});

describe('sending a call again', () => {
  it('joins the run that is going on, on this replica and on another one', async () => {
    const { finish, spy, started } = slowTool();
    const store = memoryStore();
    const [here, there] = [1, 2].map(() => new ToolHost(services(db, { store })));
    const message = await request();
    const first = executeResult(here, message);
    await started;
    const second = executeResult(here, message);
    const third = executeResult(there, message);
    finish(ok);
    const results = await Promise.all([first, second, third]);
    expect(results.map(({ content }) => content)).toEqual(['done', 'done', 'done']);
    expect(spy).toHaveBeenCalledTimes(1);
    // And after it ended.
    expect((await executeResult(there, message)).content).toBe('done');
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('runs again for a higher attempt', async () => {
    const tool = mockTool(() => ok);
    const host = new ToolHost(services(db));
    await executeResult(host, await request());
    await executeResult(host, await request(undefined, { step: { attempt: 2 } }));
    expect(tool).toHaveBeenCalledTimes(2);
  });

  it('starts nothing when the connection is gone before Accepted was taken', async () => {
    const tool = mockTool(() => ok);
    const host = new ToolHost(services(db));
    const message = await request();
    const lost = new AbortController();
    const stream = host.execute(message, lost.signal);
    expect((await stream.next()).value?.kind.case).toBe('accepted');
    lost.abort();
    await stream.next();
    expect(tool).not.toHaveBeenCalled();
    expect((await executeResult(host, message)).content).toBe('done');
    expect(tool).toHaveBeenCalledTimes(1);
  });

  it('says the tool did not start when the replica that took it is gone', async () => {
    const store = memoryStore();
    const message = await request();
    const died = new ToolHost(services(db, { store })).execute(message, never);
    await died.next();
    const other = new ToolHost(services(db, { store })).execute(message, never);
    expect((await other.next()).value?.kind.case).toBe('accepted');
    const waiting = codeOf(other);
    await died.return(undefined);
    expect(await waiting).toBe(Code.Unavailable);
  });

  it('never runs a call again because much time went by since it started', async () => {
    const { finish, spy, started } = slowTool({ obeys: false });
    const store = memoryStore();
    const lost = new AbortController();
    const first = collect(
      new ToolHost(services(db, { store })).execute(
        await request(undefined, { deadlineMs: BigInt(Date.now() + 60_000) }),
        lost.signal,
      ),
    );
    await started;
    lost.abort();
    await first;

    const later = Date.now() + 30 * 60 * 60_000;
    const clock = vi.spyOn(Date, 'now').mockReturnValue(later);
    const again = await request(undefined, { deadlineMs: BigInt(later - 9_500) });
    const code = codeOf(new ToolHost(services(db, { store })).execute(again, never));
    await Promise.race([
      code,
      vi.waitFor(() => expect(spy).toHaveBeenCalledTimes(2)).catch(() => {}),
    ]);
    clock.mockRestore();
    finish(ok);
    expect(await code).toBe(Code.DeadlineExceeded);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('starts once when a slow connection held Accepted back', async () => {
    const tool = mockTool(() => ok);
    const store = memoryStore();
    const message = await request();
    const slow = new ToolHost(services(db, { store })).execute(message, never);
    await slow.next();
    const now = Date.now();
    vi.spyOn(Date, 'now').mockImplementation(() => now + 60_000);
    expect((await executeResult(new ToolHost(services(db, { store })), message)).content).toBe(
      'done',
    );
    const [reply] = await collect(slow);
    expect(reply.kind).toMatchObject({ case: 'result', value: { content: 'done' } });
    expect(tool).toHaveBeenCalledTimes(1);
  });

  it.each(['the database', 'Redis'])('asks for the call again when %s is away', async (what) => {
    const tool = mockTool(() => ok);
    const lost = () => Promise.reject(new Error('Connection is closed.'));
    const store = { ...memoryStore(), ...(what === 'Redis' && { setNew: lost }) };
    const broken = { select: () => ({ from: () => ({ where: lost }) }) } as never;
    const host = new ToolHost(services(what === 'Redis' ? db : broken, { store }));
    expect(await codeOf(host.execute(await request(), never))).toBe(Code.Unavailable);
    expect(tool).not.toHaveBeenCalled();
  });

  it('says the outcome is unknown at the deadline of a lost run', async () => {
    const store = memoryStore();
    const message = await request(undefined, { deadlineMs: BigInt(Date.now() - 9_500) });
    // What a killed process leaves behind.
    const tool = mockTool(() => ok);
    vi.spyOn(store, 'get').mockImplementation(async (key) =>
      key.startsWith('tool:started:') ? '1' : null,
    );
    expect(await codeOf(new ToolHost(services(db, { store })).execute(message, never))).toBe(
      Code.DeadlineExceeded,
    );
    expect(tool).not.toHaveBeenCalled();
  });
});

describe('a lost connection', () => {
  const start = async (signal: (request: SignalRequest) => Promise<any>) => {
    const tool = slowTool();
    const host = new ToolHost(services(db, { signal }));
    const lost = new AbortController();
    const message = await request();
    const stream = collect(host.execute(message, lost.signal));
    await tool.started;
    lost.abort();
    await stream;
    return { host, message, tool };
  };
  const status = (value: SignalStatus, currentJson = '') =>
    create(SignalResponseSchema, { currentJson, status: value });

  it('does not cancel the tool, and hands its result back until Go has it', async () => {
    const answers = [
      () => Promise.reject(new ConnectError('down', Code.Unavailable)),
      async () => status(SignalStatus.FULL),
      async () => status(SignalStatus.ACCEPTED),
    ];
    const signal = vi.fn((_request: SignalRequest) => answers.shift()!());
    const { tool } = await start(signal);
    expect(tool.signal()!.aborted).toBe(false);
    expect(afterTaskStats().running).toBeGreaterThan(0);
    tool.finish(ok);
    // The process waits for the hand over.
    await drainAfterTasks();
    expect(signal).toHaveBeenCalledTimes(3);
    const sent = signal.mock.calls.map(([message]) => message);
    expect(new Set(sent.map(({ signalId }) => signalId)).size).toBe(1);
    expect(sent[0].turnId).toBe(ids.turn);
    expect(sent[0].kind).toMatchObject({
      case: 'toolResult',
      value: { content: 'done', dispatchId: 'dispatch', success: true },
    });
  });

  it('does not signal a result that a second stream took', async () => {
    const signal = vi.fn();
    const { host, message, tool } = await start(signal);
    const again = executeResult(host, message);
    await new Promise((resolve) => setTimeout(resolve, 20));
    tool.finish(ok);
    expect((await again).content).toBe('done');
    await drainAfterTasks();
    expect(signal).not.toHaveBeenCalled();
  });

  const settle = async (content: string, currentJson?: string) => {
    await new MessageModel(db, ids.user).updateToolMessage(ids.tool, { content });
    const { tool } = await start(async () => status(SignalStatus.TURN_ENDED, currentJson));
    tool.finish({ ...ok, executionTime: 5 });
    await drainAfterTasks();
    return toolRow(db);
  };

  it('shows a late result on the card of an ended turn', async () => {
    expect(await settle(ABORTED_TOOL_CONTENT)).toMatchObject({
      content: 'done',
      metadata: { loopAction: { dispatchId: 'dispatch' }, toolResultSuccess: true },
      state: { value: 1 },
    });
    expect(await settle('Outcome unknown', '{"content":"Outcome unknown"}')).toMatchObject({
      content: 'done',
    });
  });

  it.each(['edited by the user', ''])(
    'keeps what the user made of the card: %j',
    async (content) => {
      expect(await settle(content)).toMatchObject({ content, state: { value: 1 } });
    },
  );

  // The previous engine did not wait for the tool either.
  it('leaves the card of a stopped turn as it is', async () => {
    const turn = (value: 'interrupted' | 'running') =>
      db.update(agentOperations).set({ status: value }).where(eq(agentOperations.id, ids.turn));
    for (const answer of [
      async () => status(SignalStatus.TURN_ENDED),
      () => Promise.reject(new ConnectError('gone', Code.NotFound)),
    ]) {
      await turn('running');
      const { tool } = await start(answer);
      await db
        .update(messages)
        .set({ content: ABORTED_TOOL_CONTENT })
        .where(eq(messages.id, ids.tool));
      await turn('interrupted');
      tool.finish(ok);
      await drainAfterTasks();
      expect(await toolRow(db)).toMatchObject({ content: ABORTED_TOOL_CONTENT, state: null });
    }
  });

  it('does not bring a deleted card back, and stops when the turn is gone', async () => {
    const { tool } = await start(() => Promise.reject(new ConnectError('gone', Code.NotFound)));
    await db.delete(messages).where(eq(messages.id, ids.tool));
    await db
      .update(agentOperations)
      .set({ status: 'done' })
      .where(eq(agentOperations.id, ids.turn));
    tool.finish(ok);
    await drainAfterTasks();
    expect(await toolRow(db)).toBeUndefined();
  });
});

describe('ending a call early', () => {
  const parent = { id: ids.turn } as HostOperation;
  it('cancels it on the replica that runs it and returns the real result', async () => {
    const tool = slowTool({ obeys: false });
    const store = memoryStore();
    const host = new ToolHost(services(db, { store }));
    const result = executeResult(host, await request());
    await tool.started;
    await new ToolHost(services(db, { store })).cancel(parent, ['other']);
    expect(tool.signal()!.aborted).toBe(false);
    await new ToolHost(services(db, { store })).cancel(parent, ['dispatch']);
    expect(tool.signal()!.aborted).toBe(true);
    tool.finish({ content: 'written half', success: true });
    const { content, metadataJson } = await result;
    expect(content).toBe('written half');
    expect(parse(metadataJson)).toMatchObject({ aborted: true });
  });

  it('does not start a call that was cancelled before it arrived', async () => {
    const tool = mockTool(() => ok);
    const store = memoryStore();
    const host = new ToolHost(services(db, { store }));
    await host.cancel(parent, ['dispatch']);
    const { content, metadataJson, success } = await executeResult(host, await request());
    expect(tool).not.toHaveBeenCalled();
    expect({ content, success }).toEqual({ content: ABORTED_TOOL_CONTENT, success: false });
    expect(parse(metadataJson)).toMatchObject({ aborted: true, attempts: 0 });
  });

  it('cancels it at the deadline Go gave', async () => {
    const tool = slowTool();
    const host = new ToolHost(services(db));
    const started = Date.now();
    const { metadataJson } = await executeResult(
      host,
      await request(undefined, { deadlineMs: BigInt(started + 300) }),
    );
    expect(tool.signal()!.aborted).toBe(true);
    expect(Date.now() - started).toBeGreaterThanOrEqual(290);
    expect(parse(metadataJson)).toMatchObject({ aborted: true });
  });
});

describe('waiting for children', () => {
  const launcher = (values: Partial<ChildLauncher>) => ({ ...noChildren, ...values });
  const deferred = async (host: ToolHost, message: ExecuteToolRequest) => {
    const reply = await execute(host, message);
    if (reply.case !== 'deferred') throw new Error(`Got ${reply.case}`);
    return reply.value;
  };

  it('starts one sub-agent per call with an ID made from the call', async () => {
    const startSubAgent = vi.fn(async ({ turnId }: { turnId: string }) => ({
      operationId: turnId,
      success: true,
      threadId: 'thread',
    }));
    mockTool(async ({ subAgent }) => {
      await subAgent!.run({ agentId: ids.agent, description: 'd', instruction: 'go' } as never);
      return { content: '', deferred: true, state: { threadId: 'thread' }, success: true };
    });
    const children = launcher({ startSubAgent } as never);
    const values = services(db, { children, refreshMaterials: vi.fn() });
    const host = new ToolHost(values);
    const reply = await deferred(host, await request());
    // Whatever the child changes is looked up when it ends, not now.
    expect(values.refreshMaterials).not.toHaveBeenCalled();
    const result = { content: 'answer', success: true };
    const operation = { id: ids.turn } as never;
    await materialsAfterChild(values, operation, 'dispatch', result);
    expect(values.refreshMaterials).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        late: true,
        request: expect.objectContaining({ identifier: call.identifier, source: call.type }),
        result,
      }),
      deployment,
    );
    expect(reply).toMatchObject({ childTurnId: childTurnId('dispatch'), reason: 'child' });
    expect(parse(reply.requestJson).state).toMatchObject({ status: 'pending' });
    expect(startSubAgent).toHaveBeenCalledWith(
      expect.objectContaining({ turnId: childTurnId('dispatch') }),
      expect.objectContaining({ dispatchId: 'dispatch' }),
    );
    // Go stores the rest.
    expect((await toolRow(db)).state).toEqual({ status: 'pending' });
    await deferred(host, await request(undefined, { step: { attempt: 2 } }));
    expect(startSubAgent.mock.calls[1][0].turnId).toBe(childTurnId('dispatch'));
  });

  describe('of a call that is cancelled', () => {
    const run = () =>
      mockTool(async ({ subAgent }) => {
        await subAgent!.run({ agentId: ids.agent, description: 'd', instruction: 'go' } as never);
        return { content: '', deferred: true, state: { threadId: 'thread' }, success: true };
      });
    const parent = { id: ids.turn } as HostOperation;

    it('stops what it started before, and is told again when that fails', async () => {
      const stopStarted = vi.fn(async () => {});
      const host = new ToolHost(services(db, { children: launcher({ stopStarted }) }));
      await host.cancel(parent, ['dispatch']);
      expect(stopStarted).toHaveBeenCalledExactlyOnceWith(parent, ['dispatch']);
      stopStarted.mockRejectedValueOnce(new Error('down'));
      await expect(host.cancel(parent, ['dispatch'])).rejects.toThrow('down');
    });

    it('stops a sub-agent whose start was under way', async () => {
      run();
      const starting = Promise.withResolvers<void>();
      const row = Promise.withResolvers<void>();
      const startSubAgent = vi.fn(async ({ turnId }: { turnId: string }) => {
        starting.resolve();
        await row.promise;
        return { operationId: turnId, success: true, threadId: 'thread' };
      });
      const stopStarted = vi.fn(async () => {});
      const store = memoryStore();
      const children = launcher({ startSubAgent, stopStarted } as never);
      const host = new ToolHost(services(db, { children, store }));
      const message = await request();
      const reply = execute(host, message);
      await starting.promise;
      // The event reaches another replica, which cannot see the child yet.
      await new ToolHost(services(db, { children, store })).cancel(parent, ['dispatch']);
      expect(stopStarted).toHaveBeenCalledOnce();
      stopStarted.mockRejectedValueOnce(new Error('down'));
      row.resolve();
      await reply;
      await vi.waitFor(() => expect(stopStarted).toHaveBeenCalledTimes(3), 3000);
      expect(stopStarted).toHaveBeenLastCalledWith(expect.objectContaining({ id: ids.turn }), [
        'dispatch',
      ]);
    });

    it('starts nothing once the call was cancelled', async () => {
      const startSubAgent = vi.fn();
      const store = memoryStore();
      const values = services(db, { children: launcher({ startSubAgent } as never), store });
      const host = new ToolHost(values);
      mockTool(async ({ subAgent }) => {
        await host.cancel(parent, ['dispatch']);
        await subAgent!.run({ agentId: ids.agent, description: 'd', instruction: 'go' } as never);
        return ok;
      });
      await execute(host, await request());
      await drainAfterTasks();
      expect(startSubAgent).not.toHaveBeenCalled();
    });

    it('leaves the child of a call alone that goes on', async () => {
      run();
      const startSubAgent = vi.fn(async ({ turnId }: { turnId: string }) => ({
        operationId: turnId,
        success: true,
        threadId: 'thread',
      }));
      const stopStarted = vi.fn(async () => {});
      const children = launcher({ startSubAgent, stopStarted } as never);
      await deferred(new ToolHost(services(db, { children })), await request());
      expect(stopStarted).not.toHaveBeenCalled();
    });
  });

  it('counts background starts one at a time, over all replicas', async () => {
    const store = memoryStore();
    let going = 0;
    let most = 0;
    mockTool(async () => {
      most = Math.max(most, ++going);
      await new Promise((resolve) => setTimeout(resolve, 30));
      going -= 1;
      return ok;
    });
    const send = async (dispatchId: string, runInBackground: boolean) =>
      executeResult(
        new ToolHost(services(db, { store })),
        await request(undefined, {
          argumentsJson: JSON.stringify({ runInBackground }),
          dispatchId,
        }),
      );
    await Promise.all(['a', 'b', 'c'].map((id) => send(id, true)));
    expect(most).toBe(1);
    await Promise.all(['d', 'e', 'f'].map((id) => send(id, false)));
    expect(most).toBeGreaterThan(1);
  });
});

describe('a group action', () => {
  // The three members are the turns below; the second one cannot start.
  const refreshMaterials = async () => ({ input: { a: 1 } });
  const start = async (store: HostStore, signal: HostServices['signal'], ends: () => void) => {
    mockTool(async ({ agentMember }) => {
      await agentMember!.run({
        members: ['a', 'b', 'c'].map((agentId) => ({ agentId, instruction: 'go' })),
        mode: 'in_group',
        onComplete: 'resume',
      });
      return { content: '', deferred: true, state: { type: 'broadcast' }, success: true };
    });
    const startMember = vi.fn(async ({ agentId }: { agentId: string }) => {
      if (agentId === 'c') await ends();
      return { started: agentId !== 'b' };
    });
    const children = { ...noChildren, startMember } as never;
    await db.update(agentOperations).set({ chatGroupId: 'host-group' });
    const facts = toolRunFacts({ origin: { groupId: 'host-group' } } as never);
    const values = { children, refreshMaterials, signal, store };
    return execute(new ToolHost(services(db, values)), await request(facts));
  };
  const report = async (store: HostStore, signal: HostServices['signal'], index: number) => {
    const { reportChild } = await import('./childResult');
    const child = {
      createdAt: new Date(1000),
      id: childTurnId('dispatch', index),
      metadata: {
        groupMemberBridge: {
          anchorMessageId: childAnchorId('dispatch', `${ids.toolCall}::m${index}`),
          expectedMembers: 3,
          groupToolMessageId: ids.tool,
          mode: 'in_group',
          onComplete: 'resume',
          parentOperationId: ids.turn,
        },
      },
      parentOperationId: ids.turn,
    };
    const state = { messages: [], origin: { agentId: 'member', topicId: ids.topic } };
    const childScope = { ...scope, parentDispatchId: 'dispatch' };
    await reportChild(
      { db, deployment, refreshMaterials, signal, store },
      child as never,
      childScope as never,
      state as never,
      'done',
    );
  };
  const sent = (signal: { mock: { calls: any[][] } }) =>
    signal.mock.calls.map(([{ kind }]) => kind.value.dispatchId);

  beforeEach(async () => {
    await db.insert(chatGroups).values({ id: 'host-group', userId: ids.user });
    await db.insert(messages).values({
      content: 'What the first one said',
      metadata: { operationId: childTurnId('dispatch', 0) } as never,
      role: 'assistant',
      topicId: ids.topic,
      userId: ids.user,
    });
  });

  // A member reads the conversation as soon as it starts, the call included.
  it('says that it waits before a member starts', async () => {
    let seen: Awaited<ReturnType<typeof toolRow>> | undefined;
    const signal = vi.fn(async () =>
      create(SignalResponseSchema, { status: SignalStatus.ACCEPTED }),
    );
    await start(memoryStore(), signal, async () => {
      seen = await toolRow(db);
    });
    expect(seen).toMatchObject({
      metadata: { agentCouncil: true },
      state: { expectedMembers: 3, onComplete: 'resume', status: 'pending' },
    });
  });

  it('ends after its last member, whichever comes last', async () => {
    const accepted = async () => create(SignalResponseSchema, { status: SignalStatus.ACCEPTED });
    const [first, last] = [0, 2].map((i) => childAnchorId('dispatch', `${ids.toolCall}::m${i}`));

    // One member ends before the action has started them all.
    const store = memoryStore();
    const signal = vi.fn((_request: any) => accepted());
    const reply = await start(store, signal, () => report(store, signal, 0));
    expect(reply.case).toBe('deferred');
    expect(sent(signal)).toEqual([first]);
    await report(store, signal, 2);
    expect(sent(signal)).toEqual([first, last, 'dispatch']);
    // Go has written none of the members' rows yet.
    const { content, materialsPatchJson } = signal.mock.calls.at(-1)![0].kind.value;
    expect(materialsPatchJson).toBe('{"input":{"a":1}}');
    expect(content).toContain('2 of 3 agent members completed; 1 did not.');
    expect(content.match(/<member_result .*>/g)).toEqual([
      '<member_result index="1" agentId="a" status="completed">',
      '<member_result index="2" agentId="b" status="error">',
      '<member_result index="3" agentId="c" status="completed">',
    ]);
    expect(content).toContain('What the first one said');

    // All of them do.
    const other = memoryStore();
    const early = vi.fn(accepted);
    await start(other, early, async () => {
      await report(other, early, 0);
      await report(other, early, 2);
    });
    expect(sent(early)).toEqual([first, last, 'dispatch']);
  });

  it('hands over the whole conversation when a member summarized some of it', async () => {
    const accepted = async () => create(SignalResponseSchema, { status: SignalStatus.ACCEPTED });
    const store = memoryStore();
    const summarize = async (id: string, updatedAt: Date) => {
      const group = { content: `summary ${id}`, id, topicId: ids.topic, type: 'compression' };
      await db.insert(messageGroups).values({ ...group, updatedAt, userId: ids.user });
      await db.insert(messages).values({
        content: `before ${id}`,
        messageGroupId: id,
        role: 'user',
        topicId: ids.topic,
        userId: ids.user,
      });
    };
    const heard = async () => {
      const signal = vi.fn((_request: any) => accepted());
      await start(store, signal, () => report(store, signal, 0));
      await report(store, signal, 2);
      const { messagesJson, metadataJson } = signal.mock.calls.at(-1)![0].kind.value;
      return { ...parse(metadataJson), messages: messagesJson && parse(messagesJson) };
    };

    // One the supervisor had when it made the call.
    await summarize('older', new Date(Date.now() - 3_600_000));
    expect(await heard()).toEqual({ mergeState: true, messages: '' });

    await summarize('newer', new Date(Date.now() + 1000));
    const { messages: whole, wholeConversationAt } = await heard();
    expect(wholeConversationAt).toEqual(expect.any(Number));
    expect(whole.map(({ content }: { content: string }) => content)).toEqual([
      'summary older',
      'summary newer',
    ]);
  });

  it('fails at once when no member can start', async () => {
    mockTool(async ({ agentMember }) => {
      const { errors, started } = await agentMember!.run({
        members: ['a', 'b'].map((agentId) => ({ agentId, instruction: 'go' })),
        mode: 'in_group',
        onComplete: 'resume',
      });
      expect(started).toBe(false);
      return { content: errors!.join(), success: false };
    });
    const startMember = vi.fn(async () => ({ error: 'full', started: false }));
    const signal = vi.fn();
    const children = { ...noChildren, startMember } as never;
    await db.update(agentOperations).set({ chatGroupId: 'host-group' });
    const result = await executeResult(
      new ToolHost(services(db, { children, signal })),
      await request(toolRunFacts({ origin: { groupId: 'host-group' } } as never)),
    );
    expect(result).toMatchObject({ content: 'full,full', success: false });
    expect(parse(result.metadataJson).anchors).toBeUndefined();
    expect(signal).not.toHaveBeenCalled();
  });
});

describe('a command that reports by itself', () => {
  const command = {
    apiName: 'runCommand',
    argumentsJson: '{"command":"sleep"}',
    identifier: 'lobe-local-system',
  };

  it('waits, and ends as the previous engine ends it when the device stays silent', async () => {
    mockTool(() => ({
      content: '',
      state: { commandId: 'shell-1', completionWatch: true, running: true },
      success: true,
    }));
    const reply = await execute(new ToolHost(services(db)), await request(undefined, command));
    if (reply.case !== 'deferred') throw new Error(`Got ${reply.case}`);
    const { continuation, nextCheckMs, reason, requestJson } = reply.value;
    const { state } = parse(requestJson);
    expect(reason).toBe('remote');
    expect(state).toMatchObject({ asyncShell: { commandId: 'shell-1' }, status: 'pending' });
    expect(Number(nextCheckMs)).toBeGreaterThan(Date.now());

    // The previous engine, with the same placeholder on the row.
    await db.update(messagePlugins).set({ state }).where(eq(messagePlugins.id, ids.tool));
    await completeDeferredShell(
      {
        controlCompletedToolResult: async ({ result }) => ({
          blocked: false,
          cancelled: false,
          result,
        }),
        findParkedToolMessageId: async () => ids.tool,
        messageModel: new MessageModel(db, ids.user),
        tryResumeParentFromAsyncTool: async () => true,
      },
      {
        operationId: ids.turn,
        reason: 'timeout',
        result: { content: null, success: false, toolCallId: ids.toolCall },
      },
    );
    const legacy = await toolRow(db);
    await seed(db);

    const again = await request(undefined, { ...command, continuation });
    const result = await executeResult(new ToolHost(services(db)), again);
    expect(result).toMatchObject({ content: legacy.content, success: false });
    expect(parse(result.errorJson)).toEqual(legacy.error);
    expect(parse(result.stateJson)).toEqual({
      ...(legacy.state as object),
      finishedAt: expect.any(String),
    });

    vi.spyOn(hookDispatcher, 'hasAfterToolCallControl').mockReturnValue(true);
    vi.spyOn(hookDispatcher, 'evaluateAfterToolCall').mockResolvedValue({
      reason: 'not for the model',
      status: 'blocked',
    } as never);
    const blocked = await executeResult(new ToolHost(services(db)), again);
    expect(parse(blocked.stateJson)).toMatchObject({ type: 'blocked' });
  });
});

it('returns the materials a tool changed, and its result when they cannot be read', async () => {
  mockTool(() => ok);
  const refreshMaterials = vi
    .fn<NonNullable<HostServices['refreshMaterials']>>()
    .mockResolvedValueOnce({ credentials: ['a'] })
    .mockRejectedValueOnce(new Error('unreachable'));
  const host = new ToolHost(services(db, { refreshMaterials }));
  const changed = await executeResult(host, await request());
  expect(parse(changed.materialsPatchJson)).toEqual({ credentials: ['a'] });
  const unread = await executeResult(host, await request(undefined, { dispatchId: 'other' }));
  expect(unread).toMatchObject({ content: 'done', materialsPatchJson: '', success: true });
});

describe('questions of an MCP server', () => {
  const requests = {
    name: {
      message: 'Who?',
      requestedSchema: {
        properties: { name: { type: 'string' } },
        required: ['name'],
        type: 'object',
      },
    },
  };
  const checkpoint = (rounds = 1) => ({
    inputRequired: {
      inputRequests: { name: { method: 'elicitation/create', params: requests.name } },
      requestState: 'state',
    },
    round: rounds,
  });
  const facts = toolRunFacts({
    operationToolSet: {
      enabledToolIds: ['remote'],
      manifestMap: {
        remote: {
          api: [{ description: '', name: 'noop', parameters: {} as never }],
          identifier: 'remote',
          mcpParams: { type: 'http', url: 'https://mcp.example.com' },
          meta: {},
          type: 'mcp',
        },
      },
      sourceMap: { remote: 'mcp' },
      tools: [],
    } as never,
  });
  const message = (values: Parameters<typeof request>[1] = {}) =>
    request(facts, {
      apiName: 'noop',
      argumentsJson: '{}',
      identifier: 'remote',
      manifestJson: JSON.stringify({
        api: [{ description: '', name: 'noop', parameters: {} }],
        identifier: 'remote',
        meta: {},
        type: 'mcp',
      }),
      source: 'mcp',
      ...values,
    });
  const manifest = {
    api: [{ name: 'noop' }],
    identifier: 'remote',
    mcpParams: { type: 'http', url: 'https://mcp.example.com' },
    meta: {},
    type: 'mcp',
  };
  const answer = { name: { action: 'accept', content: { name: 'Ann' } } };

  beforeEach(() => {
    vi.spyOn(resume, 'resolveMcpInvocationManifest').mockResolvedValue(manifest as never);
  });

  const suspended = async (host: ToolHost) => {
    const reply = await execute(host, await message());
    if (reply.case !== 'deferred') throw new Error(`Got ${JSON.stringify(reply.value)}`);
    return reply.value;
  };

  it('continues on any replica from what Go stored', async () => {
    const callTool = vi
      .spyOn(mcpService, 'callTool')
      .mockRejectedValueOnce(new McpInputRequiredError(checkpoint() as never))
      .mockResolvedValue({ content: 'hello Ann', state: {}, success: true } as never);
    const question = await suspended(new ToolHost(services(db)));
    expect(question.reason).toBe('input');
    expect(Number(question.nextCheckMs)).toBeGreaterThan(Date.now());
    const { held, request: shown } = parse(question.requestJson);
    // The call has ended, so its answer starts a request of its own.
    expect(held).toBeUndefined();
    expect(shown).toMatchObject({
      kind: 'mcp_elicitation',
      requests: { name: { message: 'Who?' } },
    });
    expect(Buffer.from(question.continuation).toString('latin1')).not.toContain('requestState');
    expect((await toolRow(db)).state).toBeNull();

    // Nothing is shared with the first process.
    const { content } = await executeResult(
      new ToolHost(services(db)),
      await message({ answerJson: JSON.stringify(answer), continuation: question.continuation }),
    );
    expect(content).toBe('hello Ann');
    expect(callTool).toHaveBeenCalledTimes(2);
    expect(callTool.mock.calls[1][0].elicitation?.continuation).toMatchObject({
      inputResponses: answer,
      round: 1,
    });
  });

  it('does not call the server again without a fitting answer', async () => {
    const callTool = vi
      .spyOn(mcpService, 'callTool')
      .mockRejectedValue(new McpInputRequiredError(checkpoint() as never));
    const { continuation } = await suspended(new ToolHost(services(db)));
    const host = new ToolHost(services(db));
    const late = await executeResult(host, await message({ continuation }));
    expect(parse(late.errorJson)).toMatchObject({ code: 'MCP_ELICITATION_TIMEOUT' });
    const wrong = await executeResult(
      new ToolHost(services(db)),
      await message({ answerJson: '{"other":{"action":"accept"}}', continuation }),
    );
    expect(parse(wrong.errorJson)).toMatchObject({ code: 'MCP_ELICITATION_FAILED' });
    const moved = await message({ continuation, dispatchId: 'other-call' });
    expect(await codeOf(host.execute(moved, never))).toBe(Code.InvalidArgument);
    expect(callTool).toHaveBeenCalledTimes(1);
  });

  it('answers a server that keeps its call open, through another replica', async () => {
    const store = memoryStore();
    const callTool = vi.spyOn(mcpService, 'callTool').mockImplementation(async (params: any) => {
      const reply = await params.elicitation.host.request(requests.name, {
        signal: params.elicitation.signal,
      });
      return { content: `got ${reply.content?.name ?? reply.action}`, state: {}, success: true };
    });
    const owner = new ToolHost(services(db, { store }));
    const { continuation, requestJson } = await suspended(owner);
    expect(parse(requestJson).held).toBe(true);
    const reply = await message({
      answerJson: '{"input":{"action":"accept","content":{"name":"Ann"}}}',
      continuation,
    });
    const other = new ToolHost(services(db, { store }));
    const results = await Promise.all([executeResult(other, reply), executeResult(owner, reply)]);
    expect(results.map(({ content }) => content)).toEqual(['got Ann', 'got Ann']);
    expect(callTool).toHaveBeenCalledTimes(1);
  });

  it('gives up an open call whose process is gone', async () => {
    const owner = new ToolHost(services(db));
    vi.spyOn(mcpService, 'callTool').mockImplementation(async (params: any) => {
      await params.elicitation.host.request(requests.name, { signal: params.elicitation.signal });
      return { content: '', state: {}, success: true };
    });
    const { continuation } = await suspended(owner);
    // Another store: the owner never sees the answer.
    const { content, errorJson } = await executeResult(
      new ToolHost(services(db)),
      await message({
        answerJson: '{"input":{"action":"decline"}}',
        continuation,
      }),
    );
    expect(content).toContain('Its outcome is unknown');
    expect(parse(errorJson)).toMatchObject({ code: 'MCP_ELICITATION_FAILED', kind: 'stop' });
    await owner.cancel({ id: ids.turn } as HostOperation, ['dispatch']);
  }, 20_000);
});

describe('calls Go makes for itself', () => {
  const internal = (apiName: string, args: object, enabled: string[] = []) =>
    request(toolRunFacts({ operationToolSet: { enabledToolIds: enabled } as never }), {
      apiName,
      argumentsJson: JSON.stringify(args),
      internal: true,
    });

  it('archives a long device result where the model can read it', async () => {
    const content = 'line\n'.repeat(20_000);
    const args = { apiName: 'runCommand', content, identifier: 'lobe-local-system' };
    const host = new ToolHost(services(db));
    const archived = await executeResult(
      host,
      await internal('archive_tool_result', args, ['lobe-agent-documents']),
    );
    expect(archived.content.length).toBeLessThan(content.length);
    expect(archived.content).toMatch(/Agent Document ID: \S+/);
    const cut = await executeResult(
      new ToolHost(services(db)),
      await internal('archive_tool_result', args),
    );
    expect(cut.content.length).toBeLessThan(content.length);
    expect(cut.content).not.toContain('Agent Document ID');
  });

  it('stores an image once, for the user of the turn', async () => {
    const upload = vi
      .spyOn(ServerBlobStore.prototype, 'persistBase64')
      .mockResolvedValue({ fileId: 'file', url: 'https://files.example/a.png' } as never);
    const host = new ToolHost(services(db));
    const message = await internal('save_generated_image', { data: 'QUJD', mimeType: 'image/png' });
    const [first] = [await executeResult(host, message), await executeResult(host, message)];
    expect(parse(first.stateJson)).toEqual({ fileId: 'file', url: 'https://files.example/a.png' });
    expect(upload).toHaveBeenCalledTimes(1);
    expect(upload.mock.calls[0][0]).toBe('QUJD');
  });

  it('checks the sources of the context again every time', async () => {
    const check = vi.spyOn(replay, 'revokedContextSources');
    check.mockResolvedValueOnce([]).mockResolvedValueOnce(['doc']);
    const shareVisitor = { agentId: ids.agent, shareId: 'share', visitorUserId: 'visitor' };
    const host = new ToolHost(services(db));
    const message = await request(
      toolRunFacts({ principal: { actor: { shareVisitor } } } as never),
      {
        apiName: 'check_context_sources',
        argumentsJson: JSON.stringify({ ids: ['doc', 'file'] }),
        internal: true,
        scope: { ...scope, visitor: { shareId: 'share', userId: 'visitor' } },
      },
    );
    const states = [await executeResult(host, message), await executeResult(host, message)].map(
      ({ stateJson }) => parse(stateJson),
    );
    expect(states).toEqual([{ revoked: [] }, { revoked: ['doc'] }]);
    expect(check).toHaveBeenLastCalledWith(
      expect.objectContaining({
        agentId: ids.agent,
        shareVisitor,
        topicId: ids.topic,
        userId: ids.user,
      }),
      ['doc', 'file'],
    );

    // Without an answer nothing may be sent to a model.
    check.mockRejectedValueOnce(new Error('database'));
    expect(await codeOf(host.execute(message, never))).toBe(Code.Unavailable);
  });

  it('says which documents of the agent a tool named, each time anew', async () => {
    const find = vi.spyOn(replay, 'heldAgentDocuments');
    const held = { docs_plan: ['binding', 'other'] };
    find.mockResolvedValueOnce({}).mockResolvedValueOnce(held);
    const host = new ToolHost(services(db));
    const message = await internal('find_held_documents', { ids: ['docs_plan', 'docs_none'] });
    const states = [await executeResult(host, message), await executeResult(host, message)].map(
      ({ stateJson }) => parse(stateJson),
    );
    expect(states).toEqual([{ held: {} }, { held }]);
    expect(find).toHaveBeenLastCalledWith(
      expect.objectContaining({ agentId: ids.agent, topicId: ids.topic, userId: ids.user }),
      ['docs_plan', 'docs_none'],
    );

    // Without an answer nothing may be sent to a model.
    find.mockRejectedValueOnce(new Error('database'));
    expect(await codeOf(host.execute(message, never))).toBe(Code.Unavailable);
  });

  it('merges the changes of a batch each time, and says when it never can', async () => {
    const mergeMaterials = vi
      .fn<NonNullable<HostServices['mergeMaterials']>>()
      .mockRejectedValueOnce(new Error('database'))
      .mockResolvedValue({ toolRun: 'merged' });
    const host = new ToolHost(services(db, { mergeMaterials }));
    const patches = [{ input: { a: 1 } }, { toolRun: 'b' }];
    const message = await internal('refresh_materials', { patches });
    expect(await codeOf(host.execute(message, never))).toBe(Code.Unavailable);
    const { stateJson, success } = await executeResult(host, message);
    expect({ state: parse(stateJson), success }).toEqual({
      state: { materialsPatch: { toolRun: 'merged' } },
      success: true,
    });
    expect(mergeMaterials).toHaveBeenLastCalledWith(
      expect.objectContaining({ operation: expect.objectContaining({ id: ids.turn }), patches }),
      deployment,
    );

    // Asking again would not help here, so the engine goes on without it.
    mergeMaterials.mockRejectedValueOnce(new SealError('of another turn'));
    expect(await codeOf(host.execute(message, never))).toBe(Code.InvalidArgument);
    const wrong = await internal('refresh_materials', { patches: 'none' });
    expect(await codeOf(host.execute(wrong, never))).toBe(Code.InvalidArgument);
  });

  it('says where the user looks now', async () => {
    const scope = { agentId: ids.agent, topicId: ids.topic, userId: ids.user };
    const row = (id: string, role: string, second: number, more = {}) => ({
      ...scope,
      content: id,
      createdAt: new Date(Date.now() + second * 1000),
      id,
      role,
      ...more,
    });
    await db.insert(messages).values([
      row('question', 'user', 1, {
        metadata: { activeBranchIndex: 0 },
        parentId: ids.assistant,
      }),
      row('shown', 'assistant', 2, { parentId: 'question' }),
      row('hidden', 'assistant', 3, { parentId: 'question' }),
    ]);
    const host = new ToolHost(services(db));
    const ask = await internal('anchor_user_message', {});
    const where = async () => parse((await executeResult(host, ask)).stateJson);
    expect(await where()).toEqual({ parentId: 'shown' });
    // The same call is never answered from before.
    await db
      .update(messages)
      .set({ metadata: { activeBranchIndex: 1 } })
      .where(eq(messages.id, 'question'));
    expect(await where()).toEqual({ parentId: 'hidden' });
  });

  it('looks again each time, and says when it never can', async () => {
    const sandbox = { snapshot: { takenAt: 'now' }, variables: { sandbox_uploaded_files: '' } };
    const lookAgain = vi
      .fn<NonNullable<HostServices['lookAgain']>>()
      .mockRejectedValueOnce(new Error('database'))
      .mockResolvedValueOnce({ sandbox: { variables: {} } })
      .mockResolvedValue(undefined);
    const host = new ToolHost(services(db, { lookAgain }));
    const look = {
      enabledToolIds: ['lobe-cloud-sandbox'],
      messages: [{ createdAt: 1, id: 'question', role: 'user' }],
      sandbox,
      visibleMessageIds: ['question'],
    };
    const message = await internal('look_again', look);
    expect(await codeOf(host.execute(message, never))).toBe(Code.Unavailable);
    const states = [await executeResult(host, message), await executeResult(host, message)].map(
      ({ stateJson }) => parse(stateJson),
    );
    expect(states).toEqual([{ materialsPatch: { sandbox: { variables: {} } } }, {}]);
    expect(lookAgain).toHaveBeenLastCalledWith(
      expect.objectContaining({ look, operation: expect.objectContaining({ id: ids.turn }) }),
      deployment,
    );

    const wrong = await internal('look_again', { ...look, messages: 'none' });
    expect(await codeOf(host.execute(wrong, never))).toBe(Code.InvalidArgument);
    const without = new ToolHost(services(db));
    expect(await codeOf(without.execute(message, never))).toBe(Code.InvalidArgument);
  });

  it('fails an unknown one', async () => {
    const host = new ToolHost(services(db));
    expect(await executeResult(host, await internal('drop_everything', {}))).toMatchObject({
      success: false,
    });
  });

  it('does not give them to the model', async () => {
    const tool = mockTool(() => ok);
    const host = new ToolHost(services(db));
    // A connector may have any name, and tools of any name.
    for (const apiName of ['archive_tool_result', 'sign_device_run'])
      expect(
        await executeResult(
          host,
          await request(undefined, {
            apiName,
            dispatchId: apiName,
            identifier: 'lobehub-internal',
          }),
        ),
      ).toMatchObject({ content: 'done' });
    expect(tool).toHaveBeenCalledTimes(2);
  });
});
