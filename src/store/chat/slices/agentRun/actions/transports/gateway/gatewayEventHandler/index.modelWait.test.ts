import { describe, expect, it, vi } from 'vitest';

import { createHandler, createMockStore, flush, makeEvent } from '../testUtils';

vi.mock('@/services/message', () => ({
  messageService: { getMessages: vi.fn().mockResolvedValue([]) },
}));
vi.mock('@/store/chat/slices/agentRun/actions/lifecycle/agentSignalBridge', () => ({
  emitClientAgentSignalSourceEvent: vi.fn().mockResolvedValue(undefined),
}));

const wait = { at: 121_000, elapsedMs: 120_000, since: 1000, state: 'stream_idle' };
const told = (modelWait: object) => ({
  ...makeEvent('step_complete', { modelWait, phase: 'model_wait' }),
  timestamp: 121_000,
});

describe('createGatewayEventHandler — a model that keeps the run waiting', () => {
  it('notes it for the answer that is written, and forgets it with the next output', async () => {
    const store = createMockStore();
    const handler = createHandler(store);
    handler({
      ...makeEvent('stream_start', { assistantMessage: { id: 'second', role: 'assistant' } }),
      timestamp: 1000,
    });
    store.updateOperationMetadata.mockClear();
    handler(told(wait));
    await flush();
    expect(store.updateOperationMetadata).toHaveBeenLastCalledWith('op-1', {
      modelWait: { messageId: 'second', stage: 'stream_idle', startedAt: expect.any(Number) },
    });

    handler({
      ...makeEvent('stream_chunk', { chunkType: 'text', content: 'Hi' }),
      timestamp: 130_000,
    });
    await flush();
    expect(store.updateOperationMetadata).toHaveBeenLastCalledWith('op-1', {
      modelWait: undefined,
    });
  });

  it('is no end of a step', async () => {
    const store = createMockStore();
    createHandler(store)(told({ ...wait, state: 'resumed' }));
    await flush();
    expect(store.updateOperationMetadata).not.toHaveBeenCalled();
    expect(store.replaceMessages).not.toHaveBeenCalled();
  });
});
