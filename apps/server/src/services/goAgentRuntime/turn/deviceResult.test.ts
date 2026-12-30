// @vitest-environment node
import { ABORTED_TOOL_CONTENT } from '@lobechat/agent-runtime';
import type { ToolResult } from '@lobechat/proto/agent-runtime/signal';
import { SignalStatus } from '@lobechat/proto/agent-runtime/signal';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MessageModel } from '@/database/models/message';
import { agentOperations, agents, messagePlugins, messages } from '@/database/schemas';
import { useGoDeployment } from '@/server/modules/GoAgentRuntime/deployment.testHelper';
import { deviceToolCompletion } from '@/server/router-hono/agent/handlers/deviceToolCompletion';
import { toolResult } from '@/server/router-hono/agent/handlers/toolResult';
import { archiveToolResultIfNeeded } from '@/server/services/toolExecution/archiveToolResult';

import { getTestDB } from '../../../../../../packages/database/src/core/getTestDB';
import {
  completeDeferredShell,
  type DeferredShellResult,
} from '../../agentRuntime/AgentRuntimeService/asyncShellResult';
import { hookDispatcher } from '../../agentRuntime/hooks';
import { clean, ids, seed, storedByGo, toolRow } from '../host/host.testHelper';
import { controlResult } from '../host/resultControl';
import { operationState } from '../host/turnState';
import { findTurn } from './access';
import { completeShell, takeResult } from './deviceResult';
import { answer, fakeTurn, signals, turnId } from './turn.testHelper';

const db = await getTestDB();
const mocks = vi.hoisted(() => ({ services: undefined as any }));
vi.mock('@/database/core/db-adaptor', () => ({ getServerDB: async () => db }));
vi.mock('./services', async (original) => ({
  ...(await original<object>()),
  turnServices: () => mocks.services,
}));
vi.mock('@/server/services/file/impls', () => ({ createFileServiceModule: () => ({}) }));

const shell = {
  apiName: 'runCommand',
  arguments: '{"command":"make"}',
  id: ids.toolCall,
  identifier: 'lobe-local-system',
  type: 'builtin' as const,
};
const parked = (maxLength?: number) => ({
  asyncShell: {
    archive: {
      agentId: ids.agent,
      canReadArchive: false,
      maxLength,
      topicId: ids.topic,
    },
    commandId: 'shell-1',
    operationId: turnId,
    startedAt: '2026-01-01T00:00:00.000Z',
    timeoutMs: 1000,
  },
  backgroundTask: { command: 'make', id: 'shell-1', status: 'running' },
  status: 'pending',
});
const done: DeferredShellResult = {
  content: 'built',
  executionTimeMs: 5,
  state: { exitCode: 0, stdout: 'built' },
  success: true,
  toolCallId: ids.toolCall,
};
const atOnce = { attempts: 0, intervalMs: 0 };

/** A command the turn waits for, as Go stores it. */
async function park({
  card = true,
  maxLength,
  status = 'waiting_for_async_tool' as const,
}: {
  card?: boolean;
  maxLength?: number;
  status?: 'interrupted' | 'running' | 'waiting_for_async_tool';
} = {}) {
  await seed(db, { operation: { id: turnId, status }, tool: shell });
  await db
    .update(messages)
    .set({ metadata: { turnAction: { dispatchId: 'answer/0' }, operationId: turnId } as never })
    .where(eq(messages.id, ids.tool));
  if (card)
    await db
      .update(messagePlugins)
      .set({ state: parked(maxLength) })
      .where(eq(messagePlugins.id, ids.tool));
}

/** What the previous engine leaves on the row. */
async function previously(result: DeferredShellResult) {
  const model = new MessageModel(db, ids.user);
  const operation = await findTurn(db, turnId);
  await completeDeferredShell(
    {
      archiveResult: async ({ maxLength, ...input }) =>
        (
          await archiveToolResultIfNeeded({
            ...input,
            limit: maxLength,
            serverDB: db,
            userId: ids.user,
          })
        ).content,
      controlCompletedToolResult: (input) => controlResult(model, operation, input),
      findParkedToolMessageId: async () => ids.tool,
      messageModel: model,
      tryResumeParentFromAsyncTool: async () => true,
    },
    { operationId: turnId, result },
  );
  const { content, error, state } = await toolRow(db);
  const [{ metadata }] = await db
    .select({ metadata: messages.metadata })
    .from(messages)
    .where(eq(messages.id, ids.tool));
  return {
    row: { content, error, state: { ...(state as object), finishedAt: expect.any(String) } },
    took: (metadata as { toolExecutionTimeMs?: number }).toolExecutionTimeMs,
  };
}

const sent = (fake: ReturnType<typeof fakeTurn>) =>
  signals(fake)
    .filter((signal) => signal.case === 'toolResult')
    .map((signal) => signal as unknown as ToolResult & { signalId: string });
const setContent = (content: string) =>
  db.update(messages).set({ content }).where(eq(messages.id, ids.tool));

useGoDeployment();
beforeEach(() => park());
afterEach(() => {
  hookDispatcher.unregister(turnId);
  vi.restoreAllMocks();
  vi.useRealTimers();
});
afterAll(() => clean(db));

describe('a command a device kept running', () => {
  it.each<[string, DeferredShellResult, number?]>([
    ['success', done],
    ['a failure', { ...done, content: '', state: { exitCode: 2 } }],
    [
      'an error of the device',
      { ...done, content: null, error: { message: 'gone', type: 'device_error' }, success: false },
    ],
    ['a long output', { ...done, content: 'line\n'.repeat(100) }, 50],
  ])('ends with the result of the previous engine: %s', async (_name, result, maxLength) => {
    vi.useFakeTimers({ now: Date.now(), toFake: ['Date'] });
    await park({ maxLength });
    const { row: expected, took } = await previously(result);
    await park({ maxLength });
    const fake = fakeTurn(db);
    expect(await completeShell(fake, turnId, result)).toEqual({ handled: true, resumed: true });
    const [signal] = sent(fake);
    expect(signal).toMatchObject({
      dispatchId: 'answer/0',
      signalId: 'device_result:answer/0',
      success: (expected.state as any).status === 'completed',
    });
    expect(storedByGo(signal)).toMatchObject(expected);
    // The whole wait of the run, which the device knows only a part of.
    expect(took).toBeGreaterThan(1000);
    expect(JSON.parse(signal.metadataJson)).toEqual({
      deviceExecutionTime: result.executionTimeMs,
      executionTime: took,
    });
    // Go writes the row.
    expect((await toolRow(db)).content).toBe('');
  });

  it('withholds a result its hook blocks', async () => {
    hookDispatcher.register(turnId, [
      {
        control: async () => ({ reason: 'secret', status: 'blocked' }),
        handler: async () => {},
        id: 'guard',
        type: 'afterToolCall',
      } as never,
    ]);
    vi.spyOn(hookDispatcher, 'hasAfterToolCallControl').mockReturnValue(true);
    vi.spyOn(hookDispatcher, 'evaluateAfterToolCall').mockResolvedValue({
      reason: 'secret',
      status: 'blocked',
    } as never);
    const { row: expected } = await previously(done);
    await park();
    const fake = fakeTurn(db);
    await completeShell(fake, turnId, done);
    const stored = storedByGo(sent(fake)[0]);
    expect(stored).toMatchObject({ content: expected.content, state: { type: 'blocked' } });
    expect(sent(fake)[0].success).toBe(false);
  });

  it('may report before its card is stored', async () => {
    await park({ card: false, status: 'running' });
    const fake = fakeTurn(db);
    const report = () => completeShell(fake, turnId, done, atOnce);
    expect(await report()).toEqual({ handled: false, reason: 'placeholder_missing' });
    await db.update(messagePlugins).set({ state: parked() }).where(eq(messagePlugins.id, ids.tool));
    expect(await report()).toMatchObject({ handled: true });

    // After a while it belongs to something else.
    await park({ card: false, status: 'running' });
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 3 * 60_000);
    expect(await report()).toMatchObject({ reason: 'not_awaiting', wait: 'wait_expired' });
    await park({ card: false });
    expect(await report()).toMatchObject({ wait: 'no_step_in_flight' });
    await park({ card: false, status: 'interrupted' });
    expect(await report()).toMatchObject({ wait: 'operation_ended' });
    expect(fake.signal).toHaveBeenCalledTimes(1);
  });

  it('counts once, however often the device reports', async () => {
    const fake = fakeTurn(db);
    fake.signal
      .mockResolvedValueOnce(answer())
      .mockResolvedValueOnce(answer(SignalStatus.DUPLICATE))
      .mockResolvedValueOnce(answer(SignalStatus.CONFLICT));
    for (let time = 0; time < 3; time++)
      expect(await completeShell(fake, turnId, done)).toMatchObject({ handled: true });
    expect(new Set(sent(fake).map(({ signalId }) => signalId)).size).toBe(1);
  });

  it.each([
    ['the turn left nothing', '', undefined],
    ['the user stopped it', ABORTED_TOOL_CONTENT, undefined],
    ['the engine left a note', 'unknown outcome', 'unknown outcome'],
  ])('is shown after the turn has ended, when %s', async (_name, content, left) => {
    await park({ status: 'interrupted' });
    await setContent(content);
    const fake = fakeTurn(db);
    fake.signal.mockResolvedValue(
      answer(SignalStatus.TURN_ENDED, {
        currentJson: left ? JSON.stringify({ content: left }) : '',
      }),
    );
    expect(await completeShell(fake, turnId, done)).toMatchObject({ handled: true });
    expect(await toolRow(db)).toMatchObject({ content: 'built', state: { status: 'completed' } });
  });

  it('is the only result that is shown after a stop', async () => {
    await park({ card: false, status: 'interrupted' });
    await setContent(ABORTED_TOOL_CONTENT);
    const before = await toolRow(db);
    const fake = fakeTurn(db);
    fake.signal.mockResolvedValue(answer(SignalStatus.TURN_ENDED));
    expect(await takeResult(fake, turnId, done)).toBe(true);
    expect(await toolRow(db)).toEqual(before);
  });

  it('changes no card that has its result', async () => {
    await park({ status: 'interrupted' });
    await setContent('timed out');
    const before = await toolRow(db);
    const fake = fakeTurn(db);
    // Its record is gone as well.
    fake.signal.mockResolvedValue(undefined);
    expect(await completeShell(fake, turnId, done)).toMatchObject({ handled: true });
    expect(await toolRow(db)).toEqual(before);
  });

  it('is sent again when the engine cannot take it', async () => {
    const fake = fakeTurn(db);
    fake.signal.mockRejectedValueOnce(new Error('unavailable'));
    await expect(completeShell(fake, turnId, done)).rejects.toThrow('unavailable');
    fake.signal.mockResolvedValueOnce(undefined);
    await expect(completeShell(fake, turnId, done)).rejects.toThrow('cannot take');
  });
});

describe('the entry points of the previous gateways', () => {
  const post = (handler: (c: any) => Promise<Response>, body: object) =>
    handler({
      body: (_: null, status: number) => new Response(null, { status }),
      json: (value: unknown, status = 200) => Response.json(value, { status }),
      req: { json: async () => body },
    });
  const { toolCallId, ...result } = done;
  const completion = {
    deviceId: 'laptop',
    // Gateways name the engine now.
    engine: 'go-v1',
    operationId: turnId,
    result,
    toolCallId,
    userId: ids.user,
  };

  it('pass the end of a command to the engine', async () => {
    mocks.services = fakeTurn(db);
    expect((await post(deviceToolCompletion, completion)).status).toBe(200);
    expect(sent(mocks.services)).toMatchObject([{ content: 'built', dispatchId: 'answer/0' }]);
  });

  it('ask for a command again that ended before its card was stored', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await park({ card: false, status: 'running' });
    mocks.services = fakeTurn(db);
    const early = post(deviceToolCompletion, completion);
    expect((await early).status).toBe(503);
    expect(mocks.services.signal).not.toHaveBeenCalled();

    await db.update(messagePlugins).set({ state: parked() }).where(eq(messagePlugins.id, ids.tool));
    for (const status of [SignalStatus.ACCEPTED, SignalStatus.DUPLICATE]) {
      mocks.services.signal.mockResolvedValue(answer(status));
      expect((await post(deviceToolCompletion, completion)).status).toBe(200);
    }
    const signalIds = sent(mocks.services).map(({ signalId }) => signalId);
    expect(signalIds).toEqual(['device_result:answer/0', 'device_result:answer/0']);
  });

  it('refuse the device of somebody else', async () => {
    mocks.services = fakeTurn(db);
    const { status } = await post(deviceToolCompletion, { ...completion, userId: 'someone' });
    expect(status).toBe(403);
    expect(mocks.services.signal).not.toHaveBeenCalled();
  });

  it('ask the device to send it again while the engine is away', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.services = fakeTurn(db);
    mocks.services.signal.mockRejectedValue(new Error('unavailable'));
    expect((await post(deviceToolCompletion, completion)).status).toBe(500);
    const { status } = await post(toolResult, { ...done, operationId: turnId });
    expect(status).toBe(503);
  });

  it('pass the result of any other call, within the limit of the agent', async () => {
    await db
      .update(agents)
      .set({ chatConfig: { toolResultMaxLength: 50 } as never })
      .where(eq(agents.id, ids.agent));
    mocks.services = fakeTurn(db);
    const body = { ...done, content: 'line\n'.repeat(1000), operationId: turnId };
    expect((await post(toolResult, body)).status).toBe(204);
    const [signal] = sent(mocks.services);
    expect(signal).toMatchObject({ dispatchId: 'answer/0', success: true });
    expect(signal.content.length).toBeLessThan(1000);
    expect(JSON.parse(signal.stateJson)).toEqual(done.state);

    expect((await post(toolResult, { ...body, toolCallId: 'other' })).status).toBe(404);
    expect(
      (
        await post(toolResult, {
          ...body,
          operationId: 'op_1798459200000_agt_a_tpc_none_go_0123456789abcdef',
        })
      ).status,
    ).toBe(404);
  });
});

/** The gateway names a call that the engine sent to the device by its dispatch alone. */
describe('a command the engine itself sent to the device', () => {
  const dispatchId = 'answer/0';
  const report = async (values: object = {}) => {
    const { toolCallId: _, ...result } = done;
    const response = await deviceToolCompletion({
      json: (value: unknown, status = 200) => Response.json(value, { status }),
      req: {
        json: async () => ({
          actionId: dispatchId,
          deviceId: 'laptop',
          dispatchId,
          engine: 'go-v1',
          operationId: turnId,
          result,
          toolCallId: dispatchId,
          userId: ids.user,
          ...values,
        }),
      },
    } as never);
    return response.status;
  };
  /** What Go writes once a call has its result. */
  const settle = async (content: string, state: object) => {
    await setContent(content);
    await db.update(messagePlugins).set({ state }).where(eq(messagePlugins.id, ids.tool));
  };

  beforeEach(() => {
    mocks.services = fakeTurn(db);
    vi.spyOn(console, 'info').mockImplementation(() => {});
  });

  it('wakes the turn that waits for it with the result', async () => {
    expect(await report()).toBe(200);
    expect(sent(mocks.services)).toMatchObject([
      { content: 'built', dispatchId, signalId: 'device_result:answer/0', success: true },
    ]);
  });

  it('is not taken for another call to which the model gave the same ID', async () => {
    const other = `${ids.tool}_other`;
    await new MessageModel(db, ids.user).create(
      {
        agentId: ids.agent,
        content: '',
        parentId: ids.assistant,
        plugin: shell as never,
        pluginState: { ...parked(), asyncShell: { ...parked().asyncShell, commandId: 'shell-2' } },
        role: 'tool',
        tool_call_id: ids.toolCall,
        topicId: ids.topic,
      },
      other,
    );
    await db
      .update(messages)
      .set({ metadata: { operationId: turnId, turnAction: { dispatchId: 'answer/1' } } as never })
      .where(eq(messages.id, other));
    expect(await report({ dispatchId: 'answer/1', toolCallId: 'answer/1' })).toBe(200);
    expect(await report()).toBe(200);
    expect(
      sent(mocks.services).map(({ dispatchId, stateJson }) => [
        dispatchId,
        JSON.parse(stateJson).commandId,
      ]),
    ).toEqual([
      ['answer/1', 'shell-2'],
      ['answer/0', 'shell-1'],
    ]);
  });

  it.each([
    ['ended before the engine looked', 'built', { exitCode: 0, stdout: 'built' }],
    ['was reported already', 'built', { ...parked(), exitCode: 0, status: 'completed' }],
    ['took longer than the turn waits', 'Command did not finish', { ...parked(), status: 'error' }],
  ])('is acknowledged without a word to the turn when it %s', async (_name, content, state) => {
    for (const status of ['running', 'waiting_for_async_tool', 'interrupted'] as const) {
      await park({ status: status as 'running' });
      await settle(content, state);
      const before = await toolRow(db);
      expect(await report()).toBe(200);
      expect(await toolRow(db)).toEqual(before);
    }
    expect(mocks.services.signal).not.toHaveBeenCalled();
  });

  // The gateway keeps the result, and the engine asks for it right after it parked.
  it('is left to the engine while its call is still on the way', async () => {
    await park({ card: false, status: 'running' });
    expect(await report()).toBe(200);
    expect(mocks.services.signal).not.toHaveBeenCalled();
  });

  it('is shown on the card of a turn that was stopped', async () => {
    await park({ status: 'interrupted' });
    await setContent(ABORTED_TOOL_CONTENT);
    mocks.services.signal.mockResolvedValue(answer(SignalStatus.TURN_ENDED));
    for (let time = 0; time < 2; time++) expect(await report()).toBe(200);
    expect(await toolRow(db)).toMatchObject({ content: 'built', state: { status: 'completed' } });
    expect(mocks.services.signal).toHaveBeenCalledTimes(1);
  });

  it('is refused for good once its card is deleted', async () => {
    await db.delete(messages).where(eq(messages.id, ids.tool));
    expect(await report()).toBe(404);
  });

  it('is sent again while the engine is away', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.services.signal.mockRejectedValueOnce(new Error('unavailable'));
    expect(await report()).toBe(500);
    expect(await report()).toBe(200);
  });
});

it('asks the hook before any other result is handed over', async () => {
  vi.spyOn(hookDispatcher, 'hasAfterToolCallControl').mockReturnValue(true);
  const evaluate = vi
    .spyOn(hookDispatcher, 'evaluateAfterToolCall')
    .mockResolvedValue({ reason: 'secret', status: 'blocked' } as never);
  const fake = fakeTurn(db);
  expect(await takeResult(fake, turnId, done, { dispatchId: 'answer/0', grant: 'grant' })).toBe(
    true,
  );
  expect(evaluate).toHaveBeenCalledTimes(1);
  expect(sent(fake)[0]).toMatchObject({ grant: 'grant', success: false });
  expect(sent(fake)[0].content).not.toContain('built');
});

it('leaves the state of the operation to the engine', async () => {
  await completeShell(fakeTurn(db), turnId, done);
  const [row] = await db.select().from(agentOperations).where(eq(agentOperations.id, turnId));
  expect(row.status).toBe('waiting_for_async_tool');
  expect(operationState(row)).toBeDefined();
});
