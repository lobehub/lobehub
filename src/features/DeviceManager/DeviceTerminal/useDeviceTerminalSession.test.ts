import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useDeviceTerminalSession } from './useDeviceTerminalSession';

const mocks = vi.hoisted(() => {
  const exitListeners = new Set<(sessionId: string, exitCode: number) => void>();
  return {
    close: vi.fn(),
    dispose: vi.fn(async () => {}),
    disposeOnUnload: vi.fn(),
    exitListeners,
    open: vi.fn(),
    setBackground: vi.fn(),
    retryListeners: new Set<(retrying: boolean) => void>(),
  };
});

vi.mock('@/features/ChatTerminal/deviceTerminal', () => ({
  DeviceTerminalSession: { open: mocks.open },
}));

vi.mock('@/features/ChatTerminal/xtermManager', () => ({
  xtermManager: {
    close: mocks.close,
    onSessionExit: (listener: (sessionId: string, exitCode: number) => void) => {
      mocks.exitListeners.add(listener);
      return () => mocks.exitListeners.delete(listener);
    },
  },
}));

const fakeSession = (sessionId = 'term_1') => ({
  dispose: mocks.dispose,
  disposeOnUnload: mocks.disposeOnUnload,
  info: { cwd: '/home/dev', shell: '/bin/zsh' },
  onRetryingChange: (listener: (retrying: boolean) => void) => {
    mocks.retryListeners.add(listener);
    return () => mocks.retryListeners.delete(listener);
  },
  retrying: false,
  sessionId,
  setBackground: mocks.setBackground,
});

const openState = (sessionId = 'term_1') => ({
  cwd: '/home/dev',
  retrying: false,
  sessionId,
  shell: '/bin/zsh',
  status: 'open',
});

const params = { deviceId: 'dev-1', enabled: true, scope: 'personal' as const };

describe('useDeviceTerminalSession', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.exitListeners.clear();
    mocks.retryListeners.clear();
    mocks.open.mockResolvedValue(fakeSession());
  });

  it('opens one shell on the device in its own scope', async () => {
    const { result } = renderHook(() => useDeviceTerminalSession(params));

    await waitFor(() => expect(result.current.state).toEqual(openState()));
    expect(mocks.open).toHaveBeenCalledTimes(1);
    expect(mocks.open).toHaveBeenCalledWith('dev-1', { cols: 80, rows: 24 }, { scope: 'personal' });
  });

  it('slows the shell down while the browser tab is hidden', async () => {
    const { result } = renderHook(() => useDeviceTerminalSession(params));
    await waitFor(() => expect(result.current.state.status).toBe('open'));
    expect(mocks.setBackground).toHaveBeenLastCalledWith(false);

    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    document.dispatchEvent(new Event('visibilitychange'));
    expect(mocks.setBackground).toHaveBeenLastCalledWith(true);

    hidden.mockReturnValue(false);
    document.dispatchEvent(new Event('visibilitychange'));
    expect(mocks.setBackground).toHaveBeenLastCalledWith(false);
    hidden.mockRestore();
  });

  it('shows when the connection drops and when it comes back', async () => {
    const { result } = renderHook(() => useDeviceTerminalSession(params));
    await waitFor(() => expect(result.current.state.status).toBe('open'));

    act(() => {
      for (const listener of mocks.retryListeners) listener(true);
    });
    expect(result.current.state).toEqual({ ...openState(), retrying: true });

    act(() => {
      for (const listener of mocks.retryListeners) listener(false);
    });
    expect(result.current.state).toEqual(openState());
  });

  it('does not open a shell until the device can host one', () => {
    const { result } = renderHook(() => useDeviceTerminalSession({ ...params, enabled: false }));

    expect(result.current.state).toEqual({ status: 'idle' });
    expect(mocks.open).not.toHaveBeenCalled();
  });

  it('ends the shell on the device when the panel goes away', async () => {
    const { result, unmount } = renderHook(() => useDeviceTerminalSession(params));
    await waitFor(() => expect(result.current.state.status).toBe('open'));

    unmount();

    expect(mocks.close).toHaveBeenCalledWith('term_1');
  });

  it('closes a shell that finishes opening after the panel went away', async () => {
    let resolveOpen!: (session: ReturnType<typeof fakeSession>) => void;
    mocks.open.mockReturnValueOnce(new Promise((resolve) => (resolveOpen = resolve)));
    const { unmount } = renderHook(() => useDeviceTerminalSession(params));

    unmount();
    expect(mocks.close).not.toHaveBeenCalled();
    await act(async () => resolveOpen(fakeSession('term_late')));

    expect(mocks.close).toHaveBeenCalledWith('term_late');
  });

  it('ends the shell with a keepalive close when the browser tab closes', async () => {
    const { result } = renderHook(() => useDeviceTerminalSession(params));
    await waitFor(() => expect(result.current.state.status).toBe('open'));

    window.dispatchEvent(new Event('pagehide'));

    expect(mocks.disposeOnUnload).toHaveBeenCalledTimes(1);
  });

  it('ends a shell that finishes opening after the page was hidden', async () => {
    let resolveOpen!: (session: ReturnType<typeof fakeSession>) => void;
    mocks.open.mockReturnValueOnce(new Promise((resolve) => (resolveOpen = resolve)));
    renderHook(() => useDeviceTerminalSession(params));

    window.dispatchEvent(new Event('pagehide'));
    await act(async () => resolveOpen(fakeSession('term_late')));

    expect(mocks.disposeOnUnload).toHaveBeenCalledTimes(1);
  });

  it('shows the exit and does not route the close through this machine', async () => {
    const { result, unmount } = renderHook(() => useDeviceTerminalSession(params));
    await waitFor(() => expect(result.current.state.status).toBe('open'));

    act(() => {
      for (const listener of mocks.exitListeners) listener('term_1', 0);
    });
    expect(result.current.state).toEqual({ status: 'exited' });

    unmount();
    expect(mocks.close).not.toHaveBeenCalled();
    expect(mocks.dispose).toHaveBeenCalled();
  });

  it('shows the exit of a shell that ended before opening finished', async () => {
    // The first read can report the exit before `open` resolves.
    mocks.open.mockImplementationOnce(async () => {
      for (const listener of mocks.exitListeners) listener('term_1', 0);
      return fakeSession('term_1');
    });
    const { result, unmount } = renderHook(() => useDeviceTerminalSession(params));

    await waitFor(() => expect(result.current.state).toEqual({ status: 'exited' }));
    unmount();
    expect(mocks.close).not.toHaveBeenCalled();
  });

  it('reports a client that cannot host a terminal', async () => {
    mocks.open.mockRejectedValueOnce(new Error('This device client does not support a terminal'));
    const { result } = renderHook(() => useDeviceTerminalSession(params));

    await waitFor(() =>
      expect(result.current.state).toEqual({ error: 'unsupported', status: 'error' }),
    );
  });

  it('opens a fresh shell on reopen', async () => {
    mocks.open.mockResolvedValueOnce(fakeSession('term_1'));
    mocks.open.mockResolvedValueOnce(fakeSession('term_2'));
    const { result } = renderHook(() => useDeviceTerminalSession(params));
    await waitFor(() => expect(result.current.state).toMatchObject({ sessionId: 'term_1' }));

    act(() => result.current.reopen());

    expect(mocks.close).toHaveBeenCalledWith('term_1');
    await waitFor(() => expect(result.current.state).toMatchObject({ sessionId: 'term_2' }));
  });
});
