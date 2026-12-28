/**
 * @vitest-environment happy-dom
 */
import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useKnowledgeBaseStore } from '@/store/library';

import { useLibraryActions } from './useLibraryActions';

const mocks = vi.hoisted(() => ({ confirmModal: vi.fn(), toastError: vi.fn() }));

vi.mock('@lobehub/ui', () => ({
  confirmModal: mocks.confirmModal,
  toast: { error: mocks.toastError, success: vi.fn() },
}));
vi.mock('@/features/VisibilityConfirmContent', () => ({ default: () => null }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

const confirmDelete = () => {
  const { result } = renderHook(() => useLibraryActions('kb-1'));
  act(() => result.current.confirmDelete());
  return mocks.confirmModal.mock.calls[0][0].onOk() as unknown;
};

describe('useLibraryActions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('closes the dialog without waiting for the delete to finish', () => {
    const removeKnowledgeBase = vi.fn(() => new Promise<void>(() => {}));
    useKnowledgeBaseStore.setState({ removeKnowledgeBase });

    // The dialog stays open for as long as `onOk` returns a pending promise.
    expect(confirmDelete()).toBeUndefined();
    expect(removeKnowledgeBase).toHaveBeenCalledWith('kb-1');
  });

  it('reports a failed delete', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    useKnowledgeBaseStore.setState({
      removeKnowledgeBase: vi.fn().mockRejectedValue(new Error('boom')),
    });

    confirmDelete();

    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledWith('library.list.removeFailed'));
  });
});
