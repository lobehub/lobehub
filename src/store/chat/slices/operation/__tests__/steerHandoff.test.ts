import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { useChatStore } from '@/store/chat/store';
import { messageMapKey } from '@/store/chat/utils/messageMapKey';

import { operationSelectors } from '../selectors';
import { SEND_NOW_CANCEL_REASON } from '../types';

describe('isSteerHandoffPending', () => {
  it('holds while Send now stops the run, even once its message left the queue', () => {
    const { result } = renderHook(() => useChatStore());
    const context = { agentId: 'agent1', topicId: 'topic1' };
    const key = messageMapKey(context);

    act(() => {
      const { operationId } = result.current.startOperation({
        context,
        metadata: { startTime: 1000 },
        type: 'execHeterogeneousAgent',
      });
      result.current.setSendingNow(key, [
        { content: 'follow up', createdAt: 2000, id: 'q1', interruptMode: 'soft' },
      ]);
      void result.current.cancelOperation(operationId, SEND_NOW_CANCEL_REASON);
    });

    expect(operationSelectors.isSteerHandoffPending(context)(result.current)).toBe(true);
    expect(operationSelectors.isInputVisiblyLoadingByContext(context)(result.current)).toBe(true);

    act(() => result.current.setSendingNow(key));

    expect(operationSelectors.isSteerHandoffPending(context)(result.current)).toBe(false);
  });
});
