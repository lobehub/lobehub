import { describe, expect, it } from 'vitest';

import { toolFingerprintAt } from '../analysis/contextMap';
import type { ExecutionSnapshot } from '../types';
import { modelPayloadAt, modelPayloadOf } from '../utils/modelPayload';
import {
  buildReplayRequest,
  extractCompletionText,
  extractToolCalls,
  listReplayableSteps,
  parseModelTargets,
  resolveStepParams,
  resolveStepTools,
  selectFrozenCall,
} from './payload';
import { listFrozenCalls } from './trajectory';

const snapshot = (steps: Partial<ExecutionSnapshot['steps'][number]>[]): ExecutionSnapshot =>
  ({
    completedAt: 2,
    model: 'deepseek-v4-flash',
    operationId: 'op_1_agt_a_tpc_b_c',
    provider: 'lobehub',
    startedAt: 1,
    steps: steps.map((step, index) => ({
      completedAt: 2,
      executionTimeMs: 1,
      startedAt: 1,
      stepIndex: index,
      stepType: 'call_llm',
      totalCost: 0,
      totalTokens: 0,
      ...step,
    })),
    totalCost: 0,
    totalSteps: steps.length,
    totalTokens: 0,
    traceId: 'trace-1',
  }) as ExecutionSnapshot;

describe('two records with one step index', () => {
  const [first, second] = [{ name: 'first' }, { name: 'second' }];
  const snap = snapshot([
    {
      context: { payload: { temperature: 0.2, tools: [first] }, phase: 'user_input' },
      stepIndex: 3,
    },
    { context: { payload: { tools: [first, second] }, phase: 'user_input' }, stepIndex: 3 },
  ]);

  it('replays with the parameters of the first and the tools of the last', () => {
    expect(resolveStepParams(snap, 3)).toEqual({ temperature: 0.2 });
    expect(resolveStepTools(snap, 3)).toEqual([first, second]);
  });

  it('looks at each of them by itself', () => {
    expect(snap.steps.map((step) => modelPayloadOf(snap.steps, step).currentTools)).toEqual([
      [first],
      [first, second],
    ]);
    expect(modelPayloadAt(snap.steps, 3).currentTools).toEqual([first]);
  });
});

describe('selectFrozenCall', () => {
  it.each([
    { inputSource: 'missing', contextEngine: undefined, reason: 'frozen model request' },
    {
      inputSource: 'adapter',
      contextEngine: { input: { model: 'a' } },
      reason: 'final model messages',
    },
    { inputSource: 'adapter', contextEngine: { output: [] }, reason: 'model parameters and tools' },
  ])(
    'blocks an incomplete snapshot before it can inherit the previous $reason',
    ({ inputSource, contextEngine, reason }) => {
      const good = { role: 'user', content: 'first' };
      const snap = snapshot([
        {
          turn: { schema: 'turn.trace.v1', inputSource: 'adapter' },
          contextEngine: { input: { model: 'a', tools: [{ type: 'function' }] }, output: [good] },
        },
        { turn: { schema: 'turn.trace.v1', inputSource }, contextEngine, messages: [good] },
      ]);
      expect(listReplayableSteps(snap)).toEqual([0]);
      expect(selectFrozenCall(snap, 0)?.messages).toEqual([good]);
      expect(resolveStepTools(snap, 1)).toBeUndefined();
      expect(() => selectFrozenCall(snap, 1)).toThrow(reason);
      expect(() => selectFrozenCall(snap)).toThrow(reason);
      expect(() => listFrozenCalls(snap)).toThrow(reason);
    },
  );

  it('reconstructs the exact tools, messages and generation controls of a pooled Go request', () => {
    const tools = [{ function: { name: 'search' }, type: 'function' }];
    const first = { role: 'user', content: 'hello' };
    const next = { role: 'assistant', content: 'world' };
    const snap = snapshot([
      {
        turn: {},
        contextEngine: {
          inputRefs: { tools: 'tools0' },
          outputRef: 'first',
          pool: {
            tools0: tools,
            first: { refs: ['m1'] },
            m1: first,
            temperature: 0,
          },
        },
      },
      { stepType: 'call_tool' },
      {
        turn: {},
        context: { phase: 'call_llm', payload: { tools: [{ name: 'stale' }], temperature: 1 } },
        contextEngine: {
          inputRefs: {
            tools: 'tools0',
            temperature: 'temperature',
            top_p: 'top',
            reasoning: 'r',
            headers: 'headers',
            stream: 'stream',
          },
          outputRef: 'second',
          pool: {
            top: 0.9,
            r: { effort: 'high' },
            headers: { 'X-Secret': 'ignored' },
            stream: true,
            m2: next,
            second: { base: 'first', refs: ['m2'] },
          },
        },
      },
    ]);
    const original = JSON.stringify(snap);
    const call = selectFrozenCall(snap)!;
    expect(call).toEqual({
      byGo: true,
      tools,
      messages: [first, next],
      stepIndex: 2,
      params: { temperature: 0, top_p: 0.9, reasoning: { effort: 'high' } },
    });
    const request = buildReplayRequest({
      call,
      target: { label: 'p/m', provider: 'p', model: 'm' },
    });
    expect(request).toMatchObject({
      model: 'm',
      temperature: 0,
      top_p: 0.9,
      reasoning: { effort: 'high' },
      stream: false,
      tools,
    });
    expect(request).not.toHaveProperty('headers');
    expect(Object.keys(toolFingerprintAt(snap.steps, 2))).toEqual(['search']);
    expect(JSON.stringify(snap)).toBe(original);
  });

  it('does not inherit tools or sampling settings after a Go model switch', () => {
    const tools = [{ function: { name: 'one' }, type: 'function' }];
    const snap = snapshot([
      {
        turn: {},
        contextEngine: {
          input: { model: 'a', tools, temperature: 1 },
          output: [{ role: 'user', content: 'msg' }],
        },
      },
      {
        turn: {},
        contextEngine: { input: { model: 'b' }, output: [{ role: 'user', content: 'msg2' }] },
      },
    ]);
    expect(selectFrozenCall(snap, 0)).toMatchObject({ tools, params: { temperature: 1 } });
    expect(selectFrozenCall(snap, 1)).toEqual({
      byGo: true,
      tools: [],
      params: undefined,
      messages: [{ role: 'user', content: 'msg2' }],
      stepIndex: 1,
    });
    expect(toolFingerprintAt(snap.steps, 1)).toEqual({});
  });

  it('restores a standalone step without requiring earlier steps or message refs', () => {
    const tools = [{ function: { name: 'standalone' }, type: 'function' }];
    const snap = snapshot([
      {
        stepIndex: 31,
        turn: {},
        contextEngine: {
          input: { tools, max_tokens: 123, reasoning_effort: 'medium' },
          output: [{ role: 'user', content: 'a' }],
        },
      },
    ]);
    expect(selectFrozenCall(snap, 31)).toMatchObject({
      tools,
      params: { max_tokens: 123, reasoning_effort: 'medium' },
    });
  });

  it('takes no controls from the context engine input of the previous engine', () => {
    const snap = snapshot([
      {
        context: { payload: { temperature: 0.4, tool_choice: 'auto' }, phase: 'user_input' },
        contextEngine: {
          input: { max_tokens: 9, model: 'legacy', tools: [{ name: 'config' }] },
          output: [{ content: 'a', role: 'user' }],
        },
      },
    ]);
    expect(selectFrozenCall(snap)).toEqual({
      messages: [{ content: 'a', role: 'user' }],
      params: { temperature: 0.4 },
      stepIndex: 0,
      tools: undefined,
    });
    expect(toolFingerprintAt(snap.steps, 0)).toEqual({});
  });

  it('retains the legacy context payload when recorder fields are absent', () => {
    const tools = [{ function: { name: 'old' }, type: 'function' }];
    const snap = snapshot([
      {
        context: {
          phase: 'old',
          payload: { tools, temperature: 0.4, frequency_penalty: 0, traceId: 'local' },
        },
        contextEngine: { input: { model: 'legacy' }, output: [{ role: 'user', content: 'a' }] },
      },
    ]);
    expect(selectFrozenCall(snap)).toMatchObject({
      tools,
      params: { temperature: 0.4, frequency_penalty: 0 },
    });
    expect(selectFrozenCall(snap)?.params).not.toHaveProperty('traceId');
  });

  it('defaults to the last call_llm step', () => {
    const snap = snapshot([
      { contextEngine: { output: [{ content: 'first', role: 'user' }] } },
      { contextEngine: { output: [{ content: 'second', role: 'user' }] } },
    ]);

    expect(selectFrozenCall(snap)?.stepIndex).toBe(1);
    expect(selectFrozenCall(snap)?.messages).toEqual([{ content: 'second', role: 'user' }]);
  });

  it('carries the CE delta forward for steps that omit output', () => {
    const snap = snapshot([
      { contextEngine: { output: [{ content: 'frozen', role: 'user' }] } },
      { contextEngine: {} },
    ]);

    expect(selectFrozenCall(snap, 1)?.messages).toEqual([{ content: 'frozen', role: 'user' }]);
  });

  it('addresses steps by snapshot step index, not call_llm position', () => {
    const snap = snapshot([
      { contextEngine: { output: [{ content: 'a', role: 'user' }] } },
      { stepType: 'call_tool' },
      { contextEngine: { output: [{ content: 'b', role: 'user' }] } },
    ]);

    expect(selectFrozenCall(snap, 2)?.messages).toEqual([{ content: 'b', role: 'user' }]);
    expect(selectFrozenCall(snap, 1)).toBeUndefined();
    expect(listReplayableSteps(snap)).toEqual([0, 2]);
  });

  it('returns undefined when nothing was recorded', () => {
    expect(selectFrozenCall(snapshot([{ stepType: 'call_tool' }]))).toBeUndefined();
  });
});

describe('resolveStepTools', () => {
  it('walks back to the nearest step that recorded a toolset', () => {
    const tools = [{ function: { name: 'search' }, type: 'function' }];
    const snap = snapshot([
      { context: { payload: { tools }, phase: 'x' } },
      { contextEngine: {} },
      { contextEngine: {} },
    ]);

    expect(resolveStepTools(snap, 2)).toEqual(tools);
  });

  it('ignores toolsets recorded after the target step', () => {
    const snap = snapshot([
      { contextEngine: {} },
      { context: { payload: { tools: [{ type: 'function' }] }, phase: 'x' } },
    ]);

    expect(resolveStepTools(snap, 0)).toBeUndefined();
  });
});

describe('parseModelTargets', () => {
  it('parses a comma-separated provider/model list', () => {
    expect(parseModelTargets('openai/gpt-5, anthropic/claude-opus-5')).toEqual([
      { label: 'openai/gpt-5', model: 'gpt-5', provider: 'openai' },
      { label: 'anthropic/claude-opus-5', model: 'claude-opus-5', provider: 'anthropic' },
    ]);
  });

  it('keeps slashes inside the model id', () => {
    expect(parseModelTargets('openrouter/meta/llama-4')).toEqual([
      { label: 'openrouter/meta/llama-4', model: 'meta/llama-4', provider: 'openrouter' },
    ]);
  });

  it('falls back to the snapshot provider for a bare model name', () => {
    expect(parseModelTargets('gpt-5', 'lobehub')).toEqual([
      { label: 'lobehub/gpt-5', model: 'gpt-5', provider: 'lobehub' },
    ]);
  });

  it('rejects a bare model name with no fallback provider', () => {
    expect(() => parseModelTargets('gpt-5')).toThrow(/Cannot resolve a provider/);
  });

  it('rejects an empty list', () => {
    expect(() => parseModelTargets(' , ')).toThrow(/No model targets/);
  });
});

describe('buildReplayRequest', () => {
  const call = {
    messages: [{ content: 'hi', role: 'user' }],
    stepIndex: 0,
    tools: [{ type: 'function', function: { name: 'fixture' } }],
  };
  const target = { label: 'openai/gpt-5', model: 'gpt-5', provider: 'openai' };

  it('carries the frozen messages and tools over verbatim, swapping only the model', () => {
    expect(buildReplayRequest({ call, target })).toEqual({
      messages: call.messages,
      model: 'gpt-5',
      responseMode: 'json',
      stream: false,
      tools: call.tools,
    });
  });

  it('drops tools when replaying without them', () => {
    expect(buildReplayRequest({ call, target, withTools: false })).not.toHaveProperty('tools');
  });

  it('omits sampling overrides that were not requested', () => {
    const request = buildReplayRequest({ call, target });
    expect(request).not.toHaveProperty('temperature');
    expect(request).not.toHaveProperty('max_tokens');
  });

  it('applies sampling overrides when given', () => {
    expect(buildReplayRequest({ call, maxTokens: 128, target, temperature: 0 })).toMatchObject({
      max_tokens: 128,
      temperature: 0,
    });
  });
});

describe('extractCompletionText', () => {
  it('reads the OpenAI shape', () => {
    expect(extractCompletionText({ choices: [{ message: { content: 'hello' } }] })).toBe('hello');
  });

  it('reads the Anthropic shape', () => {
    expect(extractCompletionText({ content: [{ text: 'a' }, { text: 'b' }] })).toBe('ab');
  });

  it('returns an empty string for a tool-only completion', () => {
    expect(extractCompletionText({ choices: [{ message: { content: null } }] })).toBe('');
  });
});

describe('extractToolCalls', () => {
  it('normalizes tool calls and drops unnamed entries', () => {
    const body = {
      choices: [
        {
          message: {
            tool_calls: [
              { function: { arguments: '{"q":1}', name: 'search' } },
              { function: { arguments: '{}' } },
            ],
          },
        },
      ],
    };

    expect(extractToolCalls(body)).toEqual([{ arguments: '{"q":1}', name: 'search' }]);
  });

  it('returns an empty list when there are none', () => {
    expect(extractToolCalls({ choices: [{ message: { content: 'x' } }] })).toEqual([]);
  });
});
