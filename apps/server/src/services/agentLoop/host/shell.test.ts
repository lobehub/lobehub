// @vitest-environment node
import { create } from '@bufbuild/protobuf';
import { ABORTED_TOOL_CONTENT } from '@lobechat/agent-runtime';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MessageModel } from '@/database/models/message';
import { agentOperations, messagePlugins, messages } from '@/database/schemas';
import {
  type SignalResponse,
  SignalResponseSchema,
  SignalStatus,
} from '@/server/modules/AgentLoop/proto/signal_pb';
import { completeDeferredShell } from '@/server/services/agentRuntime/AgentRuntimeService/asyncShellResult';
import { hookDispatcher } from '@/server/services/agentRuntime/hooks';
import { memoryStore } from '@/server/services/redis/loopHost';

import { getTestDB } from '../../../../../../packages/database/src/core/getTestDB';
import type { SignalInit } from '../turn/services';
import { clean, ids, parse, seed, storedByGo, toolRow } from './host.testHelper';
import { reportShell } from './shell';

vi.mock('@/server/services/file/impls', () => ({ createFileServiceModule: () => ({}) }));

const db = await getTestDB();

const card = {
  asyncShell: {
    archive: { agentId: ids.agent, canReadArchive: false, topicId: ids.topic },
    commandId: 'shell-1',
    operationId: ids.turn,
    startedAt: '2026-01-01T00:00:00.000Z',
    timeoutMs: 1_800_000,
  },
  status: 'pending',
};
const result = {
  content: 'built',
  executionTimeMs: 65_000,
  state: { exitCode: 0, stdout: 'built' },
  success: true,
  toolCallId: ids.toolCall,
};

const park = (state: object = card) =>
  db.update(messagePlugins).set({ state }).where(eq(messagePlugins.id, ids.tool));
const end = () =>
  db.update(agentOperations).set({ status: 'interrupted' }).where(eq(agentOperations.id, ids.turn));

function engine(status = SignalStatus.ACCEPTED, currentJson = '') {
  const signal = vi.fn(async (_init: SignalInit): Promise<SignalResponse | undefined> =>
    create(SignalResponseSchema, { currentJson, status }),
  );
  const services = { db, signal, store: memoryStore() };
  const sent = () => {
    const { kind, ...rest } = signal.mock.calls.at(-1)![0];
    return { ...rest, result: kind!.value as any };
  };
  return { report: (value = result) => reportShell(services, ids.turn, value), sent, signal };
}

beforeEach(async () => {
  await seed(db);
  await park();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});
afterAll(() => clean(db));

describe('a command that reports after its call', () => {
  it.each([
    ['success', result],
    ['a failure', { ...result, content: '', state: { exitCode: 2 } }],
    [
      'an error',
      { ...result, content: null, error: { message: 'lost', type: 'gone' }, success: false },
    ],
  ])('gives the turn the answer of the previous engine for %s', async (_name, value) => {
    const { report, sent } = engine();
    expect(await report(value as typeof result)).toEqual({ handled: true, resumed: true });
    expect(sent()).toMatchObject({
      result: { dispatchId: 'dispatch' },
      signalId: 'tool_result:shell:dispatch',
      turnId: ids.turn,
    });
    const stored = storedByGo(sent().result);
    // Only Go writes the row while the turn runs.
    expect(await toolRow(db)).toMatchObject({ content: '', state: card });

    await completeDeferredShell(
      {
        controlCompletedToolResult: async (input) => ({
          blocked: false,
          cancelled: false,
          result: input.result,
        }),
        findParkedToolMessageId: async () => ids.tool,
        messageModel: new MessageModel(db, ids.user),
        tryResumeParentFromAsyncTool: async () => true,
      },
      { operationId: ids.turn, result: value },
    );
    const legacy = await toolRow(db);
    expect(stored).toMatchObject({
      content: legacy.content,
      error: legacy.error,
      state: { ...(legacy.state as object), finishedAt: expect.any(String) },
    });
    expect(stored.metadata.toolExecutionTimeMs).toBe(65_000);
  });

  it('passes the hook that may withhold a result', async () => {
    vi.spyOn(hookDispatcher, 'hasAfterToolCallControl').mockReturnValue(true);
    vi.spyOn(hookDispatcher, 'evaluateAfterToolCall').mockResolvedValue({
      reason: 'not for the model',
      status: 'blocked',
    } as never);
    const { report, sent } = engine();
    await report();
    expect(sent().result.content).not.toContain('built');
    expect(parse(sent().result.stateJson)).toMatchObject({ type: 'blocked' });
  });

  it.each([SignalStatus.CONFLICT, SignalStatus.DUPLICATE])(
    'takes no for an answer when Go was first (%s)',
    async (status) => {
      expect(await engine(status).report()).toMatchObject({ handled: true });
      expect(await toolRow(db)).toMatchObject({ content: '', state: card });
    },
  );

  it('asks for the report again while Go cannot be reached', async () => {
    const { report, signal } = engine();
    signal.mockRejectedValueOnce(new Error('unreachable'));
    await expect(report()).rejects.toThrow('unreachable');
    expect(await report()).toMatchObject({ handled: true });
  });

  it('changes nothing once the row has its result', async () => {
    await park({ ...card, status: 'completed' });
    const { report, signal } = engine();
    expect(await report()).toEqual({ handled: true, resumed: false });
    expect(signal).not.toHaveBeenCalled();
  });

  it.each([
    ['the turn ended', SignalStatus.TURN_ENDED],
    ['Go forgot the turn', undefined],
  ])('shows the result on the card when %s', async (_name, status) => {
    await end();
    await db
      .update(messages)
      .set({ content: ABORTED_TOOL_CONTENT })
      .where(eq(messages.id, ids.tool));
    const { report, signal } = engine(status);
    if (status === undefined) signal.mockResolvedValue(undefined);
    await report();
    expect(await toolRow(db)).toMatchObject({
      content: 'built',
      metadata: { toolResultSuccess: true },
      state: { exitCode: 0, status: 'completed' },
    });
  });
});

describe('a report nothing waits for yet', () => {
  it('is sent again for a while, in case it was faster than the row', async () => {
    await park({});
    vi.useFakeTimers({ toFake: ['Date'] });
    const { report } = engine();
    expect(await report()).toEqual({ handled: false, reason: 'placeholder_missing' });
    vi.setSystemTime(Date.now() + 3 * 60_000);
    expect(await report()).toMatchObject({ reason: 'not_awaiting', wait: 'wait_expired' });
  });

  it('is refused when the turn is over or unknown', async () => {
    await park({});
    await end();
    expect(await engine().report()).toMatchObject({ wait: 'operation_ended' });
    await clean(db);
    expect(await engine().report()).toMatchObject({ wait: 'operation_gone' });
  });

  it('never takes the row of another turn with the same call ID', async () => {
    await park({ ...card, asyncShell: { ...card.asyncShell, operationId: 'op_go_other' } });
    await end();
    expect(await engine().report()).toMatchObject({ reason: 'not_awaiting' });
  });
});
