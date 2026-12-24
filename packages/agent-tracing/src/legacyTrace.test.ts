import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { stripVTControlCharacters } from 'node:util';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { inspectSnapshot } from './inspect/inspectSnapshot';
import { buildReplayRequest, selectFrozenCall } from './replay/payload';
import { replayFrozenCall } from './replay/replayFrozenCall';
import { RemoteSnapshotStore } from './store/remote-store';
import type { ExecutionSnapshot } from './types';
import { renderPayload, renderPayloadTools, renderSnapshot } from './viewer';

const tools = [
  { cache_control: {}, function: { name: 'search' }, type: 'function' },
  { type: 'web_search' },
];
const usage = {
  inputCachedTokens: 20,
  inputTextTokens: 40,
  inputWriteCacheTokens: 5,
  totalInputTokens: 80,
};
const snapshot = {
  completedAt: 2,
  operationId: 'op_1_agt_a_tpc_b_c',
  startedAt: 1,
  steps: [
    {
      context: { payload: { temperature: 0.2, tools }, phase: 'user_input' },
      contextEngine: { input: { reasoning_effort: 'high' }, output: [] },
      events: [{ result: { usage }, type: 'llm_result' }],
      inputTokens: 80,
      outputTokens: 0,
    },
    {
      context: { payload: { seed: 1 }, phase: 'tools_batch_result' },
      contextEngine: { input: {}, output: [{ content: 'hi', role: 'user' }] },
      events: [],
    },
  ].map((step, stepIndex) => ({
    completedAt: 2,
    executionTimeMs: 1,
    startedAt: 1,
    stepIndex,
    stepType: 'call_llm',
    totalCost: 0,
    totalTokens: 0,
    ...step,
  })),
  totalCost: 0,
  totalSteps: 2,
  totalTokens: 0,
  traceId: 'trace-1',
} as unknown as ExecutionSnapshot;
const [first, second] = snapshot.steps;
const plain = (text: string) => stripVTControlCharacters(text);

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('a trace of the previous engine', () => {
  it('counts the cache over the text input and shows no reporting coverage', () => {
    const text = plain(renderSnapshot(snapshot));
    expect(text).toContain('in:80 tokens  cache:50% hit:20 miss:20');
    expect(text.split('\n').at(-1)).toMatch(/cache:50% hit:20 miss:20$/);
    expect(text).not.toContain('cache reports');
    expect(text).not.toContain('write:');
    expect(text).not.toContain('out:0');
  });

  it('shows a step with the context it recorded', () => {
    const step = JSON.parse(inspectSnapshot(snapshot, { json: true, step: '1' }));
    expect(step.context).toEqual(second.context);
    expect(JSON.parse(inspectSnapshot(snapshot, { json: true, step: '1st' })).stepIndex).toBe(1);
  });

  it('shows only the tools recorded on the step', () => {
    expect(
      JSON.parse(inspectSnapshot(snapshot, { json: true, payloadTools: true, step: '1' })),
    ).toEqual({});
    expect(renderPayloadTools(second, snapshot.steps)).not.toContain('search');
    expect(renderPayload(first, snapshot.steps)).not.toMatch(/Generation parameters|functions/);
  });

  it('replays the recorded tools and the parameters of the runtime context as they are', () => {
    const call = selectFrozenCall(snapshot, 1)!;
    expect(call.params).toBeUndefined();
    expect(call.tools).toEqual(tools);
    const target = { label: 'p/m', model: 'm', provider: 'p' };
    expect(buildReplayRequest({ call, target }).tools).toEqual(tools);
    expect(selectFrozenCall(snapshot, 0)?.params).toEqual({ temperature: 0.2 });
  });

  it('reports the usage of a replay as before', async () => {
    const fetch = vi.fn(async () =>
      Response.json({ choices: [], usage: { prompt_tokens: 3, total_tokens: 4 } }),
    );
    const attempt = await replayFrozenCall({
      call: selectFrozenCall(snapshot, 1)!,
      connection: { fetch, headers: {}, serverUrl: 'https://server' },
      target: { label: 'p/m', model: 'm', provider: 'p' },
    });
    expect(attempt.usage).toEqual({ completionTokens: undefined, promptTokens: 3 });
    expect(fetch).toHaveBeenCalledWith(
      'https://server/webapi/chat/p',
      expect.not.objectContaining({ redirect: 'error' }),
    );
  });

  it('names the address of a download that failed', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(null, { status: 404 })),
    );
    const store = new RemoteSnapshotStore(await mkdtemp(path.join(tmpdir(), 'trace-')));
    const url = 'https://traces/op.json';
    await expect(store.fetch(url, snapshot.operationId)).rejects.toThrow(`URL: ${url}`);
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining(url));
  });
});
