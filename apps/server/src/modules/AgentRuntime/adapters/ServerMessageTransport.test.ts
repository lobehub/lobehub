import type { CreateMessageParams } from '@lobechat/types';
import { describe, expect, it, vi } from 'vitest';

import type { MessageModel } from '@/database/models/message';

import { RUNTIME_HISTORY_WINDOW } from '../historyWindow';
import { ServerMessageTransport } from './ServerMessageTransport';

const params: CreateMessageParams = {
  agentId: 'agent-1',
  content: '',
  parentId: 'parent-1',
  role: 'assistant',
  topicId: 'topic-1',
};

const createUniqueViolation = (constraint: string) => {
  const error = new Error('Failed query: insert into messages');
  error.cause = {
    code: '23505',
    constraint,
    message: 'duplicate key',
    severity: 'ERROR',
  };
  return error;
};

describe('ServerMessageTransport', () => {
  it('does not restore private history during an isolated executor re-read', async () => {
    const query = vi.fn().mockResolvedValue([
      { content: 'hello', id: 'user', imageList: [{ url: 'owner-file' }], role: 'user' },
      { content: 'old output', id: 'tool', role: 'tool' },
    ]);
    const transport = new ServerMessageTransport({ query } as unknown as MessageModel, {
      isolatedOperationId: 'current',
      postProcessUrl: vi.fn(),
    });

    const messages = await transport.query({ topicId: 'topic' }, { resolveAssetUrls: true });
    expect(messages).toEqual([{ content: 'hello', id: 'user', role: 'user' }]);
    expect(query.mock.calls[0][1].postProcessUrl).toBeUndefined();
  });

  it('persists the server origin alongside the shared intervention identity', async () => {
    const create = vi.fn().mockResolvedValue({ id: 'tool-1' });
    const transport = new ServerMessageTransport({ create } as unknown as MessageModel);
    await transport.createToolMessage({
      ...params,
      role: 'tool',
      pluginIntervention: {
        batchId: 'op:1:assistant',
        operationId: 'op',
        status: 'pending',
      },
    });
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        pluginIntervention: {
          batchId: 'op:1:assistant',
          operationId: 'op',
          runtimeType: 'server',
          status: 'pending',
        },
      }),
    );
  });

  it('keeps the complete Work intent readable while excluding it from runtime message queries', async () => {
    const intent = {
      type: 'skill' as const,
      provider: 'example',
      toolName: 'create',
      data: { body: 'raw payload' },
    };
    const row = {
      id: 'tool-1',
      role: 'tool',
      content: 'truncated',
      metadata: { operationId: 'op', toolWorkRegistration: intent },
    };
    const model = {
      query: vi.fn().mockResolvedValue([row]),
      findById: vi.fn().mockResolvedValue(row),
      findMessagePlugin: vi.fn().mockResolvedValue({ toolCallId: 'call-1' }),
    } as unknown as MessageModel;
    const transport = new ServerMessageTransport(model);
    expect((await transport.getToolMessage('tool-1'))?.metadata?.toolWorkRegistration).toEqual(
      intent,
    );
    expect((await transport.query())[0].metadata).toEqual({ operationId: 'op' });
    // Executors replace `state.messages` with this read, so it must use the same
    // stable-head window as the step-entry read or the prompt prefix shifts.
    expect(model.query).toHaveBeenCalledWith(
      expect.objectContaining(RUNTIME_HISTORY_WINDOW),
      expect.anything(),
    );
    expect(row.metadata.toolWorkRegistration).toEqual(intent);
  });

  it('reads both halves of a durable tool result instead of only its message row', async () => {
    const messageModel = {
      findById: vi.fn().mockResolvedValue({
        content: 'Created document',
        id: 'tool-1',
        parentId: 'assistant-1',
        role: 'tool',
      }),
      findMessagePlugin: vi.fn().mockResolvedValue({
        state: { documentId: 'docs-1' },
        toolCallId: 'call-1',
      }),
    } as unknown as MessageModel;
    expect(await new ServerMessageTransport(messageModel).getToolMessage('tool-1')).toMatchObject({
      content: 'Created document',
      id: 'tool-1',
      parentId: 'assistant-1',
      pluginState: { documentId: 'docs-1' },
      tool_call_id: 'call-1',
    });
  });

  it('returns the first assistant message when the same idempotency key is delivered twice', async () => {
    const existingMessage = {
      agentId: 'agent-1',
      id: 'assistant-1',
      parentId: 'parent-1',
      role: 'assistant',
      topicId: 'topic-1',
    };
    const messageModel = {
      create: vi
        .fn()
        .mockResolvedValueOnce(existingMessage)
        .mockRejectedValueOnce(createUniqueViolation('message_client_id_user_unique')),
      findByClientId: vi.fn().mockResolvedValue(existingMessage),
    } as unknown as MessageModel;
    const transport = new ServerMessageTransport(messageModel);
    const options = { idempotencyKey: 'agent-runtime:op-1:step:6:assistant' };

    const [first, retried] = await Promise.all([
      transport.createAssistantMessage(params, options),
      transport.createAssistantMessage(params, options),
    ]);

    expect(first.id).toBe('assistant-1');
    expect(retried.id).toBe('assistant-1');
    expect(messageModel.create).toHaveBeenCalledTimes(2);
    expect(messageModel.create).toHaveBeenNthCalledWith(1, {
      ...params,
      clientId: options.idempotencyKey,
    });
    expect(messageModel.create).toHaveBeenNthCalledWith(2, {
      ...params,
      clientId: options.idempotencyKey,
    });
    expect(messageModel.findByClientId).toHaveBeenCalledWith(options.idempotencyKey);
  });

  it('does not swallow an update failure from MessageModel.update', async () => {
    const messageModel = {
      update: vi.fn().mockResolvedValue({ success: false }),
    } as unknown as MessageModel;
    const transport = new ServerMessageTransport(messageModel);
    await expect(transport.update('assistant-1', { content: 'hi' })).rejects.toThrow(
      'Failed to update message',
    );
  });

  it('does not allow a denied result into model context when its durable replacement failed', async () => {
    const messageModel = {
      updateToolMessage: vi.fn().mockResolvedValue({ success: false }),
    } as unknown as MessageModel;
    const transport = new ServerMessageTransport(messageModel);
    await expect(
      transport.updateToolMessage('tool-row', {
        content: 'withheld',
        replacePluginState: true,
        pluginState: { phase: 'afterToolCall', type: 'blocked' },
      }),
    ).rejects.toThrow('Failed to persist tool result');
  });

  it('does not swallow an unrelated unique constraint violation', async () => {
    const error = createUniqueViolation('messages_pkey');
    const messageModel = {
      create: vi.fn().mockRejectedValue(error),
      findByClientId: vi.fn(),
    } as unknown as MessageModel;
    const transport = new ServerMessageTransport(messageModel);

    await expect(
      transport.createAssistantMessage(params, {
        idempotencyKey: 'agent-runtime:op-1:step:6:assistant',
      }),
    ).rejects.toBe(error);
    expect(messageModel.findByClientId).not.toHaveBeenCalled();
  });
});
