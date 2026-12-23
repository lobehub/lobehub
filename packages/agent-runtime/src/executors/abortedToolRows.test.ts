import { describe, expect, it, vi } from 'vitest';

import type { AgentRuntimeHost } from '../transport';
import {
  ABORTED_TOOL_CONTENT,
  publishPersistError,
  settleAbortedToolRows,
} from './abortedToolRows';
import { createState, createToolCall } from './tool.testUtils';

const createHost = (
  options: {
    existingRows?: Record<string, string>;
    operation?: Record<string, unknown>;
    withPublishError?: boolean;
  } = {},
) => {
  const publishError = vi.fn().mockResolvedValue(undefined);
  const publishEvent = vi.fn().mockResolvedValue(undefined);
  const createToolMessage = vi.fn().mockImplementation(async (params: any) => ({
    id: `created-${params.tool_call_id}`,
  }));
  const updateToolMessage = vi.fn().mockResolvedValue(undefined);
  const updateToolIntervention = vi.fn().mockResolvedValue(undefined);
  const findToolMessageIdByToolCallId = vi
    .fn()
    .mockImplementation(async (id: string) => options.existingRows?.[id]);

  const host = {
    operation: {
      agentId: 'agent-1',
      operationId: 'op-1',
      stepIndex: 3,
      topicId: 'topic-1',
      ...options.operation,
    },
    transports: {
      messages: {
        createToolMessage,
        findToolMessageIdByToolCallId,
        updateToolIntervention,
        updateToolMessage,
      },
      stream: {
        publishEvent,
        ...(options.withPublishError === false ? {} : { publishError }),
      },
    },
  } as unknown as AgentRuntimeHost;

  return {
    createToolMessage,
    findToolMessageIdByToolCallId,
    host,
    publishError,
    publishEvent,
    updateToolIntervention,
    updateToolMessage,
  };
};

describe('publishPersistError', () => {
  it('prefers stream.publishError with the raw error and phase', async () => {
    const { host, publishError, publishEvent } = createHost();
    const error = new Error('boom');

    await publishPersistError(host, error);

    expect(publishError).toHaveBeenCalledWith({
      error,
      phase: 'tool_message_persist',
      stepIndex: 3,
    });
    expect(publishEvent).not.toHaveBeenCalled();
  });

  it.each([
    ['errorType property', Object.assign(new Error('m'), { errorType: 'DbError' }), 'DbError'],
    ['numeric errorType', { errorType: 42, message: 'm' }, '42'],
    ['type property', { message: 'm', type: 'Conflict' }, 'Conflict'],
    ['Error name', new TypeError('m'), 'TypeError'],
  ])('falls back to an error event deriving errorType from %s', async (_, error, expected) => {
    const { host, publishEvent } = createHost({ withPublishError: false });

    await publishPersistError(host, error);

    expect(publishEvent).toHaveBeenCalledWith({
      data: { error: 'm', errorType: expected, phase: 'tool_message_persist' },
      stepIndex: 3,
      type: 'error',
    });
  });

  it.each([
    ['string error', 'plain failure', 'plain failure', undefined],
    ['object message', { message: 'obj msg' }, 'obj msg', undefined],
    [
      'empty Error message',
      Object.assign(new Error('x'), { message: '' }),
      'Unknown error',
      'Error',
    ],
    ['null', null, 'Unknown error', undefined],
    ['empty string', '', 'Unknown error', undefined],
    ['object without message', {}, 'Unknown error', undefined],
  ])('uses message fallbacks for %s', async (_, error, message, errorType) => {
    const { host, publishEvent } = createHost({ withPublishError: false });

    await publishPersistError(host, error);

    expect(publishEvent).toHaveBeenCalledWith({
      data: { error: message, errorType, phase: 'tool_message_persist' },
      stepIndex: 3,
      type: 'error',
    });
  });
});

describe('settleAbortedToolRows', () => {
  it('creates an aborted row for each unresolved call, in call order', async () => {
    const { createToolMessage, host, updateToolMessage } = createHost();
    const calls = [createToolCall('call-a'), createToolCall('call-b')];

    const result = await settleAbortedToolRows({
      host,
      parentMessageId: 'assistant-1',
      state: createState(),
      toolsCalling: calls,
    });

    expect(createToolMessage).toHaveBeenCalledTimes(2);
    expect(createToolMessage).toHaveBeenNthCalledWith(1, {
      agentId: 'agent-1',
      content: ABORTED_TOOL_CONTENT,
      groupId: undefined,
      parentId: 'assistant-1',
      plugin: calls[0],
      pluginIntervention: { status: 'aborted' },
      role: 'tool',
      threadId: 'thread-1',
      tool_call_id: 'call-a',
      topicId: 'topic-1',
    });
    expect(updateToolMessage).not.toHaveBeenCalled();
    expect(result.messageIds).toEqual({ 'call-a': 'created-call-a', 'call-b': 'created-call-b' });
    expect(result.messages).toEqual([
      { content: ABORTED_TOOL_CONTENT, id: 'created-call-a', role: 'tool', tool_call_id: 'call-a' },
      { content: ABORTED_TOOL_CONTENT, id: 'created-call-b', role: 'tool', tool_call_id: 'call-b' },
    ]);
  });

  it('updates an existing row found by tool_call_id instead of inserting a duplicate', async () => {
    const {
      createToolMessage,
      findToolMessageIdByToolCallId,
      host,
      updateToolIntervention,
      updateToolMessage,
    } = createHost({ existingRows: { 'call-a': 'row-a' } });

    const result = await settleAbortedToolRows({
      host,
      parentMessageId: 'assistant-1',
      state: createState(),
      toolsCalling: [createToolCall('call-a'), createToolCall('call-b')],
    });

    expect(findToolMessageIdByToolCallId).toHaveBeenCalledWith('call-a', 'assistant-1');
    expect(updateToolMessage).toHaveBeenCalledTimes(1);
    expect(updateToolMessage).toHaveBeenCalledWith('row-a', { content: ABORTED_TOOL_CONTENT });
    expect(updateToolIntervention).toHaveBeenCalledWith('row-a', { status: 'aborted' });
    expect(createToolMessage).toHaveBeenCalledTimes(1);
    expect(result.messageIds).toEqual({ 'call-a': 'row-a', 'call-b': 'created-call-b' });
  });

  it('prefers existingToolMessageIds without scanning for the row', async () => {
    const { findToolMessageIdByToolCallId, host, updateToolMessage, createToolMessage } =
      createHost();

    const result = await settleAbortedToolRows({
      existingToolMessageIds: { 'call-a': 'approval-row' },
      host,
      parentMessageId: 'approval-row',
      state: createState(),
      toolsCalling: [createToolCall('call-a')],
    });

    expect(findToolMessageIdByToolCallId).not.toHaveBeenCalled();
    expect(updateToolMessage).toHaveBeenCalledWith('approval-row', {
      content: ABORTED_TOOL_CONTENT,
    });
    expect(createToolMessage).not.toHaveBeenCalled();
    expect(result.messageIds).toEqual({ 'call-a': 'approval-row' });
  });

  it('falls back to state.origin ids when the operation carries none', async () => {
    const { createToolMessage, host } = createHost({
      operation: { agentId: undefined, topicId: undefined },
    });
    const state = createState({
      origin: { agentId: 'origin-agent', groupId: 'g-1', threadId: 't-1', topicId: 'origin-topic' },
    });

    await settleAbortedToolRows({
      host,
      parentMessageId: 'assistant-1',
      state,
      toolsCalling: [createToolCall('call-a')],
    });

    expect(createToolMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        agentId: 'origin-agent',
        groupId: 'g-1',
        threadId: 't-1',
        topicId: 'origin-topic',
      }),
    );
  });

  it('throws without touching storage when no agentId can be resolved', async () => {
    const { createToolMessage, host } = createHost({ operation: { agentId: undefined } });

    await expect(
      settleAbortedToolRows({
        host,
        parentMessageId: 'assistant-1',
        state: createState({ origin: undefined }),
        toolsCalling: [createToolCall('call-a')],
      }),
    ).rejects.toThrow('Missing agentId');
    expect(createToolMessage).not.toHaveBeenCalled();
  });

  it('returns empty results for no calls', async () => {
    const { host } = createHost();

    await expect(
      settleAbortedToolRows({
        host,
        parentMessageId: 'assistant-1',
        state: createState(),
        toolsCalling: [],
      }),
    ).resolves.toEqual({ messageIds: {}, messages: [] });
  });

  it('publishes and rethrows a create failure, stopping later calls', async () => {
    const { createToolMessage, host, publishError } = createHost();
    const failure = new Error('insert failed');
    createToolMessage.mockRejectedValueOnce(failure);

    await expect(
      settleAbortedToolRows({
        host,
        parentMessageId: 'assistant-1',
        state: createState(),
        toolsCalling: [createToolCall('call-a'), createToolCall('call-b')],
      }),
    ).rejects.toBe(failure);

    expect(publishError).toHaveBeenCalledWith({
      error: failure,
      phase: 'tool_message_persist',
      stepIndex: 3,
    });
    expect(createToolMessage).toHaveBeenCalledTimes(1);
  });

  it('publishes and rethrows an update failure on an existing row', async () => {
    const { host, publishEvent, updateToolIntervention } = createHost({
      existingRows: { 'call-a': 'row-a' },
      withPublishError: false,
    });
    updateToolIntervention.mockRejectedValueOnce(new TypeError('update failed'));

    await expect(
      settleAbortedToolRows({
        host,
        parentMessageId: 'assistant-1',
        state: createState(),
        toolsCalling: [createToolCall('call-a')],
      }),
    ).rejects.toThrow('update failed');

    expect(publishEvent).toHaveBeenCalledWith({
      data: { error: 'update failed', errorType: 'TypeError', phase: 'tool_message_persist' },
      stepIndex: 3,
      type: 'error',
    });
  });
});
