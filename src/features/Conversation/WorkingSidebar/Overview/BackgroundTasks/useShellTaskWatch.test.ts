import type { ShellBackgroundTask } from '@lobechat/tool-runtime';
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { BackgroundTaskItem } from './backgroundTaskList';
import { useShellSettledBroadcast, useShellTaskWatch } from './useShellTaskWatch';

const mocks = vi.hoisted(() => ({
  broadcastHandlers: new Map<string, (payload: any) => void>(),
  peekShellTask: vi.fn(),
  persistShellTask: vi.fn(),
}));

vi.mock('./shellTaskControl', () => ({
  peekShellTask: mocks.peekShellTask,
  persistShellTask: mocks.persistShellTask,
}));
vi.mock('@lobechat/electron-client-ipc', () => ({
  useWatchBroadcast: (event: string, handler: (payload: any) => void) => {
    mocks.broadcastHandlers.set(event, handler);
  },
}));

const shell = (overrides: Partial<ShellBackgroundTask> = {}): ShellBackgroundTask => ({
  description: 'dev server',
  host: { kind: 'local' },
  startedAt: 100,
  status: 'running',
  taskId: 'sh-1',
  taskType: 'shell',
  toolName: 'runCommand',
  ...overrides,
});

const item = (task: ShellBackgroundTask): BackgroundTaskItem => ({
  messageId: 'msg-1',
  shell: task,
  status: task.status,
  task,
  toolCallId: 'call-1',
});

describe('useShellTaskWatch', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('records the end of a command the check saw finish', async () => {
    mocks.peekShellTask.mockResolvedValue({
      observation: { exitCode: 0, running: false },
      status: 'ok',
    });

    renderHook(() => useShellTaskWatch(item(shell()), { kind: 'ipc' }, 'topic-1'));
    await act(async () => {});

    expect(mocks.peekShellTask).toHaveBeenCalledWith(
      { kind: 'ipc' },
      { taskId: 'sh-1', topicId: 'topic-1' },
    );
    expect(mocks.persistShellTask).toHaveBeenCalledWith(
      'msg-1',
      expect.objectContaining({ exitCode: 0, status: 'completed' }),
    );
  });

  it('keeps checking a device command while it runs', async () => {
    mocks.peekShellTask.mockResolvedValue({ observation: { running: true }, status: 'ok' });

    renderHook(() =>
      useShellTaskWatch(item(shell()), { deviceId: 'dev-1', kind: 'device' } as never, 'topic-1'),
    );
    await act(async () => {});
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });

    expect(mocks.peekShellTask).toHaveBeenCalledTimes(2);
    expect(mocks.persistShellTask).not.toHaveBeenCalled();
  });

  it('checks a local command once and then relies on its settle broadcast', async () => {
    mocks.peekShellTask.mockResolvedValue({ observation: { running: true }, status: 'ok' });

    renderHook(() => useShellTaskWatch(item(shell()), { kind: 'ipc' }, 'topic-1'));
    await act(async () => {});
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });

    expect(mocks.peekShellTask).toHaveBeenCalledTimes(1);
  });

  it('stops checking a sandbox that cannot be peeked', async () => {
    mocks.peekShellTask.mockResolvedValue({ status: 'unsupported' });

    renderHook(() =>
      useShellTaskWatch(item(shell({ host: { kind: 'sandbox' } })), { kind: 'sandbox' }, 't'),
    );
    await act(async () => {});
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });

    expect(mocks.peekShellTask).toHaveBeenCalledTimes(1);
  });

  it('does not check a finished command or an unreachable one', async () => {
    renderHook(() =>
      useShellTaskWatch(item(shell({ endedAt: 5, status: 'completed' })), { kind: 'ipc' }, 't'),
    );
    renderHook(() => useShellTaskWatch(item(shell()), undefined, 't'));
    await act(async () => {});

    expect(mocks.peekShellTask).not.toHaveBeenCalled();
  });
});

describe('useShellSettledBroadcast', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.broadcastHandlers.clear();
  });

  it('ends a command this desktop ran for a server run', () => {
    renderHook(() =>
      useShellSettledBroadcast([item(shell({ host: { deviceId: 'this-mac', kind: 'device' } }))], {
        isDesktop: true,
        localDeviceId: 'this-mac',
      }),
    );

    mocks.broadcastHandlers.get('shellCommandSettled')!({
      exitCode: 0,
      shellId: 'sh-1',
      signal: null,
    });

    expect(mocks.persistShellTask).toHaveBeenCalledWith(
      'msg-1',
      expect.objectContaining({ exitCode: 0, status: 'completed' }),
    );
  });

  it('ends a command of this desktop when the app reports its exit', () => {
    renderHook(() => useShellSettledBroadcast([item(shell())], { isDesktop: true }));

    mocks.broadcastHandlers.get('shellCommandSettled')!({
      exitCode: null,
      shellId: 'sh-1',
      signal: 'SIGTERM',
    });

    expect(mocks.persistShellTask).toHaveBeenCalledWith(
      'msg-1',
      expect.objectContaining({ status: 'stopped' }),
    );
  });

  it('ignores commands that do not run on this desktop', () => {
    renderHook(() =>
      useShellSettledBroadcast([item(shell({ host: { deviceId: 'box', kind: 'device' } }))], {
        isDesktop: true,
        localDeviceId: 'this-mac',
      }),
    );

    mocks.broadcastHandlers.get('shellCommandSettled')!({
      exitCode: 0,
      shellId: 'sh-1',
      signal: null,
    });

    expect(mocks.persistShellTask).not.toHaveBeenCalled();
  });
});
