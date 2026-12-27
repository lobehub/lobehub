import { describe, expect, it } from 'vitest';

import type { HeterogeneousAgentEvent } from '../../types';
import { AcpSessionAdapter } from './adapter';
import { buildAcpFailureDetails } from './agentSession';
import { AcpRpcResponseError } from './stdioClient';

const dataFor = (events: HeterogeneousAgentEvent[], type: HeterogeneousAgentEvent['type']) =>
  events.filter((event) => event.type === type).map((event) => event.data);

describe('AcpSessionAdapter step boundaries and terminal tool_call handling', () => {
  it('completes a tool immediately when tool_call arrives with a terminal status', () => {
    const adapter = new AcpSessionAdapter({ eventPrefix: 'antigravity', provider: 'antigravity' });
    adapter.adapt({ sessionId: 'agy-1', type: 'antigravity_session' });

    const callEvents = adapter.adapt({
      content: [{ content: { text: 'file contents', type: 'text' }, type: 'content' }],
      name: 'read_file',
      rawInput: { Path: 'a.ts' },
      sessionUpdate: 'tool_call',
      status: 'completed',
      toolCallId: 'call-1',
    });
    const replyEvents = adapter.adapt({
      content: { text: 'All done', type: 'text' },
      sessionUpdate: 'agent_message_chunk',
    });
    const endEvents = adapter.adapt({
      stopReason: 'end_turn',
      type: 'antigravity_prompt_completed',
    });

    expect(dataFor(callEvents, 'tool_start')).toHaveLength(1);
    expect(dataFor(callEvents, 'tool_result')).toEqual([
      { content: 'file contents', isError: false, toolCallId: 'call-1' },
    ]);
    expect(dataFor(callEvents, 'tool_end')).toEqual([{ isSuccess: true, toolCallId: 'call-1' }]);
    expect(replyEvents).toEqual([
      expect.objectContaining({ stepIndex: 0, type: 'stream_end' }),
      expect.objectContaining({
        data: { newStep: true, provider: 'antigravity', sessionId: 'agy-1' },
        stepIndex: 1,
        type: 'stream_start',
      }),
      expect.objectContaining({
        data: { chunkType: 'text', content: 'All done' },
        stepIndex: 1,
        type: 'stream_chunk',
      }),
    ]);
    // No orphaned tool_end(isSuccess: false) on completion.
    expect(dataFor(endEvents, 'tool_end')).toEqual([]);
  });

  it('opens a new step for model text/thought even when an earlier tool call never finished', () => {
    const adapter = new AcpSessionAdapter({ eventPrefix: 'antigravity', provider: 'antigravity' });
    adapter.adapt({ sessionId: 'agy-2', type: 'antigravity_session' });

    // Step 0: call-orphan never receives a terminal tool_call_update.
    adapter.adapt({
      name: 'read_file',
      rawInput: { Path: 'TimelineDetail.tsx' },
      sessionUpdate: 'tool_call',
      status: 'in_progress',
      toolCallId: 'call-orphan',
    });
    adapter.adapt({
      name: 'edit_file',
      rawInput: { Path: 'TimelineView.tsx' },
      sessionUpdate: 'tool_call',
      status: 'in_progress',
      toolCallId: 'call-2',
    });
    adapter.adapt({
      output: 'edited',
      sessionUpdate: 'tool_call_update',
      status: 'completed',
      toolCallId: 'call-2',
    });

    // Step 1: thought + tool call — must open a new step and not be poisoned by call-orphan.
    const step1Thought = adapter.adapt({
      content: { text: 'Checking next file', type: 'text' },
      sessionUpdate: 'agent_thought_chunk',
    });
    expect(step1Thought).toEqual([
      expect.objectContaining({ stepIndex: 0, type: 'stream_end' }),
      expect.objectContaining({
        data: { newStep: true, provider: 'antigravity', sessionId: 'agy-2' },
        stepIndex: 1,
        type: 'stream_start',
      }),
      expect.objectContaining({
        data: { chunkType: 'reasoning', reasoning: 'Checking next file' },
        stepIndex: 1,
        type: 'stream_chunk',
      }),
    ]);

    adapter.adapt({
      name: 'run_command',
      rawInput: { CommandLine: 'pnpm build' },
      sessionUpdate: 'tool_call',
      status: 'in_progress',
      toolCallId: 'call-3',
    });
    adapter.adapt({
      output: 'ok',
      sessionUpdate: 'tool_call_update',
      status: 'completed',
      toolCallId: 'call-3',
    });

    // Step 2: final reply must open its own clean step without tools.
    const finalReply = adapter.adapt({
      content: { text: 'Published preview link', type: 'text' },
      sessionUpdate: 'agent_message_chunk',
    });
    expect(finalReply).toEqual([
      expect.objectContaining({ stepIndex: 1, type: 'stream_end' }),
      expect.objectContaining({
        data: { newStep: true, provider: 'antigravity', sessionId: 'agy-2' },
        stepIndex: 2,
        type: 'stream_start',
      }),
      expect.objectContaining({
        data: { chunkType: 'text', content: 'Published preview link' },
        stepIndex: 2,
        type: 'stream_chunk',
      }),
    ]);

    // Turn completion still settles the orphaned tool call.
    const endEvents = adapter.adapt({
      stopReason: 'end_turn',
      type: 'antigravity_prompt_completed',
    });
    expect(dataFor(endEvents, 'tool_end')).toEqual([
      { isSuccess: false, toolCallId: 'call-orphan' },
    ]);
  });

  it('does not split the current text step when a previous step tool completes late', () => {
    const adapter = new AcpSessionAdapter({ eventPrefix: 'antigravity', provider: 'antigravity' });
    adapter.adapt({ sessionId: 'agy-3', type: 'antigravity_session' });

    adapter.adapt({
      name: 'run_command',
      rawInput: { CommandLine: 'slow-bg-task' },
      sessionUpdate: 'tool_call',
      status: 'in_progress',
      toolCallId: 'call-bg',
    });

    const firstChunk = adapter.adapt({
      content: { text: 'Hello ', type: 'text' },
      sessionUpdate: 'agent_message_chunk',
    });
    expect(firstChunk.find((event) => event.type === 'stream_start')?.stepIndex).toBe(1);

    // Late completion for call-bg arrives mid-reply.
    const lateComplete = adapter.adapt({
      output: 'bg finished',
      sessionUpdate: 'tool_call_update',
      status: 'completed',
      toolCallId: 'call-bg',
    });
    expect(dataFor(lateComplete, 'tool_result')).toEqual([
      { content: 'bg finished', isError: false, toolCallId: 'call-bg' },
    ]);
    expect(dataFor(lateComplete, 'tool_end')).toEqual([{ isSuccess: true, toolCallId: 'call-bg' }]);

    // Next text chunk must stay in step 1 rather than splitting into step 2.
    const secondChunk = adapter.adapt({
      content: { text: 'world!', type: 'text' },
      sessionUpdate: 'agent_message_chunk',
    });
    expect(secondChunk).toEqual([
      expect.objectContaining({
        data: { chunkType: 'text', content: 'world!' },
        stepIndex: 1,
        type: 'stream_chunk',
      }),
    ]);
  });
});

describe('AcpSessionAdapter failures', () => {
  const failWith = (error: Error, provider = 'droid') =>
    dataFor(
      new AcpSessionAdapter({ provider }).adapt({
        details: buildAcpFailureDetails(error),
        message: error.message,
        type: `${provider}_error`,
      }),
      'error',
    )[0];

  it.each(['antigravity', 'copilot', 'cursor', 'devin', 'droid', 'trae'])(
    'turns the ACP "Authentication required" refusal of %s into its sign-in guide',
    (provider) => {
      const error = new AcpRpcResponseError('session/new', {
        code: -32_000,
        message: 'Authentication required',
      });
      expect(failWith(error, provider)).toMatchObject({
        agentType: provider,
        code: 'auth_required',
        details: { kind: 'auth_required', method: 'session/new' },
        message: expect.stringContaining('could not authenticate'),
        stderr: 'ACP request failed (session/new): Authentication required',
      });
    },
  );

  // Agents reuse -32000 for failures that signing in does not fix.
  it.each(['cannot create session', 'Individual quota reached. Resets in 28m39s.'])(
    'keeps another -32000 failure as it came: %s',
    (message) => {
      const data = failWith(new AcpRpcResponseError('session/new', { code: -32_000, message }));
      expect(data).toMatchObject({
        details: { method: 'session/new' },
        message: expect.any(String),
      });
      expect(data).not.toHaveProperty('code');
      expect(data.details).not.toHaveProperty('kind');
    },
  );
});
