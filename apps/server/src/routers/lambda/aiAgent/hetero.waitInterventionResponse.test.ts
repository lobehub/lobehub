// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { heteroRouter } from './hetero';

type Entry = { data: unknown; id: string; type: string };

const mocks = vi.hoisted(() => ({
  /** Scripted `readEventsOnce` results; each read shifts one, an exhausted script times out. */
  reads: [] as Array<{ events: Entry[]; lastEventId: string }>,
  readEventsOnce: vi.fn(),
}));

vi.mock('@/server/modules/AgentRuntime/factory', () => ({
  createStreamEventManager: () => ({ readEventsOnce: mocks.readEventsOnce }),
}));
vi.mock('./procedures', async () => {
  const { trpc } = await import('@/libs/trpc/lambda/init');
  const serverDB = {
    select: () => ({
      from: () => ({ where: () => ({ limit: async () => [{ userId: 'user-1' }] }) }),
    }),
  };
  const procedure = trpc.procedure.use((opts) =>
    opts.next({ ctx: { ...opts.ctx, serverDB: serverDB as never } }),
  );
  return {
    aiAgentBaseProcedure: procedure,
    aiAgentWriteProcedure: procedure,
    heteroAgentProcedure: procedure,
  };
});

const caller = heteroRouter.createCaller({ userId: 'user-1' } as never);

const noise = (id: string): Entry => ({ data: {}, id, type: 'stream_chunk' });
const response = (id: string): Entry => ({
  data: { result: { approved: false }, toolCallId: 't1' },
  id,
  type: 'agent_intervention_response',
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.reads = [];
  // Like `XREAD BLOCK`: an empty script waits out the timeout and reads nothing.
  mocks.readEventsOnce.mockImplementation(async (_op: string, from: string, blockMs: number) => {
    const next = mocks.reads.shift();
    if (next) return next;
    await new Promise((resolve) => setTimeout(resolve, blockMs));
    return { events: [], lastEventId: from };
  });
});

describe('aiAgent.waitInterventionResponse', () => {
  // Regression: a stream event that is not an answer (CC output, step events)
  // used to end the long poll with an empty result. The producer then paid a
  // full client round trip to re-block, and a response published inside that gap
  // reached Claude Code 0.3-0.6 s late.
  it('keeps waiting past non-response events and returns the response in one request', async () => {
    mocks.reads = [
      { events: [noise('1-0'), noise('2-0')], lastEventId: '2-0' },
      { events: [noise('3-0')], lastEventId: '3-0' },
      { events: [response('4-0')], lastEventId: '4-0' },
    ];

    const res = await caller.waitInterventionResponse({
      blockMs: 5000,
      lastEventId: '0-0',
      operationId: 'op-1',
    });

    expect(res.events.map((e) => e.id)).toEqual(['4-0']);
    expect(res.lastEventId).toBe('4-0');
    // Each re-read continues from the previous cursor, so nothing is skipped or replayed.
    expect(mocks.readEventsOnce.mock.calls.map((call) => call[1])).toEqual(['0-0', '2-0', '3-0']);
  });

  it('returns an already-published response from the first read without waiting', async () => {
    mocks.reads = [{ events: [noise('1-0'), response('2-0')], lastEventId: '2-0' }];

    const res = await caller.waitInterventionResponse({ lastEventId: '0-0', operationId: 'op-1' });

    expect(res.events.map((e) => e.id)).toEqual(['2-0']);
    expect(mocks.readEventsOnce).toHaveBeenCalledTimes(1);
  });

  it('also wakes on caller tool results when the producer asks for them', async () => {
    const callerResult: Entry = {
      data: { output: 'ok', toolCallId: 'call-1' },
      id: '2-0',
      type: 'caller_tool_response',
    };
    mocks.reads = [{ events: [noise('1-0'), callerResult, response('3-0')], lastEventId: '3-0' }];

    const res = await caller.waitInterventionResponse({
      lastEventId: '0-0',
      operationId: 'op-1',
      types: ['agent_intervention_response', 'caller_tool_response'],
    });

    expect(res.events.map((e) => e.id)).toEqual(['2-0', '3-0']);
  });

  it('leaves caller tool results out unless asked, as older producers expect', async () => {
    mocks.reads = [
      {
        events: [{ data: {}, id: '1-0', type: 'caller_tool_response' }, response('2-0')],
        lastEventId: '2-0',
      },
    ];

    const res = await caller.waitInterventionResponse({ lastEventId: '0-0', operationId: 'op-1' });

    expect(res.events.map((e) => e.id)).toEqual(['2-0']);
  });

  it('returns an empty result with the advanced cursor once blockMs is spent', async () => {
    mocks.reads = [{ events: [noise('1-0')], lastEventId: '1-0' }];

    const res = await caller.waitInterventionResponse({
      blockMs: 150,
      lastEventId: '0-0',
      operationId: 'op-1',
    });

    expect(res).toEqual({ events: [], lastEventId: '1-0' });
    // Every read gets only the time that is left, and never 0 (which Redis reads as "forever").
    const budgets = mocks.readEventsOnce.mock.calls.map((call) => call[2] as number);
    expect(budgets[0]).toBeLessThanOrEqual(150);
    expect(budgets.every((ms) => ms >= 1)).toBe(true);
    expect(budgets.at(-1)).toBeLessThanOrEqual(budgets[0]);
  });
});
