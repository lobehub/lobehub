/**
 * @vitest-environment happy-dom
 */
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useGlobalStore } from '@/store/global';
import { systemStatusSelectors } from '@/store/global/selectors';

import { useTopicModalOpen } from './useTopicModalOpen';

vi.mock('@/hooks/useWorkspaceModal', () => ({
  useWorkspaceModal: (value?: boolean, onChange?: (v: boolean) => void) => [!!value, onChange],
}));

describe('useTopicModalOpen', () => {
  beforeEach(() => {
    useGlobalStore.setState({
      isStatusInit: true,
      status: { ...useGlobalStore.getState().status, mobileShowTopic: false },
    });
  });

  it('follows the mobile topic status', () => {
    const { result } = renderHook(() => useTopicModalOpen());
    expect(result.current[0]).toBe(false);

    act(() => useGlobalStore.getState().toggleMobileTopic(true));

    expect(result.current[0]).toBe(true);
  });

  // #16732: leaving the chat with the modal open left `mobileShowTopic` set, so
  // the next chat page mounted an open modal the user never asked for.
  it('closes the topic modal when the chat page unmounts with it open', () => {
    act(() => useGlobalStore.getState().toggleMobileTopic(true));
    const { result, unmount } = renderHook(() => useTopicModalOpen());
    expect(result.current[0]).toBe(true);

    unmount();

    expect(systemStatusSelectors.mobileShowTopic(useGlobalStore.getState())).toBe(false);
  });
});
