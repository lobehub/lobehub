import type { ChatToolPayload } from '@lobechat/types';
import type { Mock, vi } from 'vitest';
import { beforeEach, describe, expect, it } from 'vitest';

import type { AgentRuntimeHost, LLMAttemptOutput } from '../transport';
import type { AgentState, GeneralAgentCallLLMResultPayload } from '../types';
import { TOOL_ERROR_FEEDBACK_LIMIT, TOOL_ERROR_STOP_LIMIT } from '../utils/toolErrorStreak';
import { finalizeCallLlmTurn } from './callLlmFinalizer';
import { callTool, callToolsBatch } from './tool';
import { createState, createToolExecutorFixture } from './tool.testUtils';

const FILL_ERROR = 'oldText only works on a code editor ref';

let seq = 0;
const call = (apiName: string, args: object = {}): ChatToolPayload => ({
  apiName,
  arguments: JSON.stringify(args),
  id: `call-${seq++}`,
  identifier: 'lobe-browser',
  type: 'builtin',
});

describe('repeated tool errors', () => {
  let createToolMessage: Mock;
  let runTool: Mock;
  let updateToolMessage: ReturnType<typeof vi.fn>;
  let host: AgentRuntimeHost;

  beforeEach(() => {
    ({ createToolMessage, host, runTool, updateToolMessage } = createToolExecutorFixture());
  });

  const settleWith = (content: string, success = false) =>
    runTool.mockResolvedValueOnce({
      attempts: 1,
      result: { content, error: success ? undefined : { message: content }, state: {}, success },
    });

  const run = async (
    state: AgentState,
    tool: ChatToolPayload,
    content: string,
    success = false,
  ) => {
    settleWith(content, success);
    const { newState } = await callTool(host)(
      { payload: { parentMessageId: 'assistant-1', toolCalling: tool }, type: 'call_tool' },
      state,
    );
    return newState;
  };

  const savedContents = () => createToolMessage.mock.calls.map(([params]) => params.content);

  /** One LLM turn asking for `toolsCalling`; reports whether the guard cut it short. */
  const ask = async (state: AgentState, toolsCalling: ChatToolPayload[]) => {
    const { newState, nextContext } = await finalizeCallLlmTurn({
      assistantMessageId: 'assistant-1',
      events: [],
      host,
      model: 'model',
      output: {
        content: '',
        contentParts: [],
        imageList: [],
        reasoningParts: [],
        thinkingContent: '',
        toolCalls: [],
        toolsCalling,
      } as unknown as LLMAttemptOutput,
      provider: 'provider',
      shouldReplayAssistantReasoning: false,
      state,
    });
    return {
      answer: newState.messages.findLast((message) => message.role === 'assistant')?.content,
      nextContext,
      state: newState,
      stopped: newState.toolCallRepeatGuard?.stoppedByRepeatLimit === true,
    };
  };

  // Production: 71 `fill` calls in one reply, each with other arguments, all
  // refused with the same error. Both argument-keyed guards let them through.
  it('tells the model on the third same error although the arguments change', async () => {
    let state = createState();
    for (let turn = 0; turn < TOOL_ERROR_FEEDBACK_LIMIT; turn++) {
      state = await run(state, call('fill', { oldText: `v${turn}`, ref: 'e1' }), FILL_ERROR);
    }

    const [first, second, third] = savedContents();
    expect(first).toBe(FILL_ERROR);
    expect(second).toBe(FILL_ERROR);
    expect(third).toContain(FILL_ERROR);
    expect(third).toContain('[Repeated failure] fill has now failed 3 times in a row');
    // The model reads the same text the row was saved with.
    expect(state.messages.at(-1)?.content).toBe(third);
  });

  it('keeps counting through other calls, and ignores numbers in the error', async () => {
    let state = createState();
    for (const version of [3097, 3100, 3103]) {
      state = await run(state, call('snapshot'), `page ${version}`, true);
      state = await run(state, call('fill'), `The skill changed since version ${version}`);
    }

    expect(savedContents().at(-1)).toContain('failed 3 times in a row');
  });

  it('starts over after a success or a different error', async () => {
    let state = createState();
    state = await run(state, call('fill'), FILL_ERROR);
    state = await run(state, call('fill'), FILL_ERROR);
    state = await run(state, call('fill'), 'Filled e1', true);
    expect(state.toolCallRepeatGuard?.errorStreaks).toBeUndefined();
    state = await run(state, call('fill'), FILL_ERROR);
    state = await run(state, call('fill'), 'element is gone');
    state = await run(state, call('fill'), FILL_ERROR);
    state = await run(state, call('fill'), FILL_ERROR);

    expect(savedContents().join('\n')).not.toContain('[Repeated failure]');
  });

  it('counts one turn once, however many parallel calls failed in it', async () => {
    const batch = (state: AgentState, tools: ChatToolPayload[]) => {
      for (const _ of tools) settleWith(FILL_ERROR);
      return callToolsBatch(host)(
        {
          payload: { parentMessageId: 'assistant-1', toolsCalling: tools },
          type: 'call_tools_batch',
        },
        state,
      );
    };

    const first = await batch(createState(), [call('fill'), call('fill'), call('fill')]);
    const second = await batch(first.newState, [call('fill'), call('fill')]);
    expect(savedContents().join('\n')).not.toContain('[Repeated failure]');

    await batch(second.newState, [call('fill'), call('fill')]);
    expect(savedContents().slice(-2)).toEqual([
      expect.stringContaining('failed 3 times in a row'),
      expect.stringContaining('failed 3 times in a row'),
    ]);
  });

  it('does not count a call the user or a policy refused', async () => {
    let state = createState();
    for (let turn = 0; turn < 4; turn++) {
      runTool.mockResolvedValueOnce({
        attempts: 0,
        result: { content: 'refused', state: { type: 'blocked' }, success: false },
      });
      ({ newState: state } = await callTool(host)(
        {
          payload: { parentMessageId: 'assistant-1', toolCalling: call('fill') },
          type: 'call_tool',
        },
        state,
      ));
    }

    expect(state.toolCallRepeatGuard?.errorStreaks).toBeUndefined();
    expect(savedContents().at(-1)).toBe('refused');
  });

  it('adds the feedback to a row the transport had already saved', async () => {
    let state = createState();
    for (let turn = 0; turn < TOOL_ERROR_FEEDBACK_LIMIT; turn++) {
      runTool.mockResolvedValueOnce({
        attempts: 1,
        result: { content: FILL_ERROR, error: { message: FILL_ERROR }, success: false },
        resultPersisted: true,
        toolMessageId: `row-${turn}`,
      });
      ({ newState: state } = await callTool(host)(
        {
          payload: { parentMessageId: 'assistant-1', toolCalling: call('fill') },
          type: 'call_tool',
        },
        state,
      ));
    }

    expect(updateToolMessage.mock.calls[1]).toEqual([
      'row-1',
      { metadata: expect.objectContaining({ toolResultSuccess: false }) },
    ]);
    expect(updateToolMessage.mock.calls[2]).toEqual([
      'row-2',
      expect.objectContaining({ content: expect.stringContaining('[Repeated failure]') }),
    ]);
  });

  it('stops a run that keeps failing the same way with nothing else working', async () => {
    let state = createState();
    let turns = 0;
    let answer: unknown;
    for (; turns < 80; turns++) {
      const tool = call('fill', { oldText: `v${turns}` });
      const asked = await ask(state, [tool]);
      state = asked.state;
      answer = asked.answer;
      if (asked.stopped) break;
      state = await run(state, tool, FILL_ERROR);
    }

    expect(turns).toBe(TOOL_ERROR_STOP_LIMIT);
    expect(answer).toBe('Stopped after fill failed 20 times in a row with the same error.');
  });

  it('never stops a run whose other calls work in between', async () => {
    let state = createState();
    for (let turn = 0; turn < 60; turn++) {
      const failing = call('fill', { oldText: `v${turn}` });
      const asked = await ask(state, [failing]);
      expect(asked.stopped).toBe(false);
      state = await run(asked.state, failing, FILL_ERROR);

      const working = call('snapshot', { turn });
      const next = await ask(state, [working]);
      expect(next.stopped).toBe(false);
      state = await run(next.state, working, `page ${turn}`, true);
    }
  });

  it('lets a turn through that also tries another tool', async () => {
    let state = createState();
    for (let turn = 0; turn < TOOL_ERROR_STOP_LIMIT; turn++) {
      state = await run(state, call('fill', { turn }), FILL_ERROR);
    }

    expect((await ask(state, [call('fill'), call('click')])).stopped).toBe(false);
    expect((await ask(state, [call('fill')])).stopped).toBe(true);
  });

  // Production: a post to another Channel was refused 20 times in a row for sending `progress`
  // next to `channelId`, while the model only reworded `content`.
  describe('arguments a tool refuses together', () => {
    const refused = {
      content: 'Leave progress out',
      error: { conflictingArguments: ['progress', 'channelId'], message: 'Leave progress out' },
      success: false,
    };
    const post = (args: object) => call('postMessage', args);
    const rejected = (
      nextContext: Awaited<ReturnType<typeof finalizeCallLlmTurn>>['nextContext'],
    ) => (nextContext?.payload as GeneralAgentCallLLMResultPayload).overBudgetToolCalls;

    const refuse = async (state: AgentState, tool: ChatToolPayload, batch = false) => {
      runTool.mockResolvedValueOnce({ attempts: 1, result: refused });
      if (!batch)
        return (
          await callTool(host)(
            { payload: { parentMessageId: 'assistant-1', toolCalling: tool }, type: 'call_tool' },
            state,
          )
        ).newState;
      runTool.mockResolvedValueOnce({ attempts: 1, result: { content: 'page', success: true } });
      return (
        await callToolsBatch(host)(
          {
            payload: { parentMessageId: 'assistant-1', toolsCalling: [tool, call('snapshot')] },
            type: 'call_tools_batch',
          },
          state,
        )
      ).newState;
    };

    it.each([false, true])('runs the combination once only (in a batch: %s)', async (batch) => {
      const state = await refuse(
        createState(),
        post({ channelId: 'chn', content: 'a', progress: 'update' }),
        batch,
      );

      const again = post({ channelId: 'chn', content: 'b', progress: 'action' });
      const asked = await ask(state, [again]);
      expect(asked.stopped).toBe(false);
      expect(rejected(asked.nextContext)).toEqual([
        { conflict: ['progress', 'channelId'], id: again.id, limit: 0 },
      ]);
      expect(asked.state.toolCallRepeatGuard?.pendingCallIds).toBeUndefined();
    });

    it('runs the call once one of the arguments is left out', async () => {
      const state = await refuse(
        createState(),
        post({ channelId: 'chn', content: 'a', progress: 'update' }),
      );

      for (const args of [
        { channelId: 'chn', content: 'a' },
        { channelId: 'chn', content: 'a', progress: null },
        { channelId: '', content: 'a', progress: 'update' },
      ])
        expect(rejected((await ask(state, [post(args)])).nextContext)).toBeUndefined();
    });

    it('stops the run once the model ignored that twice', async () => {
      const args = { channelId: 'chn', progress: 'update' };
      let state = await refuse(createState(), post({ ...args, content: 'first' }));
      const turns = [];
      for (const content of ['second', 'third', 'fourth']) {
        const asked = await ask(state, [post({ ...args, content })]);
        ({ state } = asked);
        turns.push([asked.stopped, asked.answer]);
      }

      expect(turns).toEqual([
        [false, ''],
        [false, ''],
        [
          true,
          'Stopped after postMessage kept being called with progress and channelId together, which it refuses.',
        ],
      ]);
      expect(runTool).toHaveBeenCalledTimes(1);
    });
  });
});
