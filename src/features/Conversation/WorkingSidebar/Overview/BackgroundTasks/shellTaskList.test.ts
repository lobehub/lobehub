import type { ShellBackgroundTask } from '@lobechat/tool-runtime';
import { describe, expect, it } from 'vitest';

import {
  collectShellFollowUps,
  resolveShellTaskTarget,
  settleWithFollowUps,
} from './shellTaskList';

const shellTask = (overrides: Partial<ShellBackgroundTask> = {}): ShellBackgroundTask => ({
  description: 'dev server',
  host: { deviceId: 'this-mac', kind: 'local' },
  startedAt: 100,
  status: 'running',
  taskId: 'sh-1',
  taskType: 'shell',
  toolName: 'runCommand',
  ...overrides,
});

const followUp = (
  apiName: string,
  args: Record<string, unknown>,
  pluginState: Record<string, unknown>,
  identifier = 'lobe-local-system',
  createdAt: unknown = 900,
) => ({
  createdAt,
  id: `m-${apiName}`,
  plugin: { apiName, arguments: JSON.stringify(args), identifier },
  pluginState,
  role: 'tool',
  tool_call_id: `call-${apiName}`,
});

describe('collectShellFollowUps', () => {
  it('reads a later output check of a command', () => {
    const followUps = collectShellFollowUps([
      followUp('getCommandOutput', { shell_id: 'sh-1' }, { exitCode: 0, running: false }),
    ]);

    expect(followUps.get('sh-1')).toEqual([
      { at: 900, observation: { exitCode: 0, running: false } },
    ]);
  });

  it('reads a kill of a sandbox command by its command id', () => {
    const followUps = collectShellFollowUps([
      followUp(
        'killCommand',
        { commandId: 'cmd-1' },
        { commandId: 'cmd-1', success: true },
        'lobe-cloud-sandbox',
        '2026-01-01T00:00:00.000Z',
      ),
    ]);

    expect(followUps.get('cmd-1')).toEqual([
      {
        at: Date.parse('2026-01-01T00:00:00.000Z'),
        observation: { running: false, stopped: true },
      },
    ]);
  });

  it('ignores a kill that failed and calls of other tools', () => {
    const followUps = collectShellFollowUps([
      followUp('killCommand', { shell_id: 'sh-1' }, { success: false }),
      followUp('getCommandOutput', { shell_id: 'sh-2' }, { running: false }, 'some-mcp'),
      followUp('readFile', { shell_id: 'sh-3' }, {}),
    ]);

    expect(followUps.size).toBe(0);
  });
});

describe('settleWithFollowUps', () => {
  it('ends the task at the first check that saw it finished', () => {
    const settled = settleWithFollowUps(shellTask(), [
      { at: 500, observation: { running: true } },
      { at: 600, observation: { exitCode: 1, running: false } },
      { at: 700, observation: { running: false, stopped: true } },
    ]);

    expect(settled).toMatchObject({ endedAt: 600, exitCode: 1, status: 'failed' });
  });

  it('keeps a task no check saw finish', () => {
    const task = shellTask();
    expect(settleWithFollowUps(task, [{ at: 500, observation: { running: true } }])).toBe(task);
    expect(settleWithFollowUps(task, undefined)).toBe(task);
  });
});

describe('resolveShellTaskTarget', () => {
  it('reaches a command of this desktop over IPC', () => {
    expect(
      resolveShellTaskTarget(shellTask(), { isDesktop: true, localDeviceId: 'this-mac' }),
    ).toEqual({ kind: 'ipc' });
  });

  it('reaches a command of another desktop through its device connection', () => {
    expect(
      resolveShellTaskTarget(shellTask(), { isDesktop: false, localDeviceId: undefined }),
    ).toEqual({ deviceId: 'this-mac', kind: 'device', scope: 'personal' });
  });

  it('cannot reach a desktop command without a device id from elsewhere', () => {
    expect(
      resolveShellTaskTarget(shellTask({ host: { kind: 'local' } }), { isDesktop: false }),
    ).toBeUndefined();
  });

  it('reaches a remote device in the pool it ran in', () => {
    expect(
      resolveShellTaskTarget(
        shellTask({ host: { deviceId: 'box', kind: 'device', workspaceId: 'ws-1' } }),
        { isDesktop: true, localDeviceId: 'this-mac' },
      ),
    ).toEqual({ deviceId: 'box', kind: 'device', scope: 'workspace' });
  });

  it('reaches a device command of this desktop over IPC', () => {
    expect(
      resolveShellTaskTarget(shellTask({ host: { deviceId: 'this-mac', kind: 'device' } }), {
        isDesktop: true,
        localDeviceId: 'this-mac',
      }),
    ).toEqual({ kind: 'ipc' });
  });

  it('reaches the sandbox', () => {
    expect(
      resolveShellTaskTarget(shellTask({ host: { kind: 'sandbox' } }), { isDesktop: false }),
    ).toEqual({ kind: 'sandbox' });
  });
});
