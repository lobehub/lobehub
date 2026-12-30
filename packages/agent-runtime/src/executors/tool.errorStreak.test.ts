import type { ChatToolPayload, ToolRepeatSignal } from '@lobechat/types';
import type { Mock, vi } from 'vitest';
import { beforeEach, describe, expect, it } from 'vitest';

import type { AgentRuntimeHost, LLMAttemptOutput } from '../transport';
import type { AgentState } from '../types';
import {
  TOOL_ERROR_FEEDBACK_LIMIT,
  TOOL_ERROR_STOP_LIMIT,
  TOOL_NOOP_FEEDBACK_LIMIT,
  TOOL_NOOP_STOP_LIMIT,
  TOOL_VARYING_ERROR_FEEDBACK_LIMIT,
} from '../utils/toolErrorStreak';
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
    const { newState } = await finalizeCallLlmTurn({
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

  it('adds feedback at 5 varying errors and stops at 20 uninterrupted varying errors', async () => {
    let state = createState();
    let turns = 0;
    let answer: unknown;
    for (; turns < 30; turns++) {
      const tool = call('fill', { turn: turns });
      const asked = await ask(state, [tool]);
      state = asked.state;
      answer = asked.answer;
      if (asked.stopped) break;
      state = await run(
        state,
        tool,
        `distinct failure reason ${String.fromCharCode(65 + (turns % 26))} ${turns}`,
      );
    }

    const contents = savedContents();
    expect(contents[TOOL_VARYING_ERROR_FEEDBACK_LIMIT - 2]).not.toContain('[Repeated failure]');
    expect(contents[TOOL_VARYING_ERROR_FEEDBACK_LIMIT - 1]).toContain(
      `[Repeated failure] fill has now failed ${TOOL_VARYING_ERROR_FEEDBACK_LIMIT} times in a row across different errors.`,
    );
    expect(turns).toBe(TOOL_ERROR_STOP_LIMIT);
    expect(answer).toBe(`Stopped after fill failed ${TOOL_ERROR_STOP_LIMIT} times in a row.`);
  });

  it('notes repeated noop signals at 3, persists on resultPersisted rows, and stops at 6', async () => {
    const noopSignal: ToolRepeatSignal = {
      effect: 'noop',
      hint: 'Board already matches target state.',
    };
    let state = createState();
    let turns = 0;
    let answer: unknown;

    for (; turns < 10; turns++) {
      const tool = call('updateBoard', { revision: turns + 1 });
      const asked = await ask(state, [tool]);
      state = asked.state;
      answer = asked.answer;
      if (asked.stopped) break;

      runTool.mockResolvedValueOnce({
        attempts: 1,
        result: {
          content: 'Changed: nothing.',
          repeatSignal: noopSignal,
          state: { revision: 1 },
          success: true,
        },
        resultPersisted: true,
        toolMessageId: `noop-row-${turns}`,
      });
      ({ newState: state } = await callTool(host)(
        { payload: { parentMessageId: 'assistant-1', toolCalling: tool }, type: 'call_tool' },
        state,
      ));
    }

    expect(turns).toBe(TOOL_NOOP_STOP_LIMIT);
    expect(answer).toBe(
      `Stopped after updateBoard succeeded ${TOOL_NOOP_STOP_LIMIT} times in a row without changing anything.`,
    );
    expect(updateToolMessage.mock.calls[TOOL_NOOP_FEEDBACK_LIMIT - 1]).toEqual([
      `noop-row-${TOOL_NOOP_FEEDBACK_LIMIT - 1}`,
      expect.objectContaining({
        content: expect.stringContaining('[Repeated no-op] updateBoard has now succeeded 3 times'),
        pluginState: expect.objectContaining({
          _repeatSignal: noopSignal,
          revision: 1,
        }),
      }),
    ]);
  });

  it('does not reset uninterrupted streaks on stale cached reads or noops, but resets on novel progress', async () => {
    let state = createState();
    // Seed a cached read so subsequent identical reads are recognized as stale.
    const readTool = call('read', { path: 'same.md' });
    const askedSeed = await ask(state, [readTool]);
    state = await run(askedSeed.state, readTool, 'same file body', true);
    // Ingest the seed result into staleResults via next ask.
    const askedAfterSeed = await ask(state, [call('fill', { attempt: 0 })]);
    state = await run(askedAfterSeed.state, call('fill', { attempt: 0 }), FILL_ERROR);

    // Interleave stale identical reads and noop calls with failing fill calls: uninterrupted keeps rising.
    for (let i = 1; i < TOOL_ERROR_STOP_LIMIT; i++) {
      const staleRead = call('read', { path: 'same.md' });
      state = await run(state, staleRead, 'same file body', true);

      runTool.mockResolvedValueOnce({
        attempts: 1,
        result: {
          content: 'Already active',
          repeatSignal: { effect: 'noop' },
          state: {},
          success: true,
        },
      });
      ({ newState: state } = await callTool(host)(
        {
          payload: { parentMessageId: 'assistant-1', toolCalling: call('activate') },
          type: 'call_tool',
        },
        state,
      ));

      state = await run(state, call('fill', { attempt: i }), FILL_ERROR);
    }

    expect((await ask(state, [call('fill')])).stopped).toBe(true);

    // Now a genuinely novel read resets uninterrupted so fill is no longer stopped.
    state = await run(state, call('read', { path: 'new.md' }), 'brand new content', true);
    expect((await ask(state, [call('fill')])).stopped).toBe(false);
  });
});
