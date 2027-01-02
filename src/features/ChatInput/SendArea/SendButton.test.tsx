import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import SendButton from './SendButton';

const state = vi.hoisted(() => ({
  followUpBehavior: 'steer' as 'queue' | 'steer',
  input: {} as Record<string, any>,
  useCmdEnterToSend: false,
}));

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@lobechat/utils', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  isCommandPressed: (event: KeyboardEvent) => event.metaKey,
}));
vi.mock('@/hooks/usePermission', () => ({ usePermission: () => ({ allowed: true }) }));
vi.mock('../hooks/useChatInputResourceAccess', () => ({
  useChatInputResourceAccess: () => ({ canUseResource: true }),
}));
vi.mock('@/store/user', () => ({
  useUserStore: <T,>(selector: (s: unknown) => T) => selector({}),
}));
vi.mock('@/store/user/selectors', () => ({
  preferenceSelectors: { useCmdEnterToSend: () => state.useCmdEnterToSend },
  userGeneralSettingsSelectors: { followUpBehavior: () => state.followUpBehavior },
}));
vi.mock('../store', () => ({
  selectors: {
    isSendQueuedForUploads: () => false,
    sendButtonProps: (s: any) => s.sendButtonProps,
  },
  useChatInputStore: <T,>(selector: (s: any) => T) => selector(state.input),
}));

const send = vi.fn();
const running = { generating: true, onStop: vi.fn(), showSendWhileGenerating: true };

/** What Send shows now; the lucide class is the glyph the queue tray uses. */
const shown = () => {
  const queue = screen.queryByLabelText('input.queue');
  if (queue) {
    expect(queue.querySelector('.lucide-list-end')).toBeTruthy();
    return 'queue';
  }
  expect(screen.getByLabelText('input.send').querySelector('.lucide-list-end')).toBeNull();
  return 'send';
};
const press = () => fireEvent.keyDown(window, { key: 'Meta', metaKey: true });
const release = () => fireEvent.keyUp(window, { key: 'Meta', metaKey: false });

describe('SendButton — how a follow-up goes out', () => {
  beforeEach(() => {
    send.mockClear();
    state.followUpBehavior = 'steer';
    state.useCmdEnterToSend = false;
    state.input = {
      expand: false,
      handleSendButton: send,
      resolveAlternateSend: () => true,
      sendButtonProps: running,
    };
  });

  it.each([
    ['steer', 'send', 'queue'],
    ['queue', 'queue', 'send'],
  ] as const)('set to %s: shows %s, and %s while Cmd is held', (setting, normal, held) => {
    state.followUpBehavior = setting;
    render(<SendButton />);
    expect(shown()).toBe(normal);

    press();
    expect(shown()).toBe(held);

    release();
    expect(shown()).toBe(normal);
  });

  it('sends on click what the button shows', () => {
    render(<SendButton />);
    const button = screen.getByLabelText('input.send');
    fireEvent.click(button);
    expect(send).toHaveBeenLastCalledWith({ alternate: false });

    press();
    // The same element, so a click that spans the swap still lands.
    expect(screen.getByLabelText('input.queue')).toBe(button);
    fireEvent.click(button);
    expect(send).toHaveBeenLastCalledWith({ alternate: true });
  });

  it('goes back when the window loses focus with Cmd held (Cmd+Tab)', () => {
    render(<SendButton />);
    press();
    act(() => void window.dispatchEvent(new Event('blur')));
    expect(shown()).toBe('send');
  });

  it('ignores Cmd where Cmd+Enter is the plain send key', () => {
    state.useCmdEnterToSend = true;
    const { unmount } = render(<SendButton />);
    press();
    expect(shown()).toBe('send');
    unmount();

    state.useCmdEnterToSend = false;
    state.input.expand = true;
    render(<SendButton />);
    press();
    expect(shown()).toBe('send');
  });

  it('shows the queue icon when the run takes no message mid-run and does not swap on Cmd', () => {
    state.followUpBehavior = 'queue';
    state.input.sendButtonProps = { ...running, followUpWaitsForRunEnd: true };
    render(<SendButton />);
    expect(shown()).toBe('queue');

    press();
    expect(shown()).toBe('queue');
    fireEvent.click(screen.getByLabelText('input.queue'));
    expect(send).toHaveBeenLastCalledWith({ alternate: false });
  });

  it('always shows the send glyph with nothing running', () => {
    state.followUpBehavior = 'queue';
    state.input.sendButtonProps = { generating: false, onStop: vi.fn() };
    render(<SendButton />);
    expect(shown()).toBe('send');
    press();
    expect(shown()).toBe('send');
  });
});
