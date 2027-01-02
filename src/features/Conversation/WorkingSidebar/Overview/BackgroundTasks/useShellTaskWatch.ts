import { useWatchBroadcast } from '@lobechat/electron-client-ipc';
import { settleShellBackgroundTask } from '@lobechat/tool-runtime';
import { useEffect, useRef, useState } from 'react';

import type { BackgroundTaskItem } from './backgroundTaskList';
import { peekShellTask, persistShellTask } from './shellTaskControl';
import {
  resolveShellTaskTarget,
  type ShellTaskEnvironment,
  type ShellTaskTarget,
} from './shellTaskList';

/**
 * Re-check cadence of a running shell task. A local (IPC) command announces its end through the
 * `shellCommandSettled` broadcast (`useShellSettledBroadcast`), so it is checked once on mount
 * (it may have ended while nothing listened) and never polled.
 */
const CHECK_INTERVAL_MS: Record<ShellTaskTarget['kind'], number | undefined> = {
  device: 10_000,
  ipc: undefined,
  sandbox: 10_000,
};

export const useShellTaskWatch = (
  item: BackgroundTaskItem,
  target: ShellTaskTarget | undefined,
  topicId: string | null | undefined,
) => {
  const [unsupported, setUnsupported] = useState(false);
  const itemRef = useRef(item);
  itemRef.current = item;

  const shell = item.shell;
  const running = shell?.status === 'running';
  const taskId = shell?.taskId;
  const targetKey = target ? JSON.stringify(target) : undefined;

  useEffect(() => {
    if (!running || !taskId || !target || unsupported) return;

    let cancelled = false;
    let checking = false;
    const check = async () => {
      if (checking) return;
      checking = true;
      const peek = await peekShellTask(target, { taskId, topicId });
      checking = false;
      if (cancelled) return;
      if (peek.status === 'unsupported') {
        setUnsupported(true);
        return;
      }
      if (peek.status !== 'ok' || peek.observation.running) return;

      const { messageId, shell: current } = itemRef.current;
      if (current?.status !== 'running') return;
      persistShellTask(messageId, settleShellBackgroundTask(current, peek.observation));
    };

    void check();
    const every = CHECK_INTERVAL_MS[target.kind];
    const interval = every === undefined ? undefined : setInterval(check, every);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [running, taskId, targetKey, topicId, unsupported]);
};

export const useShellSettledBroadcast = (
  items: readonly BackgroundTaskItem[],
  environment: ShellTaskEnvironment,
) => {
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const environmentRef = useRef(environment);
  environmentRef.current = environment;

  useWatchBroadcast('shellCommandSettled', ({ exitCode, shellId, signal }) => {
    const item = itemsRef.current.find(
      ({ shell }) =>
        shell?.taskId === shellId &&
        shell.status === 'running' &&
        resolveShellTaskTarget(shell, environmentRef.current)?.kind === 'ipc',
    );
    if (!item?.shell) return;

    persistShellTask(
      item.messageId,
      settleShellBackgroundTask(item.shell, {
        ...(exitCode !== null && { exitCode }),
        running: false,
        ...(signal && { signal }),
      }),
    );
  });
};
