// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { GatewayStreamNotifier } from '../GatewayStreamNotifier';

const turn = 'op_1798459200000_agt_a_tpc_a_go_0123456789abcdef';
const execute = (operationId: string) => ({
  attempt: 0,
  callId: `${operationId}:2:0`,
  deadlines: { claimMs: 15_000, firstChunkMs: 120_000, idleMs: 60_000, totalMs: 540_000 },
  leaseToken: 'lease',
  model: 'llama3',
  operationId,
  provider: 'ollama',
  runtimeProvider: 'ollama',
  stepIndex: 2,
});
const fetcher = vi.fn();
const answering = (body: string, status = 200) =>
  fetcher.mockImplementation(async () => new Response(body, { status }));
const pushed = () => fetcher.mock.calls.filter(([url]) => String(url).endsWith('/push-event'));

let notifier: GatewayStreamNotifier;
beforeEach(() => {
  fetcher.mockReset();
  vi.stubGlobal('fetch', fetcher);
  notifier = new GatewayStreamNotifier({} as never, 'https://gateway.test', 'token');
});
afterEach(() => vi.unstubAllGlobals());

describe('a model call for a run of the Go engine', () => {
  it('believes a gateway that says it knows such runs', async () => {
    answering('{"delivered":0,"engine":"go-v1","success":true}');
    expect(await notifier.sendLlmExecute(turn, execute(turn))).toEqual({
      delivered: 0,
      routed: true,
    });
    expect(JSON.parse(fetcher.mock.calls[0][1].body)).toEqual({
      data: execute(turn),
      operationId: turn,
    });
  });

  // It looks the run up among those of the previous engine, and reaches nobody.
  it.each([
    ['an older gateway', '{"delivered":0,"success":true}', 200],
    ['a gateway without the routes', '404 page not found', 404],
  ])('fails at once with %s', async (_name, body, status) => {
    answering(body, status);
    await expect(notifier.sendLlmExecute(turn, execute(turn))).rejects.toThrow();
    await notifier.sendLlmCancel(turn, {
      callId: `${turn}:2:0`,
      reason: 'interrupted',
      stepIndex: 2,
    });
    // Nobody follows such a run on the events of the previous engine.
    expect(pushed()).toHaveLength(0);
  });

  it('leaves the runs of the previous engine alone', async () => {
    answering('{"delivered":1,"success":true}');
    await expect(notifier.sendLlmExecute(turn, execute(turn))).rejects.toThrow();
    expect(await notifier.sendLlmExecute('op-1', execute('op-1'))).toEqual({
      delivered: 1,
      routed: true,
    });
  });
});
