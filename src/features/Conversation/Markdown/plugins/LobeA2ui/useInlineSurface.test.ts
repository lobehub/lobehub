import { actionToMessage } from '@lobehub/a2ui/action';
import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useInlineSurface } from './useInlineSurface';

const state = vi.hoisted(() => ({ dbMessages: [] as any[], generating: false }));

vi.mock('@/store/chat', () => ({ useChatStore: (selector: any) => selector() }));
vi.mock('@/store/chat/selectors', () => ({
  messageStateSelectors: { isMessageGenerating: () => () => state.generating },
}));
vi.mock('../../../store', () => ({
  useConversationStore: (selector: any) => selector({ dbMessages: state.dbMessages }),
}));

const fence = (text: string) => JSON.stringify([{ component: 'Text', id: 'root', text }]);
const first = fence('first');
const second = fence('second');
const reply = {
  content: ['Two cards:', '```a2ui card', first, '```', 'and', '```a2ui', second, '```'].join('\n'),
  id: 'msg_two',
  role: 'assistant',
};
const actedOn = (surfaceId: string) => ({
  content: actionToMessage({ context: {}, name: 'go', surfaceId } as any, { surfaceId } as any),
  id: 'msg_user',
  role: 'user',
});

describe('useInlineSurface', () => {
  beforeEach(() => {
    state.dbMessages = [reply];
    state.generating = false;
  });

  it('names a settled card by its place in the whole message, even when rendered from a split block', () => {
    const { result } = renderHook(() => useInlineSurface('msg_two', second, 0));

    expect(result.current.surfaceId).toBe('inline_msg_two_1');
  });

  it('finds the action sent from a settled card', () => {
    state.dbMessages = [reply, actedOn('inline_msg_two_1')];
    const { result } = renderHook(() => useInlineSurface('msg_two', second, 0));

    expect(result.current.actionMessage).toBe(state.dbMessages[1].content);
    expect(result.current.writing).toBe(false);
  });

  it("keeps a card still being written from acting or reading another card's action", () => {
    state.generating = true;
    state.dbMessages = [reply, actedOn('inline_msg_two_0')];
    const { result } = renderHook(() => useInlineSurface('msg_two', second, 0));

    expect(result.current.writing).toBe(true);
    expect(result.current.actionMessage).toBeUndefined();
  });
});
