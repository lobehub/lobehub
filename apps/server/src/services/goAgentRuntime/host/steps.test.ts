// @vitest-environment node
import { create } from '@bufbuild/protobuf';
import type { AgentState } from '@lobechat/agent-runtime';
import { TurnEventSchema } from '@lobechat/proto/agent-runtime/host';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { agentOperations } from '@/database/schemas';
import { sanitizeGatewayEventData } from '@/server/modules/AgentRuntime/gatewayVisitorRedaction';
import {
  dispatchAfterStepHooks,
  persistStepTracking,
} from '@/server/services/agentRuntime/AgentRuntimeService/executeStep/hooks';
import { publishSubAgentProgress } from '@/server/services/agentRuntime/AgentRuntimeService/subAgentBridge';
import { type AgentHookEvent, hookDispatcher } from '@/server/services/agentRuntime/hooks';
import * as serverHooks from '@/server/services/agentRuntime/hooks/serverHooks';
import { buildStepPresentation } from '@/server/services/agentRuntime/stepPresentation';
import { hostStores, memoryStore } from '@/server/services/redis/agentRuntimeHost';

import { getTestDB } from '../../../../../../packages/database/src/core/getTestDB';
import { clean, deployment, fullState, ids, scope, seed } from './host.testHelper';
import { wantsStepEvents } from './steps';
import { TurnEvents } from './turnEvents';

const { delivered, published } = vi.hoisted(() => ({ delivered: vi.fn(), published: vi.fn() }));
vi.mock('@/server/services/agentRuntime/hooks/httpWebhook', async (original) => ({
  ...(await original<object>()),
  deliverWebhook: delivered,
}));
vi.mock('@/server/modules/AgentRuntime/factory', () => ({
  createStreamEventManager: () => ({ publishStreamEvent: published }),
}));
vi.mock('@/server/services/agentSignal', () => ({ emitAgentSignalSourceEvent: vi.fn() }));
vi.mock('@/server/services/file/impls', () => ({ createFileServiceModule: () => ({}) }));

const db = await getTestDB();
const now = new Date('2026-01-01T00:00:10Z');
const started = new Date('2026-01-01T00:00:00Z');
const webhook = { body: { platform: 'chat' }, url: 'https://hooks.example.com/step' };
const durable = [{ id: 'progress', type: 'afterStep', webhook }];

/** What the runtime of the previous engine returned for a model step and a tool step. */
const steps = [
  {
    events: [{ result: { content: 'Looking', reasoning: 'Why' }, type: 'llm_result' }],
    nextContext: {
      payload: {
        toolsCalling: [
          { apiName: 'search', arguments: '{"q":1}', id: 'call_1', identifier: 'web', type: 'x' },
        ],
      },
      phase: 'llm_result',
      stepUsage: { cost: 0.25, totalInputTokens: 3, totalOutputTokens: 4, totalTokens: 7 },
    },
    status: 'running',
  },
  {
    events: [],
    nextContext: {
      payload: {
        data: { content: 'found', success: true },
        executionTime: 12,
        isSuccess: true,
        toolCall: { apiName: 'search', identifier: 'web' },
      },
      phase: 'tool_result',
    },
    status: 'running',
  },
  { events: [{ reason: 'completed', type: 'done' }], nextContext: undefined, status: 'done' },
] as const;

const stateOf = (status: string) =>
  fullState({
    createdAt: started.toISOString(),
    host: { hooks: durable },
    llmCalls: 1,
    metadata: {},
    status,
    usage: {
      llm: { apiCalls: 1, tokens: { input: 3, output: 4, total: 7 } },
      tools: { byTool: [], totalCalls: 1 },
    },
  }) as AgentState;

/** Runs the hooks of the previous engine, and writes down what Go reports about the same steps. */
async function previous() {
  const reports: object[] = [];
  let tracking: Record<string, any> = {};
  for (const [stepIndex, step] of steps.entries()) {
    const stepResult = {
      ...step,
      newState: { ...stateOf(step.status), metadata: { _stepTracking: tracking } },
    } as never as Parameters<typeof dispatchAfterStepHooks>[1]['stepResult'];
    const { presentation } = buildStepPresentation(stepResult, 5);
    const { content, toolsCalling } = presentation;
    const shouldContinue = !!step.nextContext;
    const params = {
      content,
      operationId: ids.turn,
      shouldContinue,
      stepIndex,
      stepPresentationData: presentation,
      stepResult,
      toolsCalling,
    };
    const deps = { coordinator: { saveAgentState: vi.fn() }, serverDB: db, userId: ids.user };
    await dispatchAfterStepHooks(deps as never, params);
    reports.push({
      presentationJson: JSON.stringify({
        ...presentation,
        elapsedMs: 10_000,
        lastLLMContent: tracking.lastLLMContent,
        lastToolsCalling: tracking.lastToolsCalling,
        model: 'model',
        toolCalls: 1,
        totalToolCalls: (tracking.totalToolCalls ?? 0) + (toolsCalling?.length ?? 0),
      }),
      shouldContinue,
      status: step.status,
      stepIndex,
    });
    await persistStepTracking(deps as never, params);
    tracking = stepResult.newState.metadata!._stepTracking;
  }
  return reports;
}

const event = (kind: object, eventId: string, visitor?: object) =>
  create(TurnEventSchema, {
    epoch: 1n,
    eventId,
    kind,
    scope: { ...scope, visitor },
    turnId: ids.turn,
  } as never);
const host = () =>
  new TurnEvents({
    attachTrace: vi.fn(),
    cancelTools: vi.fn(),
    db,
    deployment,
    followUps: { deliverBackgroundResults: vi.fn(), startNext: vi.fn() },
    signal: vi.fn(),
    stores: hostStores(memoryStore()),
  });

beforeEach(async () => {
  vi.useFakeTimers({ now, toFake: ['Date'] });
  delivered.mockReset();
  published.mockReset();
  await seed(db, {
    operation: { metadata: { _hooks: durable }, model: 'model', provider: 'p', startedAt: started },
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  hookDispatcher.unregister(ids.turn);
});
afterAll(() => clean(db));

describe('steps, compared with the previous engine', () => {
  it('tell a handler of this process the same', async () => {
    const events: AgentHookEvent[] = [];
    hookDispatcher.register(ids.turn, [
      {
        handler: async (value) => void events.push(value as AgentHookEvent),
        id: 'h',
        type: 'afterStep',
      },
    ]);
    const reports = await previous();
    const expected = events.splice(0);
    const events_ = host();
    for (const [i, value] of reports.entries())
      await events_.handle(event({ case: 'stepCompleted', value }, `step-${i}`));

    const shown = ({ finalState: _state, ...rest }: AgentHookEvent) => rest;
    expect(events.map(shown)).toEqual(expected.map(shown));
    expect(expected).toHaveLength(3);
    // The sub-agent thread is updated from these.
    const read = ({ finalState }: AgentHookEvent) => [
      finalState.llmCalls,
      finalState.usage.llm.tokens.total,
      finalState.usage.tools.totalCalls,
      finalState.status,
    ];
    expect(events.map(read)).toEqual(expected.map(read));
    expect(events[0].finalState.messages).toHaveLength(2);
  });

  it('call the stored webhook with the same payload', async () => {
    const reports = await previous();
    const expected = delivered.mock.calls.splice(0);
    const events = host();
    for (const [i, value] of reports.entries())
      await events.handle(event({ case: 'stepCompleted', value }, `step-${i}`));
    expect(expected).toHaveLength(3);
    expect(delivered.mock.calls).toEqual(expected);
  });
});

describe('progress of a sub-agent', () => {
  const progressAnchor = {
    parentOperationId: 'op_1798459200000_agt_a_tpc_parent_go_0123456789abcdef',
    toolMessageId: 'card',
  };
  const visitor = { shareId: 'share', userId: 'visitor' };

  it('goes to the parent as before', async () => {
    const [, value] = await previous();
    const state = { ...stateOf('running'), modelRuntimeConfig: { model: 'model' } } as AgentState;
    state.origin = { ...state.origin, lineage: { progressAnchor } };
    state.cost!.total = 0.5;
    await publishSubAgentProgress(
      { streamManager: { publishStreamEvent: published } } as never,
      state,
      1,
    );
    const [expected] = published.mock.calls.splice(0);
    await db
      .update(agentOperations)
      .set({ metadata: { lineage: { progressAnchor } } })
      .where(eq(agentOperations.id, ids.turn));

    const events = host();
    await events.handle(event({ case: 'stepCompleted', value }, 'step'));
    expect(published.mock.calls).toEqual([expected]);
    expect(expected[1].data).toMatchObject({ phase: 'subagent_progress', totalTokens: 7 });

    published.mockClear();
    await events.handle(event({ case: 'stepCompleted', value }, 'shared', visitor));
    // Rows of a creator say nothing about the model or its price to a visitor.
    expect(published.mock.calls[0][1].data).toEqual(
      sanitizeGatewayEventData(expected[1].data, true, 'step_complete'),
    );
    expect(published.mock.calls[0][1].data).not.toHaveProperty('totalCost');
  });

  it('is asked for by its anchor', () => {
    expect(wantsStepEvents([], { progressAnchor })).toBe(true);
  });
});

it('confirms a step whose hook fails', async () => {
  delivered.mockRejectedValue(new Error('down'));
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  await db
    .update(agentOperations)
    .set({ metadata: { _hooks: [{ ...durable[0], webhook: { ...webhook, fallback: 'none' } }] } })
    .where(eq(agentOperations.id, ids.turn));
  const [, value] = await previous();
  delivered.mockClear();
  await host().handle(event({ case: 'stepCompleted', value }, 'step'));
  await host().handle(event({ case: 'stepCompleted', value: { presentationJson: '{' } }, 'bad'));
  expect(delivered).toHaveBeenCalledOnce();
  expect(error).toHaveBeenCalled();
});

it('keeps quiet about a step once the end was announced', async () => {
  const [value] = await previous();
  delivered.mockClear();
  await db
    .update(agentOperations)
    .set({ completionReason: 'done', status: 'done' })
    .where(eq(agentOperations.id, ids.turn));
  const events = host();
  // The last step is reported after Go committed the end.
  await events.handle(event({ case: 'stepCompleted', value }, 'last'));
  expect(delivered).toHaveBeenCalledOnce();
  await events.handle(event({ case: 'finished', value: { reason: 'done' } }, 'end'));
  await events.handle(event({ case: 'stepCompleted', value }, 'late'));
  expect(delivered).toHaveBeenCalledOnce();
});

it('asks for step events only when some hook wants them', () => {
  const server = vi.spyOn(serverHooks, 'getServerHooks').mockReturnValue([]);
  expect(wantsStepEvents(undefined)).toBe(false);
  expect(wantsStepEvents([{ type: 'onComplete' }])).toBe(false);
  expect(wantsStepEvents([{ type: 'afterStep' }])).toBe(true);
  server.mockReturnValue([{ type: 'afterStep' }] as never);
  expect(wantsStepEvents([])).toBe(true);
});
