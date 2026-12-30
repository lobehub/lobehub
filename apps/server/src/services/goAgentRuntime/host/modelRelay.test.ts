// @vitest-environment node
import { create } from '@bufbuild/protobuf';
import type { LlmExecuteData } from '@lobechat/agent-gateway-client';
import {
  CLIENT_LLM_WAIT_CAPABILITY,
  GO_LLM_RELAY_CAPABILITY,
  LLM_RELAY_CAPABILITY,
  LLM_RELAY_LEASE_HEADER,
} from '@lobechat/agent-gateway-client';
import {
  type RelayModelCallEvent,
  type RelayModelCallRequest,
  RelayModelCallRequestSchema,
} from '@lobechat/proto/agent-runtime/host';
import { AgentRuntimeErrorType } from '@lobechat/types';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import { agentOperations } from '@/database/schemas';
import { FakeRedis } from '@/server/modules/AgentRuntime/llmRelay/__tests__/fakeRedis';
import { llmRelayChunks, llmRelayPayload } from '@/server/router-hono/agent/handlers/llmRelay';

import { clean, deployment as base, ids as rows, scope, seed } from './host.testHelper';
import { relayModelCall } from './modelRelay';

let redis: FakeRedis;
const env = vi.hoisted(() => ({ app: {} as Record<string, string | undefined> }));
vi.mock('@/envs/app', () => ({ appEnv: env.app }));
vi.mock('@/server/modules/AgentRuntime/redis', () => ({ getAgentRuntimeRedisClient: () => redis }));

const db = await getTestDB();
const ids = { ...rows, turn: 'op_1798459200000_agt_a_tpc_host_go_0123456789abcdef' };
const gateway = 'https://gateway.test';
const deployment = { ...base, AGENT_RUNTIME_GATEWAY_URL: gateway };
const device = {
  capabilities: [LLM_RELAY_CAPABILITY, CLIENT_LLM_WAIT_CAPABILITY, GO_LLM_RELAY_CAPABILITY],
  clientId: 'tab',
  providers: ['ollama'],
};
/** With the order and the spaces a JSON round trip would change. */
const payloadJson =
  '{"model":"llama3",  "messages":[{"role":"user","content":"Hi"}],"b":1,"a":2.0}';

let answer: { delivered?: number; routed: boolean };
const channel = {
  closeLlmCall: vi.fn(async () => {}),
  publishStreamEvent: vi.fn(),
  sendLlmCancel: vi.fn(async () => {}),
  sendLlmExecute: vi.fn(async (_channel: string, _data: LlmExecuteData) => answer),
};

const request = (values: Partial<Omit<RelayModelCallRequest, '$typeName'>> = {}) =>
  create(RelayModelCallRequestSchema, {
    assistantMessageId: ids.assistant,
    attempt: 1,
    callId: `${ids.turn}:0:a:1`,
    llmExecutorJson: JSON.stringify(device),
    model: 'llama3',
    payloadJson,
    provider: 'ollama',
    runtimeProvider: 'ollama',
    scope,
    stepIndex: 3,
    turnId: ids.turn,
    ...values,
  } as never);

/** Reads a call as the engine does, and keeps what came so far. */
function relay(message = request()) {
  const stop = new AbortController();
  const events: RelayModelCallEvent['kind'][] = [];
  const done = (async () => {
    const services = { channel, db, deployment, redis: redis as never };
    for await (const { kind } of relayModelCall(services, message, stop.signal)) events.push(kind);
  })();
  done.catch(() => {});
  return { done, events, stop };
}
const failure = async (message: RelayModelCallRequest) => {
  const { done, events } = relay(message);
  await done;
  expect(events).toHaveLength(1);
  if (events[0].case !== 'failed') throw new Error(`Got ${events[0].case}`);
  const { errorJson, wait } = events[0].value;
  return { error: JSON.parse(errorJson), wait };
};
const asked = async (times = 1) => {
  await vi.waitFor(() => expect(channel.sendLlmExecute).toHaveBeenCalledTimes(times));
  return channel.sendLlmExecute.mock.calls[times - 1][1];
};

/** What a device sends to the endpoints that the previous engine has for it. */
const context = ({ callId, leaseToken }: LlmExecuteData, body?: unknown) =>
  ({
    body: (value: string, status: number) => new Response(value, { status }),
    json: (value: unknown, status = 200) => Response.json(value, { status }),
    req: {
      header: (name: string) => (name === LLM_RELAY_LEASE_HEADER ? leaseToken : undefined),
      param: () => callId,
      raw: new Request('http://localhost', { body: JSON.stringify(body ?? {}), method: 'POST' }),
    },
  }) as never;
const upload = (call: LlmExecuteData, seq: number, chunks: object[], final?: object) =>
  llmRelayChunks(context(call, { chunks, clientId: 'tab', final, seq }));
const usage = { totalInputTokens: 1, totalOutputTokens: 1, totalTokens: 2 };
const text = (data: string) => ({ data, type: 'text' });

const waitOf = async () => {
  const [row] = await db.select().from(agentOperations).where(eq(agentOperations.id, ids.turn));
  return (row.metadata?.turn as { clientWait?: object }).clientWait;
};

beforeEach(async () => {
  vi.clearAllMocks();
  redis = new FakeRedis();
  answer = { delivered: 1, routed: true };
  Object.assign(env.app, {
    AGENT_GATEWAY_SERVICE_TOKEN: 'token',
    AGENT_GATEWAY_URL: `${gateway}/`,
  });
  await seed(db, { operation: { id: ids.turn, metadata: { turn: { ask: 'kept' } } } });
});
afterEach(() => vi.useRealTimers());
afterAll(() => clean(db));

describe('a call that a device runs', () => {
  it('gives the device the request as it is and passes on what it answers', async () => {
    const { done, events } = relay();
    const call = await asked();
    expect(channel.sendLlmExecute).toHaveBeenCalledWith(ids.turn, call);
    expect(call).toEqual({
      assistantMessageId: ids.assistant,
      attempt: 1,
      callId: `${ids.turn}:0:a:1`,
      deadlines: { claimMs: 15_000, firstChunkMs: 120_000, idleMs: 60_000, totalMs: 2_073_600_000 },
      leaseToken: expect.any(String),
      model: 'llama3',
      operationId: ids.turn,
      preferredClientId: 'tab',
      provider: 'ollama',
      runtimeProvider: 'ollama',
      stepIndex: 3,
    });
    // Released clients set a timer to it.
    expect(call.deadlines.totalMs).toBeLessThan(2 ** 31);
    expect(await (await llmRelayPayload(context(call))).text()).toBe(payloadJson);

    await upload(call, 2, [{ data: usage, type: 'usage' }], { reason: 'done' });
    await upload(call, 1, [{ data: 'Hel', id: 'x', type: 'text' }, text('lo')]);
    await done;
    expect(events).toMatchObject([
      {
        case: 'chunks',
        value: {
          chunks: [
            { dataJson: '"Hel"', id: 'x', type: 'text' },
            { dataJson: '"lo"', id: '', type: 'text' },
          ],
        },
      },
      { case: 'chunks', value: { chunks: [{ dataJson: JSON.stringify(usage), type: 'usage' }] } },
      { case: 'end', value: { usageEstimated: false } },
    ]);
    expect(channel.closeLlmCall).toHaveBeenCalledWith(ids.turn, call.callId);
    expect(channel.sendLlmCancel).not.toHaveBeenCalled();
  });

  it('estimates the usage a device does not report', async () => {
    const { done, events } = relay();
    await upload(await asked(), 1, [text('Hello')], { reason: 'done' });
    await done;
    expect(events[0]).toMatchObject({ value: { chunks: [{ type: 'text' }, { type: 'usage' }] } });
    expect(events[1]).toMatchObject({ case: 'end', value: { usageEstimated: true } });
  });

  it('passes on an error of the model as its last chunk', async () => {
    const error = { errorType: 'ProviderBizError', message: 'no such model' };
    const { done, events } = relay();
    await upload(await asked(), 1, [], { error, reason: 'error' });
    await done;
    expect(events).toMatchObject([
      { case: 'chunks', value: { chunks: [{ dataJson: JSON.stringify(error), type: 'error' }] } },
      { case: 'end' },
    ]);
  });

  it('goes over the channel of the parent when that is where the client listens', async () => {
    const executor = {
      ...device,
      channelOperationId: 'op_1798459200000_agt_a_tpc_parent_go_0123456789abcdef',
    };
    const { done } = relay(request({ llmExecutorJson: JSON.stringify(executor) }));
    const call = await asked();
    expect(channel.sendLlmExecute).toHaveBeenCalledWith(
      'op_1798459200000_agt_a_tpc_parent_go_0123456789abcdef',
      call,
    );
    expect(call.operationId).toBe(ids.turn);
    await upload(call, 1, [text('x')], { reason: 'done' });
    await done;
  });

  it('says that it goes on while the device is silent', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { done, events } = relay();
    const call = await asked();
    await upload(call, 1, [text('.')]);
    await vi.advanceTimersByTimeAsync(32_000);
    expect(events.map(({ value }) => (value as { chunks: unknown[] }).chunks.length)).toEqual([
      1, 0, 0,
    ]);
    await upload(call, 2, [], { reason: 'done' });
    await vi.advanceTimersByTimeAsync(100);
    vi.useRealTimers();
    await done;
    expect(events.at(-1)?.case).toBe('end');
  });

  it('tells at once that the model is alive although it says nothing', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { done, events } = relay();
    const call = await asked();
    const alive = (seq: number) =>
      llmRelayChunks(context(call, { chunks: [], clientId: 'tab', providerAlive: true, seq }));
    await alive(1);
    await vi.advanceTimersByTimeAsync(1000);
    await alive(2);
    await vi.advanceTimersByTimeAsync(1000);
    // Silence of the model itself is not a sign of it.
    await vi.advanceTimersByTimeAsync(16_000);
    expect(events.map(({ value }) => value)).toMatchObject([
      { chunks: [], providerAlive: true },
      { chunks: [], providerAlive: true },
      { chunks: [], providerAlive: false },
    ]);
    await upload(call, 3, [text('Hi')], { reason: 'done' });
    await vi.advanceTimersByTimeAsync(1000);
    vi.useRealTimers();
    await done;
    expect(events[3]).toMatchObject({ value: { chunks: [{ type: 'text' }, { type: 'usage' }] } });
    expect(events.at(-1)?.case).toBe('end');
  });
});

describe('a call that breaks off', () => {
  it('has the device stop when the engine is gone, and takes nothing more', async () => {
    const { done, events, stop } = relay();
    const call = await asked();
    await upload(call, 1, [text('Hel')]);
    await vi.waitFor(() => expect(events).toHaveLength(1));
    stop.abort();
    await done;
    expect(channel.sendLlmCancel).toHaveBeenCalledWith(ids.turn, {
      callId: call.callId,
      reason: 'interrupted',
      stepIndex: 3,
    });
    expect((await upload(call, 2, [text('late')])).status).toBe(410);
    expect(events).toHaveLength(1);
  });

  it('withdraws the call of a server that is gone, so that late output finds nothing', async () => {
    // Its process never cleans up. The keys are all that is left of it.
    const lost = relay();
    const old = await asked();
    await upload(old, 1, [text('old')]);
    const { done, events } = relay(
      request({ callId: `${ids.turn}:0:b:1`, previousCallId: old.callId }),
    );
    const next = await asked(2);
    expect(channel.sendLlmCancel).toHaveBeenCalledWith(ids.turn, {
      callId: old.callId,
      reason: 'superseded',
      stepIndex: 3,
    });
    expect(channel.closeLlmCall).toHaveBeenCalledWith(ids.turn, old.callId);
    expect((await upload(old, 2, [text('late')], { reason: 'done' })).status).toBe(410);
    // Neither with the call of one, nor with the lease of the other.
    expect((await upload({ ...next, leaseToken: old.leaseToken }, 1, [text('late')])).status).toBe(
      401,
    );
    await upload(next, 1, [text('new')], { reason: 'done' });
    await done;
    expect(
      JSON.stringify(events[0].value, (_, v) => (typeof v === 'bigint' ? `${v}` : v)),
    ).not.toMatch(/old|late/);
    lost.stop.abort();
  });

  it('reports a device that gives up, and nobody waits for another one', async () => {
    const message = request();
    const { done, events } = relay(message);
    await upload(await asked(), 1, [text('Hel')], { reason: 'aborted' });
    await done;
    // What came with the end of it belongs to the answer.
    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({
      case: 'chunks',
      value: { chunks: [{ dataJson: '"Hel"', type: 'text' }] },
    });
    const last = events.at(-1)!;
    if (last.case !== 'failed') throw new Error(`Got ${last.case}`);
    expect(JSON.parse(last.value.errorJson)).toEqual({
      error: { reason: 'client_aborted' },
      errorType: AgentRuntimeErrorType.ClientLlmExecutorLost,
      provider: 'ollama',
    });
    expect(last.value.wait).toBeUndefined();
    expect(await waitOf()).toBeUndefined();
  });

  it('leaves trouble of its own to another server', async () => {
    vi.spyOn(redis, 'multi').mockImplementation(() => {
      throw new Error('Redis is away');
    });
    await expect(relay().done).rejects.toThrow('Redis is away');
  });
});

describe('a call that nobody takes', () => {
  it.each([
    ['the run has no client', { llmExecutorJson: '' }, 'no_executor'],
    [
      'the client cannot reach the provider',
      { llmExecutorJson: JSON.stringify({ ...device, providers: ['openai'] }) },
      'no_executor',
    ],
    [
      // It follows the runs of this engine and drops their calls.
      'the client is from before',
      {
        llmExecutorJson: JSON.stringify({
          ...device,
          capabilities: [LLM_RELAY_CAPABILITY, CLIENT_LLM_WAIT_CAPABILITY],
        }),
      },
      'no_executor',
    ],
    ['the gateway reaches nobody', {}, 'not_delivered'],
  ])('waits for a client at once when %s', async (name, values, reason) => {
    answer = { delivered: 0, routed: true };
    const before = Date.now();
    const { error, wait } = await failure(request(values));
    expect(error).toMatchObject({
      error: { reason, recoverable: true },
      errorType: AgentRuntimeErrorType.ClientLlmExecutorUnavailable,
    });
    expect(channel.sendLlmExecute).toHaveBeenCalledTimes(reason === 'no_executor' ? 0 : 1);
    const expiresAt = Number(wait!.expiresAtMs);
    expect(expiresAt - before).toBeGreaterThanOrEqual(59_000);
    expect(expiresAt - before).toBeLessThan(70_000);
    expect(JSON.parse(wait!.noticeJson)).toMatchObject({
      body: { expiresAt: new Date(expiresAt).toISOString(), reason, waitingForClient: true },
      type: AgentRuntimeErrorType.ClientLlmExecutorUnavailable,
    });
    const note = await waitOf();
    expect(note).toMatchObject({
      assistantMessageId: ids.assistant,
      callId: `${ids.turn}:0:a:1`,
      expiresAt: new Date(expiresAt).toISOString(),
      provider: 'ollama',
      reason,
    });
    expect(JSON.parse(wait!.expiredErrorJson)).toMatchObject({
      error: { reason: 'wait_timeout', waitedSince: (note as { parkedAt: string }).parkedAt },
    });
  });

  it('never waits longer than the first wait of the call', async () => {
    const waitUntilMs = BigInt(Date.now() + 20_000);
    const { wait } = await failure(request({ llmExecutorJson: '', waitUntilMs }));
    expect(wait!.expiresAtMs).toBe(waitUntilMs);
  });

  it.each([
    ['a summary', { llmExecutorJson: '', summary: true }],
    ['a wait that is almost over', { llmExecutorJson: '', waitUntilMs: BigInt(Date.now() + 100) }],
    [
      'a client that knows no wait',
      { llmExecutorJson: JSON.stringify({ ...device, capabilities: [LLM_RELAY_CAPABILITY] }) },
    ],
  ])('does not wait for %s', async (_name, values) => {
    const { error, wait } = await failure(request(values));
    expect(error.error.reason).toBe('no_executor');
    expect(wait).toBeUndefined();
    expect(await waitOf()).toBeUndefined();
  });

  it.each([
    ['an old gateway', () => channel.sendLlmExecute.mockRejectedValueOnce(new Error('missing'))],
    ['no gateway', () => (env.app.AGENT_GATEWAY_SERVICE_TOKEN = undefined)],
    ['clients that follow the run elsewhere', () => (env.app.AGENT_GATEWAY_URL = 'https://other')],
  ])('fails for good with %s', async (_name, prepare) => {
    prepare();
    const { error, wait } = await failure(request());
    expect(error.error.reason).toBe('relay_unsupported');
    expect(wait).toBeUndefined();
  });
});

describe('a call that must not go out', () => {
  it.each([
    ['of a visitor', { metadata: { turn: { agentShare: { shareId: 's' } } } }, {}],
    ['of a turn that has ended', { metadata: { turn: {} }, status: 'done' as const }, {}],
    ['of another turn', { metadata: { turn: {} } }, { callId: 'op_other:0:a:1' }],
    [
      'that withdraws one of another turn',
      { metadata: { turn: {} } },
      { previousCallId: 'op_x:0' },
    ],
    ['of another user', { metadata: { turn: {} } }, { scope: { ...scope, userId: 'other' } }],
  ])('%s', async (_name, operation, values) => {
    await seed(db, { operation: { id: ids.turn, ...operation } as never });
    await expect(relay(request(values as never)).done).rejects.toMatchObject({
      name: 'ConnectError',
    });
    expect(channel.sendLlmExecute).not.toHaveBeenCalled();
    expect(channel.sendLlmCancel).not.toHaveBeenCalled();
  });
});
