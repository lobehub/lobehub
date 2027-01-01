import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useBoardNotice } from './useBoardNotice';

const mocks = vi.hoisted(() => ({ error: vi.fn(), send: vi.fn(), success: vi.fn() }));
vi.mock('@lobehub/ui', () => ({ toast: { error: mocks.error, success: mocks.success } }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('../data/boardConversation', () => ({ sendToBoardConversation: mocks.send }));

const board = { id: 'art_1', topicId: 'tpc_1' };
const outgoing = { message: 'hi', requestKey: 'rk_1' };

describe('useBoardNotice', () => {
  it('replaces a failure sent again into the board’s own conversation too', async () => {
    mocks.send.mockResolvedValue('sent');
    const { result } = renderHook(() => useBoardNotice(board));

    result.current('messageFailed', outgoing, 'failed');
    const failure = mocks.error.mock.calls[0][0];
    await act(() => failure.actions[0].onClick());

    expect(mocks.success).toHaveBeenCalledWith(expect.objectContaining({ id: failure.id }));
  });

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('confirms a message posted to the Channel', () => {
    const { result } = renderHook(() => useBoardNotice(board));
    result.current('channel', outgoing, 'failed');
    expect(mocks.success).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'artboard.notify.sent' }),
    );
  });

  it('keeps a failure on screen until it is sent again, then replaces it in place', async () => {
    mocks.send.mockResolvedValue('channel');
    const { result } = renderHook(() => useBoardNotice(board));

    result.current('messageFailed', outgoing, 'failed');

    const failure = mocks.error.mock.calls[0][0];
    expect(failure).toMatchObject({ duration: 0, title: 'failed' });
    await act(() => failure.actions[0].onClick());
    expect(mocks.send).toHaveBeenCalledWith(board, outgoing);
    expect(mocks.success).toHaveBeenCalledWith(
      expect.objectContaining({ id: failure.id, title: 'artboard.notify.sent' }),
    );
  });
});
