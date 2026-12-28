import type { AgentStreamEvent } from '@lobechat/agent-gateway-client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ChatStore } from '@/store/chat/store';
import { messageMapKey } from '@/store/chat/utils/messageMapKey';

import { createVisitorLoop } from './loopVisitor';

const context = { agentId: 'agent', agentShareId: 'share', topicId: 'topic' };
const event = (type: string, data: unknown): AgentStreamEvent =>
  ({
    data,
    operationId: 'op_1798459200000_agt_a_tpc_1_go_0123456789abcdef',
    stepIndex: 0,
    timestamp: 1,
    type,
  }) as AgentStreamEvent;
const updated = (status: string) =>
  event('loop_view', {
    baseRev: 1,
    entity: 'turn',
    entityVersion: 1,
    epoch: 1,
    eventId: status,
    generation: 1,
    kind: 'turn.updated',
    payload: { status },
    scope: 'visitor',
    turn: 'op_1798459200000_agt_a_tpc_1_go_0123456789abcdef',
    viewSeq: 1,
  });
const chunk = (textOffset: number, content: string) =>
  event('stream_chunk', { llmCallId: 'a1', chunkType: 'text', content, textOffset });

const refreshMessages = vi.fn();
const emit = vi.fn();
const onParked = vi.fn();
let dbMessagesMap: Record<string, unknown[]> = {};
const visitor = () =>
  createVisitorLoop(
    () =>
      ({
        dbMessagesMap,
        operations: { local: { context } },
        refreshMessages,
      }) as unknown as ChatStore,
    {
      localOperationId: 'local',
      operationId: 'op_1798459200000_agt_a_tpc_1_go_0123456789abcdef',
      topicId: 'topic',
    },
    emit,
    onParked,
  );

beforeEach(() => {
  vi.useFakeTimers();
  refreshMessages.mockReset().mockResolvedValue(undefined);
  emit.mockReset();
  onParked.mockReset();
  dbMessagesMap = {};
});
afterEach(() => vi.useRealTimers());

describe('a share visitor on a go-v1 run', () => {
  it('reads the transcript when the run changes, once per burst', () => {
    const accept = visitor();
    accept(event('loop_view', { kind: 'turn.updated', payload: { status: 'waiting' } }));
    expect(refreshMessages).toHaveBeenCalledExactlyOnceWith(context);

    accept(event('loop_view', { kind: 'turn.updated', payload: { status: 'running' } }));
    accept(event('loop_view', { kind: 'history.committed', payload: { historyRev: 2 } }));
    vi.advanceTimersByTime(1000);
    // The last change of a burst is never missed.
    expect(refreshMessages).toHaveBeenCalledTimes(2);
    expect(emit).not.toHaveBeenCalled();
  });

  it('streams the reply and drops what a replay repeats', () => {
    const accept = visitor();
    accept(event('stream_start', { assistantMessage: { id: 'm1' }, llmCallId: 'a1' }));
    accept(chunk(0, 'Hello'));
    accept(chunk(0, 'Hello'));
    accept(chunk(3, 'lo there'));
    expect(emit.mock.calls.map(([sent]) => sent.data.content)).toEqual([
      undefined,
      'Hello',
      ' there',
    ]);
  });

  it('skips text whose beginning it never received', () => {
    const accept = visitor();
    accept(event('stream_start', { assistantMessage: { id: 'm1' }, llmCallId: 'a1' }));
    accept(chunk(40, 'the middle'));
    expect(emit).toHaveBeenCalledTimes(1);
  });

  it('ends its stream when the run waits for the visitor, not when it waits for a tool', async () => {
    const key = messageMapKey(context);
    const card = (operationId: string) => ({
      pluginIntervention: { operationId, status: 'pending' },
    });
    const accept = visitor();
    accept(updated('waiting'));
    await vi.advanceTimersByTimeAsync(1000);
    expect(onParked).not.toHaveBeenCalled();

    dbMessagesMap = { [key]: [card('op_1798459200000_agt_a_tpc_other_go_0123456789abcdef')] };
    accept(updated('waiting'));
    await vi.advanceTimersByTimeAsync(1000);
    expect(onParked).not.toHaveBeenCalled();

    dbMessagesMap = { [key]: [card('op_1798459200000_agt_a_tpc_1_go_0123456789abcdef')] };
    accept(updated('running'));
    await vi.advanceTimersByTimeAsync(1000);
    expect(onParked).not.toHaveBeenCalled();
    accept(updated('waiting'));
    await vi.advanceTimersByTimeAsync(1000);
    expect(onParked).toHaveBeenCalled();
  });

  it('never runs a tool or a model for the owner', () => {
    const accept = visitor();
    accept(event('tool_execute', { toolCallId: 'c1' }));
    accept(event('llm_execute', { callId: 'c1' }));
    expect(emit).not.toHaveBeenCalled();
    expect(refreshMessages).not.toHaveBeenCalled();
  });

  it('passes the end of the run on', () => {
    visitor()(event('agent_runtime_end', { status: 'completed' }));
    expect(emit).toHaveBeenCalledTimes(1);
  });
});
