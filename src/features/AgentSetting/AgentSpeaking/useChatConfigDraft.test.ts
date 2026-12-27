import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useChatConfigDraft } from './useChatConfigDraft';

const state = vi.hoisted(() => ({
  disabled: false,
  id: 'agent-a',
  speakingStyle: undefined as string | undefined,
  updateChatConfig: vi.fn(),
}));

vi.mock('../store', () => ({
  useStore: (selector: (s: unknown) => unknown) =>
    selector({
      config: { chatConfig: { speakingStyle: state.speakingStyle } },
      disabled: state.disabled,
      id: state.id,
    }),
}));

vi.mock('@/store/agent', () => ({
  useAgentStore: (selector: (s: unknown) => unknown) =>
    selector({ updateAgentChatConfigById: state.updateChatConfig }),
}));

describe('useChatConfigDraft', () => {
  beforeEach(() => {
    state.disabled = false;
    state.id = 'agent-a';
    state.updateChatConfig.mockReset();
    state.speakingStyle = '短句';
  });

  it('saves the trimmed text once the field is left, and nothing while typing', async () => {
    const { result } = renderHook(() => useChatConfigDraft('speakingStyle'));
    expect(result.current.draft).toBe('短句');

    act(() => result.current.setDraft(' 短句，冷幽默\n'));
    expect(state.updateChatConfig).not.toHaveBeenCalled();

    await act(() => result.current.commit());
    expect(state.updateChatConfig).toHaveBeenCalledExactlyOnceWith(
      'agent-a',
      { speakingStyle: '短句，冷幽默' },
      { rethrow: true },
    );
    expect(result.current.draft).toBe('短句，冷幽默');
  });

  it('removes the text with an empty value', async () => {
    const { result } = renderHook(() => useChatConfigDraft('speakingStyle'));

    act(() => result.current.setDraft('  '));
    await act(() => result.current.commit());

    expect(state.updateChatConfig).toHaveBeenCalledExactlyOnceWith(
      'agent-a',
      { speakingStyle: '' },
      { rethrow: true },
    );
  });

  it('shows the style the agent writes for itself while the page is open', () => {
    const { rerender, result } = renderHook(() => useChatConfigDraft('speakingStyle'));

    state.speakingStyle = '毒舌';
    rerender();

    expect(result.current.draft).toBe('毒舌');
  });

  it('keeps a text still being typed when another value is saved, then saves the text', async () => {
    const { rerender, result } = renderHook(() => useChatConfigDraft('speakingStyle'));

    act(() => result.current.setDraft('冷幽'));
    state.speakingStyle = '毒舌';
    rerender();
    expect(result.current.draft).toBe('冷幽');

    await act(() => result.current.commit());
    expect(state.updateChatConfig).toHaveBeenCalledWith(
      'agent-a',
      { speakingStyle: '冷幽' },
      { rethrow: true },
    );
  });

  it('never carries a text over to another agent', () => {
    const { rerender, result } = renderHook(() => useChatConfigDraft('speakingStyle'));

    act(() => result.current.setDraft('冷幽默'));
    state.id = 'agent-b';
    rerender();

    expect(result.current.draft).toBe('短句');
  });

  it.each([
    ['keeps the unsaved value', '毒舌'],
    ['takes the saved value back', '短句'],
  ])('keeps a text that failed to save and retries it when the store %s', async (_, after) => {
    const { rerender, result } = renderHook(() => useChatConfigDraft('speakingStyle'));
    state.updateChatConfig.mockImplementationOnce(async () => {
      state.speakingStyle = '毒舌';
      rerender();
      state.speakingStyle = after;
      rerender();
      throw new Error('network');
    });

    act(() => result.current.setDraft('毒舌'));
    await act(() => result.current.commit());
    expect(result.current.draft).toBe('毒舌');

    await act(() => result.current.commit());
    expect(state.updateChatConfig).toHaveBeenCalledTimes(2);

    state.speakingStyle = '毒舌';
    rerender();
    await act(() => result.current.commit());
    expect(state.updateChatConfig).toHaveBeenCalledTimes(2);
  });
});
