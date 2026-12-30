import type { ChatToolPayload } from '@lobechat/types';
import type { Mock, vi } from 'vitest';
import { beforeEach, describe, expect, it } from 'vitest';

import type { AgentRuntimeHost, LLMAttemptOutput } from '../transport';
import type { AgentState } from '../types';
import { hashCallSignature, hashResultContent } from '../utils/toolCallRepeatGuard';
import {
  detectToolNoopReason,
  normalizeToolError,
  refreshRepeatGuardAfterCompaction,
  TOOL_ANY_ERROR_FEEDBACK_LIMIT,
  TOOL_ERROR_FEEDBACK_LIMIT,
  TOOL_ERROR_STOP_LIMIT,
  TOOL_NOOP_FEEDBACK_LIMIT,
  TOOL_NOOP_STOP_LIMIT,
  updateToolErrorStreaks,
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

  it('stops a failing write loop interleaved with unchanged reads returning the exact same file', async () => {
    let state = createState();
    let stoppedState: AgentState | undefined;
    let turns = 0;

    for (; turns < 40; turns++) {
      const edit = call('editFile', { old_string: `bad-${turns}`, path: 'app.ts' });
      const askedEdit = await ask(state, [edit]);
      state = askedEdit.state;
      if (askedEdit.stopped) {
        stoppedState = state;
        break;
      }
      state = await run(state, edit, '0 matches found in app.ts');

      // Interleaved read returns the exact same unchanged file every turn.
      const read = call('readFile', { path: 'app.ts' });
      const askedRead = await ask(state, [read]);
      state = askedRead.state;
      state = await run(state, read, 'export const version = 1;', true);
    }

    expect(stoppedState).toBeDefined();
    expect(turns).toBeLessThanOrEqual(TOOL_ERROR_STOP_LIMIT + 2);
    expect(stoppedState?.toolCallRepeatGuard).toMatchObject({
      stoppedByRepeatLimit: true,
      stoppedTool: 'lobe-browser/editFile',
      stopTrigger: 'error_streak',
    });
  });

  it('gives soft guidance and eventually stops when one API fails consecutively with varying errors', async () => {
    let state = createState();
    const errors = ['old_string not found', 'multiple matches in file', 'invalid patch hunk'];

    for (let turn = 0; turn < TOOL_ANY_ERROR_FEEDBACK_LIMIT; turn++) {
      state = await run(state, call('editFile', { turn }), errors[turn % errors.length]);
    }

    expect(savedContents().at(-1)).toContain('[Repeated failures]');
    expect(state.toolCallRepeatGuard?.pendingGuidance).toMatchObject({
      kind: 'error_streak',
      toolName: 'editFile',
    });

    for (let turn = TOOL_ANY_ERROR_FEEDBACK_LIMIT; turn < TOOL_ERROR_STOP_LIMIT; turn++) {
      state = await run(state, call('editFile', { turn }), errors[turn % errors.length]);
    }

    const asked = await ask(state, [call('editFile', { turn: 99 })]);
    expect(asked.stopped).toBe(true);
    expect(asked.answer).toBe(
      'Stopped after editFile failed 20 times in a row with no new progress.',
    );
    expect(asked.state.toolCallRepeatGuard).toMatchObject({
      stoppedByRepeatLimit: true,
      stoppedTool: 'lobe-browser/editFile',
      stopTrigger: 'error_streak',
    });
  });

  it('normalizes structured error codes, UUIDs, and ISO timestamps without collapsing distinct content', async () => {
    expect(
      normalizeToolError({
        content: 'Request 550e8400-e29b-41d4-a716-446655440000 failed at 2026-12-29T10:11:12.123Z',
        error: { code: 'NO_MEDIA_FILES' },
        success: false,
      }),
    ).toBe('NO_MEDIA_FILES: Request <id> failed at <ts>');

    // Generic error wrappers with different content stay distinct.
    expect(
      normalizeToolError({
        content: 'Connection refused',
        error: { type: 'PluginServerError' },
        success: false,
      }),
    ).not.toBe(
      normalizeToolError({
        content: 'Invalid JSON payload',
        error: { type: 'PluginServerError' },
        success: false,
      }),
    );

    expect(
      normalizeToolError({
        content: '',
        error: {
          message:
            'Target 550e8400-e29b-41d4-a716-446655440000 stale at 2026-12-29T10:11:12Z (line 42)',
        },
        success: false,
      }),
    ).toBe(
      normalizeToolError({
        content: '',
        error: {
          message:
            'Target 123e4567-e89b-12d3-a456-426614174000 stale at 2026-12-29T10:15:00Z (line 99)',
        },
        success: false,
      }),
    );

    let state = createState();
    for (let turn = 0; turn < TOOL_ERROR_FEEDBACK_LIMIT; turn++) {
      runTool.mockResolvedValueOnce({
        attempts: 1,
        result: {
          content: `No media files available (attempt ${turn})`,
          error: { code: 'NO_MEDIA_FILES' },
          state: {},
          success: false,
        },
      });
      ({ newState: state } = await callTool(host)(
        {
          payload: {
            parentMessageId: 'assistant-1',
            toolCalling: {
              apiName: 'analyzeMedia',
              arguments: JSON.stringify({ question: `variant ${turn}`, refs: ['f1'] }),
              id: `media-${turn}`,
              identifier: 'lobe-agent',
              type: 'builtin',
            },
          },
          type: 'call_tool',
        },
        state,
      ));
    }

    expect(savedContents().at(-1)).toContain(
      '[Repeated failure] analyzeMedia has now failed 3 times',
    );
    expect(state.toolCallRepeatGuard?.pendingGuidance).toMatchObject({
      kind: 'error_streak',
      toolName: 'analyzeMedia',
    });
  });

  it('catches explicit no-op activateTools loops even when arguments vary, and stops tightly', async () => {
    const activateCall = (identifiers: string[]): ChatToolPayload => ({
      apiName: 'activateTools',
      arguments: JSON.stringify({ identifiers }),
      id: `act-${seq++}`,
      identifier: 'lobe-activator',
      type: 'builtin',
    });

    let state = createState();
    let stoppedState: AgentState | undefined;
    let turns = 0;

    for (; turns < 20; turns++) {
      const identifiers =
        turns % 2 === 0 ? ['lobe-web-browsing'] : ['lobe-web-browsing', 'lobe-kb'];
      const tool = activateCall(identifiers);
      const asked = await ask(state, [tool]);
      state = asked.state;
      if (asked.stopped) {
        stoppedState = state;
        break;
      }

      runTool.mockResolvedValueOnce({
        attempts: 1,
        result: {
          content: `\nAlready active: ${identifiers.join(', ')}`,
          state: {
            activatedSkills: [],
            activatedTools: [],
            alreadyActive: identifiers,
            notAvailable: [],
            notFound: [],
          },
          success: true,
        },
      });
      ({ newState: state } = await callTool(host)(
        { payload: { parentMessageId: 'assistant-1', toolCalling: tool }, type: 'call_tool' },
        state,
      ));

      if (turns === TOOL_NOOP_FEEDBACK_LIMIT - 1) {
        expect(savedContents().at(-1)).toContain('[Repeated no-op] activateTools');
        expect(state.toolCallRepeatGuard?.pendingGuidance).toMatchObject({
          kind: 'noop_loop',
          toolName: 'activateTools',
        });
      }
    }

    expect(turns).toBe(TOOL_NOOP_STOP_LIMIT);
    expect(stoppedState?.toolCallRepeatGuard).toMatchObject({
      stoppedByRepeatLimit: true,
      stoppedTool: 'lobe-activator/activateTools',
      stopTrigger: 'noop_loop',
    });
    expect(stoppedState?.toolCallRepeatGuard?.softGuidanceCount).toBeGreaterThanOrEqual(1);
  });

  it('resets the no-op streak as soon as activateTools actually activates a new tool', async () => {
    const activateCall = (identifiers: string[]): ChatToolPayload => ({
      apiName: 'activateTools',
      arguments: JSON.stringify({ identifiers }),
      id: `act-${seq++}`,
      identifier: 'lobe-activator',
      type: 'builtin',
    });

    let state = createState();
    for (let turn = 0; turn < TOOL_NOOP_FEEDBACK_LIMIT; turn++) {
      runTool.mockResolvedValueOnce({
        attempts: 1,
        result: {
          content: '\nAlready active: lobe-web-browsing',
          state: { activatedSkills: [], activatedTools: [], alreadyActive: ['lobe-web-browsing'] },
          success: true,
        },
      });
      ({ newState: state } = await callTool(host)(
        {
          payload: {
            parentMessageId: 'assistant-1',
            toolCalling: activateCall(['lobe-web-browsing']),
          },
          type: 'call_tool',
        },
        state,
      ));
    }

    expect(state.toolCallRepeatGuard?.noopStreaks).toBeDefined();

    // Real activation clears the no-op streak and pending guidance cleanly.
    runTool.mockResolvedValueOnce({
      attempts: 1,
      result: {
        content: 'Successfully activated tools: lobe-artifacts.',
        state: {
          activatedSkills: [],
          activatedTools: [{ identifier: 'lobe-artifacts' }],
          alreadyActive: [],
        },
        success: true,
      },
    });
    ({ newState: state } = await callTool(host)(
      {
        payload: { parentMessageId: 'assistant-1', toolCalling: activateCall(['lobe-artifacts']) },
        type: 'call_tool',
      },
      state,
    ));

    expect(state.toolCallRepeatGuard?.noopStreaks).toBeUndefined();
    expect(state.toolCallRepeatGuard?.pendingGuidance).toBeUndefined();
    expect(state.toolCallRepeatGuard?.recentSuccessHashes).toBeUndefined();
  });

  it('catches updateArtboard no-op loops returning Changed: nothing.', async () => {
    const updateCall = (revision: number): ChatToolPayload => ({
      apiName: 'updateArtboard',
      arguments: JSON.stringify({ id: 'board-1', ops: [{ op: 'noop' }], revision }),
      id: `ab-${seq++}`,
      identifier: 'lobe-artboard',
      type: 'builtin',
    });

    let state = createState();
    for (let turn = 0; turn < TOOL_NOOP_STOP_LIMIT; turn++) {
      state = await run(
        state,
        updateCall(3),
        'Updated artboard board-1 · revision 3 · 1 frame. Changed: nothing.',
        true,
      );
    }

    expect(savedContents()[TOOL_NOOP_FEEDBACK_LIMIT - 1]).toContain(
      '[Repeated no-op] updateArtboard',
    );
    const asked = await ask(state, [updateCall(3)]);
    expect(asked.stopped).toBe(true);
    expect(asked.state.toolCallRepeatGuard?.stopTrigger).toBe('noop_loop');
  });

  it('preserves active error and no-op streaks through compaction with a post-compaction reminder', async () => {
    let state = createState();
    state = await run(state, call('fill', { v: 1 }), FILL_ERROR);
    state = await run(state, call('fill', { v: 2 }), FILL_ERROR);

    // Round-trip through JSON like Redis snapshot persistence + compaction refresh.
    const snapshot = JSON.stringify(state);
    const serialized = JSON.parse(snapshot) as AgentState;
    const afterCompaction = refreshRepeatGuardAfterCompaction(serialized.toolCallRepeatGuard);

    expect(afterCompaction?.errorStreaks).toEqual(serialized.toolCallRepeatGuard?.errorStreaks);
    expect(afterCompaction?.recentSuccessHashes).toBeUndefined();
    expect(afterCompaction?.pendingGuidance).toMatchObject({
      kind: 'compaction_memory',
      toolName: 'fill',
    });
    expect(afterCompaction?.pendingGuidance?.message).toContain('post-compaction reminder');
  });

  it('does not misclassify activateSkill on lobe-activator as an activateTools no-op', () => {
    expect(
      detectToolNoopReason(
        { apiName: 'activateSkill', identifier: 'lobe-activator' },
        { content: '\nAlready active: some-skill', success: true },
      ),
    ).toBeUndefined();
  });

  it('clears queued stale_result guidance when the tool immediately recovers with novel output, and keeps it when still unchanged', () => {
    const tool = call('readAttachment', { fileId: 'file_1', offset: 0 });
    const sig = hashCallSignature(tool);
    const staleHash = hashResultContent('same chunk', []);
    const staleGuard: AgentState['toolCallRepeatGuard'] = {
      counts: {},
      pendingGuidance: {
        kind: 'stale_result',
        message: '[Loop guard] readAttachment repeated.',
        toolName: 'readAttachment',
      },
      staleResults: {
        [sig]: { hash: staleHash, novel: 1, resultKey: 'msg-1', stale: 2 },
      },
    };

    // Unchanged output preserves the queued stale_result guidance for the next LLM step.
    const stillStale = updateToolErrorStreaks(staleGuard, [
      { outcome: { content: 'same chunk', success: true }, tool },
    ]);
    expect(stillStale?.pendingGuidance).toEqual(staleGuard.pendingGuidance);

    // Novel output immediately clears the stale_result guidance so no stale warning leaks.
    const recovered = updateToolErrorStreaks(staleGuard, [
      { outcome: { content: 'brand new updated content', success: true }, tool },
    ]);
    expect(recovered?.pendingGuidance).toBeUndefined();
  });

  it('allows a batch pairing a stuck error or no-op call with a reread whose cached result was compacted out of history, while still stopping when visible', async () => {
    const reread = call('read', { path: 'spec.md' });
    const rereadSig = hashCallSignature(reread);
    const rereadHash = hashResultContent('spec body', []);
    const visibleReadMessage = {
      content: 'spec body',
      id: 'tool-read-msg-1',
      plugin: reread,
      role: 'tool',
      tool_call_id: reread.id,
    };

    // 1. Stuck error streak + companion reread:
    const errorGuard: AgentState['toolCallRepeatGuard'] = {
      counts: {},
      errorStreaks: {
        '["lobe-browser","fill"]': {
          anyCount: TOOL_ERROR_STOP_LIMIT,
          anyUninterrupted: TOOL_ERROR_STOP_LIMIT,
          count: TOOL_ERROR_STOP_LIMIT,
          error: 'changed since version #',
          uninterrupted: TOOL_ERROR_STOP_LIMIT,
        },
      },
      novelResults: 1,
      staleResults: {
        [rereadSig]: { hash: rereadHash, novel: 1, resultKey: 'tool-read-msg-1', stale: 2 },
      },
    };
    const errorBatch = [call('fill', { v: 99 }), call('read', { path: 'spec.md' })];

    // When the cached read result is still visible in messages, the companion read is known stale -> stop.
    const stoppedWhileVisible = await ask(
      { ...createState(), messages: [visibleReadMessage], toolCallRepeatGuard: errorGuard },
      errorBatch,
    );
    expect(stoppedWhileVisible.stopped).toBe(true);
    expect(stoppedWhileVisible.state.toolCallRepeatGuard?.stopTrigger).toBe('error_streak');

    // After compaction removes the read row from messages, the reread is permitted to restore missing info.
    const allowedAfterCompaction = await ask(
      { ...createState(), messages: [], toolCallRepeatGuard: errorGuard },
      errorBatch,
    );
    expect(allowedAfterCompaction.stopped).toBe(false);
    expect(allowedAfterCompaction.state.toolCallRepeatGuard?.pendingCallIds).toEqual(
      errorBatch.map((item) => item.id),
    );

    // 2. Stuck no-op streak + companion reread:
    const noopGuard: AgentState['toolCallRepeatGuard'] = {
      counts: {},
      noopStreaks: {
        '["lobe-activator","activateTools"]': {
          count: TOOL_NOOP_STOP_LIMIT,
          reason: 'already_active',
          uninterrupted: TOOL_NOOP_STOP_LIMIT,
        },
      },
      novelResults: 1,
      staleResults: {
        [rereadSig]: { hash: rereadHash, novel: 1, resultKey: 'tool-read-msg-1', stale: 2 },
      },
    };
    const noopBatch = [
      { ...call('activateTools', { identifiers: ['a'] }), identifier: 'lobe-activator' },
      call('read', { path: 'spec.md' }),
    ];

    const noopStoppedVisible = await ask(
      { ...createState(), messages: [visibleReadMessage], toolCallRepeatGuard: noopGuard },
      noopBatch,
    );
    expect(noopStoppedVisible.stopped).toBe(true);
    expect(noopStoppedVisible.state.toolCallRepeatGuard?.stopTrigger).toBe('noop_loop');

    const noopAllowedAfterCompaction = await ask(
      { ...createState(), messages: [], toolCallRepeatGuard: noopGuard },
      noopBatch,
    );
    expect(noopAllowedAfterCompaction.stopped).toBe(false);
    expect(noopAllowedAfterCompaction.state.toolCallRepeatGuard?.pendingCallIds).toEqual(
      noopBatch.map((item) => item.id),
    );
  });

  it('allows single post-compaction rereads, guides at 3rd reread, and stops compaction thrashing at 5th', async () => {
    let state = createState();
    let msgId = 0;

    const activateCall = (step: number): ChatToolPayload => ({
      apiName: 'activateSkill',
      arguments: JSON.stringify({ name: 'video-maker' }),
      id: `act-${step}`,
      identifier: 'builtin-skills',
      type: 'builtin',
    });

    // Epoch 0: initial skill activation followed by another LLM turn before compaction
    // (mirrors real runs where pendingCallIds are folded into staleResults on the next LLM turn).
    let asked = await ask(state, [activateCall(0)]);
    expect(asked.stopped).toBe(false);
    expect(asked.state.toolCallRepeatGuard?.pendingGuidance).toBeUndefined();
    state = {
      ...asked.state,
      messages: [
        ...asked.state.messages,
        {
          content: '# Video Maker SOP',
          id: `m-${++msgId}`,
          plugin: activateCall(0),
          role: 'tool',
          tool_call_id: activateCall(0).id,
        } as any,
      ],
    };
    const epoch0Followup = call('readFile', { loc: [0, 20], path: 'src/init.js' });
    asked = await ask(state, [epoch0Followup]);
    state = asked.state;

    const guidances: Array<{ epoch: number; kind: string }> = [];
    let stoppedEpoch: number | undefined;

    for (let epoch = 1; epoch <= 5; epoch++) {
      // Simulate context compaction folding earlier tool rows away.
      state = {
        ...state,
        messages: [],
        toolCallRepeatGuard: refreshRepeatGuardAfterCompaction(state.toolCallRepeatGuard),
      };

      const reread = activateCall(epoch);
      const siblingRead = call('readFile', { loc: [0, 50 + epoch], path: 'src/ink.js' });
      asked = await ask(state, [reread, siblingRead]);

      if (asked.stopped) {
        stoppedEpoch = epoch;
        expect(asked.state.toolCallRepeatGuard?.stopTrigger).toBe('compaction_thrash');
        expect(asked.state.toolCallRepeatGuard?.stoppedTool).toBe('builtin-skills/activateSkill');
        break;
      }

      if (asked.state.toolCallRepeatGuard?.pendingGuidance) {
        guidances.push({ epoch, kind: asked.state.toolCallRepeatGuard.pendingGuidance.kind });
      }

      // Execute tool batch where sibling read produces novel output while activateSkill returns same content.
      const nextGuard = updateToolErrorStreaks(asked.state.toolCallRepeatGuard, [
        { outcome: { content: '# Video Maker SOP', success: true }, tool: reread },
        { outcome: { content: `ink lines epoch ${epoch}`, success: true }, tool: siblingRead },
      ]);

      // Compaction-thrash guidance must survive sibling novel reads so the next LLM turn sees it.
      if (epoch === 3 || epoch === 4) {
        expect(nextGuard?.pendingGuidance?.kind).toBe('compaction_thrash');
      }

      state = {
        ...asked.state,
        messages: [
          {
            content: '# Video Maker SOP',
            id: `m-${++msgId}`,
            plugin: reread,
            role: 'tool',
            tool_call_id: reread.id,
          } as any,
          {
            content: `ink lines epoch ${epoch}`,
            id: `m-${++msgId}`,
            plugin: siblingRead,
            role: 'tool',
            tool_call_id: siblingRead.id,
          } as any,
        ],
        toolCallRepeatGuard: nextGuard,
      };

      // Follow-up LLM turn within the same epoch folds the reread result into staleResults before next compaction.
      const followup = call('runCommand', { command: `echo epoch-${epoch}` });
      const askedFollowup = await ask(state, [followup]);
      expect(askedFollowup.stopped).toBe(false);
      state = askedFollowup.state;
    }

    // Rereads 1 and 2 stay silent; 3 and 4 surface soft guidance; 5 stops the thrashing loop.
    expect(guidances).toEqual([
      { epoch: 3, kind: 'compaction_thrash' },
      { epoch: 4, kind: 'compaction_thrash' },
    ]);
    expect(stoppedEpoch).toBe(5);
  });

  it('guides and stops repeated GUI argv coordinate clicks even with interleaved diagnostic probes', async () => {
    let state = createState();
    let msgId = 0;
    const guidanceTurns: number[] = [];
    let stoppedTurn: number | undefined;

    for (let turn = 1; turn <= 12; turn++) {
      const click: ChatToolPayload = {
        apiName: 'runCommand',
        arguments: JSON.stringify({
          argv: [
            'invoke',
            'input.clickPoint',
            String(128 + (turn % 8)),
            String(982 + (turn % 4)),
            '--target',
            'window:68916',
            '--button',
            'right',
          ],
          reasoning: `attempt ${turn}`,
        }),
        id: `click-${turn}`,
        identifier: 'lobe-computer-use',
        type: 'builtin',
      };

      const askedClick = await ask(state, [click]);
      if (askedClick.stopped) {
        stoppedTurn = turn;
        expect(askedClick.state.toolCallRepeatGuard?.stopTrigger).toBe('stale_result');
        break;
      }
      if (askedClick.state.toolCallRepeatGuard?.pendingGuidance?.kind === 'stale_result') {
        guidanceTurns.push(turn);
      }

      const clickResult = JSON.stringify({
        argv: JSON.parse(click.arguments).argv,
        exitCode: 0,
        output: {
          command_id: 'input.clickPoint',
          result: {
            requested_point: { x: 128 + (turn % 8), y: 982 + (turn % 4) },
            screen_point: { x: 128 + (turn % 8), y: 982 + (turn % 4) },
            window: { state: { is_focused: false, stack_index: 4 + (turn % 2) } },
          },
          run_id: `00000000-0000-4000-8000-${String(turn).padStart(12, '0')}`,
          status: 'completed',
        },
      });
      state = {
        ...askedClick.state,
        messages: [
          ...askedClick.state.messages,
          {
            content: clickResult,
            id: `m-${++msgId}`,
            plugin: click,
            role: 'tool',
            tool_call_id: click.id,
          } as any,
        ],
        toolCallRepeatGuard: updateToolErrorStreaks(askedClick.state.toolCallRepeatGuard, [
          { outcome: { content: clickResult, success: true }, tool: click },
        ]),
      };

      // Interleave a unique diagnostic shell probe that increments novelResults each turn.
      const probe: ChatToolPayload = {
        apiName: 'runCommand',
        arguments: JSON.stringify({ command: `check_menu.py --iter ${turn}` }),
        id: `probe-${turn}`,
        identifier: 'lobe-local-system',
        type: 'builtin',
      };
      const askedProbe = await ask(state, [probe]);
      const probeOut = `menu open: false (iter ${turn})`;
      state = {
        ...askedProbe.state,
        messages: [
          ...askedProbe.state.messages,
          {
            content: probeOut,
            id: `m-${++msgId}`,
            plugin: probe,
            role: 'tool',
            tool_call_id: probe.id,
          } as any,
        ],
        toolCallRepeatGuard: updateToolErrorStreaks(askedProbe.state.toolCallRepeatGuard, [
          { outcome: { content: probeOut, success: true }, tool: probe },
        ]),
      };
    }

    expect(guidanceTurns).toEqual([4, 7, 10]);
    expect(stoppedTurn).toBe(11);
  });

  it('guides and stops repeated optimistic-lock updateArtboard calls even when revision keeps bumping', async () => {
    let state = createState();
    let msgId = 0;
    const guidanceTurns: number[] = [];
    let stoppedTurn: number | undefined;

    for (let turn = 1; turn <= 12; turn++) {
      const update: ChatToolPayload = {
        apiName: 'updateArtboard',
        arguments: JSON.stringify({
          id: 'art_1',
          ops: [
            {
              id: 'b1',
              patch: { source: { kind: 'file', path: 'pages/layout.html' } },
              type: 'updateBoard',
            },
          ],
          revision: 5 + turn,
        }),
        id: `upd-${turn}`,
        identifier: 'builtin-artboard',
        type: 'builtin',
      };

      const asked = await ask(state, [update]);
      if (asked.stopped) {
        stoppedTurn = turn;
        expect(asked.state.toolCallRepeatGuard?.stopTrigger).toBe('stale_result');
        expect(asked.state.toolCallRepeatGuard?.stoppedTool).toBe(
          'builtin-artboard/updateArtboard',
        );
        break;
      }
      if (asked.state.toolCallRepeatGuard?.pendingGuidance?.kind === 'stale_result') {
        guidanceTurns.push(turn);
      }

      const content = `Updated artboard art_1 · revision ${6 + turn} · 1 groups · 1 boards. Changed: b1.`;
      state = {
        ...asked.state,
        messages: [
          ...asked.state.messages,
          {
            content,
            id: `m-${++msgId}`,
            plugin: update,
            role: 'tool',
            tool_call_id: update.id,
          } as any,
        ],
        toolCallRepeatGuard: updateToolErrorStreaks(asked.state.toolCallRepeatGuard, [
          { outcome: { content, success: true }, tool: update },
        ]),
      };
    }

    expect(guidanceTurns).toEqual([4, 7]);
    expect(stoppedTurn).toBe(9);
  });

  it('resets GUI sameCount when an interleaved screenshot returns a novel image', async () => {
    let state = createState();
    let msgId = 0;

    for (let turn = 1; turn <= 12; turn++) {
      const click: ChatToolPayload = {
        apiName: 'click',
        arguments: JSON.stringify({ x: 500, y: 700 }),
        id: `next-${turn}`,
        identifier: 'browser',
        type: 'builtin',
      };
      const askedClick = await ask(state, [click]);
      expect(askedClick.stopped).toBe(false);
      expect(askedClick.state.toolCallRepeatGuard?.pendingGuidance).toBeUndefined();
      state = {
        ...askedClick.state,
        messages: [
          ...askedClick.state.messages,
          {
            content: 'Clicked (500, 700)',
            id: `m-${++msgId}`,
            plugin: click,
            role: 'tool',
            tool_call_id: click.id,
          } as any,
        ],
      };

      const shot: ChatToolPayload = {
        apiName: 'screenshot',
        arguments: '{}',
        id: `shot-${turn}`,
        identifier: 'browser',
        type: 'builtin',
      };
      const askedShot = await ask(state, [shot]);
      expect(askedShot.stopped).toBe(false);
      state = {
        ...askedShot.state,
        messages: [
          ...askedShot.state.messages,
          {
            content: 'Screenshot captured',
            id: `m-${++msgId}`,
            plugin: shot,
            pluginState: {
              images: [{ mediaType: 'image/png', url: `data:image/png;base64,page-${turn}` }],
            },
            role: 'tool',
            tool_call_id: shot.id,
          } as any,
        ],
      };
    }
  });
});
