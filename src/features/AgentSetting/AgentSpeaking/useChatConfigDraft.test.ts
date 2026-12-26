import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useChatConfigDraft } from './useChatConfigDraft';

const state = vi.hoisted(() => ({
  disabled: false,
  setChatConfig: vi.fn(),
  speakingStyle: undefined as string | undefined,
}));

vi.mock('../store', () => ({
  useStore: (selector: (s: unknown) => unknown) =>
    selector({
      config: { chatConfig: { speakingStyle: state.speakingStyle } },
      disabled: state.disabled,
      setChatConfig: state.setChatConfig,
    }),
}));

describe('useChatConfigDraft', () => {
  beforeEach(() => {
    state.disabled = false;
    state.setChatConfig.mockReset();
    state.speakingStyle = '短句';
  });

  it('saves the trimmed text once the field is left, and nothing while typing', () => {
    const { result } = renderHook(() => useChatConfigDraft('speakingStyle'));
    expect(result.current.draft).toBe('短句');

    act(() => result.current.setDraft(' 短句，冷幽默\n'));
    expect(state.setChatConfig).not.toHaveBeenCalled();

    act(() => result.current.commit());
    expect(state.setChatConfig).toHaveBeenCalledExactlyOnceWith({ speakingStyle: '短句，冷幽默' });
    expect(result.current.draft).toBe('短句，冷幽默');
  });

  it('removes the text with an empty value', () => {
    const { result } = renderHook(() => useChatConfigDraft('speakingStyle'));

    act(() => result.current.setDraft('  '));
    act(() => result.current.commit());

    expect(state.setChatConfig).toHaveBeenCalledExactlyOnceWith({ speakingStyle: '' });
  });

  it('shows the style the agent writes for itself while the page is open', () => {
    const { rerender, result } = renderHook(() => useChatConfigDraft('speakingStyle'));

    state.speakingStyle = '毒舌';
    rerender();

    expect(result.current.draft).toBe('毒舌');
  });
});
