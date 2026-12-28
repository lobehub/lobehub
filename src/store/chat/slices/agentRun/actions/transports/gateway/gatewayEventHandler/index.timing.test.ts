import type { ConversationContext } from '@lobechat/types';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { messageService } from '@/services/message';
import * as agentSignalBridge from '@/store/chat/slices/agentRun/actions/lifecycle/agentSignalBridge';
import type { ChatStore } from '@/store/chat/store';
import * as timing from '@/utils/loopBrowserTiming';

import { createMockStore, flush, makeEvent } from '../testUtils';
import { createGatewayEventHandler } from './index';

describe('gateway terminal timing', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each(['agent_runtime_end', 'error'] as const)(
    'records the server operation once after local settlement of %s',
    async (type) => {
      const applied = vi.spyOn(timing, 'loopApplied').mockImplementation(() => {});
      vi.spyOn(agentSignalBridge, 'emitClientAgentSignalSourceEvent').mockResolvedValue(undefined);
      vi.spyOn(messageService, 'getMessages').mockResolvedValue([]);
      vi.spyOn(messageService, 'updateMessageError').mockResolvedValue({
        messages: [],
        success: true,
      });
      const store = createMockStore();
      const settled = Promise.withResolvers<{ requeued: boolean }>();
      const completeRun = vi.fn(() => settled.promise);
      const afterRunComplete = vi.fn().mockResolvedValue(undefined);
      const handler = createGatewayEventHandler(() => store as unknown as ChatStore, {
        assistantMessageId: 'answer',
        context: { agentId: 'agent-1', topicId: 'topic-1' } as ConversationContext,
        gatewayOperationId: 'op-server',
        operationId: 'op-1',
        runLifecycle: {
          afterRunComplete,
          afterUserMessagePersisted: vi.fn(),
          beforeRunComplete: vi.fn(),
          completeRun,
          onRunError: vi.fn(),
          onRunParked: vi.fn(),
          onRunResumed: vi.fn(),
          onRunStarted: vi.fn(),
          onTerminalPersisted: vi.fn(),
        },
      });
      handler(
        type === 'error'
          ? makeEvent(type, { message: 'Failed', type: 'ProviderBizError' })
          : makeEvent(type, { reason: 'done' }),
      );
      handler(makeEvent('agent_runtime_end', { reason: 'done' }));
      await flush();
      expect(completeRun).toHaveBeenCalledOnce();
      expect(applied).not.toHaveBeenCalled();

      settled.resolve({ requeued: false });
      await flush();
      expect(applied).toHaveBeenCalledExactlyOnceWith('op-server');
      expect(applied).toHaveBeenCalledBefore(afterRunComplete);
    },
  );
});
