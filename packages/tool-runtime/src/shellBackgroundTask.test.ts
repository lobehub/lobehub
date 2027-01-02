import { describe, expect, it } from 'vitest';

import {
  createShellBackgroundTask,
  observeCommandOutput,
  settleShellBackgroundTask,
  type ShellBackgroundTask,
  withShellBackgroundTask,
} from './shellBackgroundTask';

const host = { kind: 'sandbox' } as const;

const runningTask = (overrides: Partial<ShellBackgroundTask> = {}): ShellBackgroundTask => ({
  description: 'dev server',
  host,
  startedAt: 1000,
  status: 'running',
  taskId: 'sh-1',
  taskType: 'shell',
  toolName: 'runCommand',
  ...overrides,
});

describe('createShellBackgroundTask', () => {
  it('describes a command started in the background', () => {
    const task = createShellBackgroundTask(
      {
        commandId: 'sh-1',
        isBackground: true,
        outputFiles: { stdout: { path: '/tmp/sh-1/stdout.log' } },
        success: true,
      },
      { command: 'pnpm dev', description: 'dev server', host, now: 1000 },
    );

    expect(task).toEqual(runningTask({ outputFile: '/tmp/sh-1/stdout.log' }));
  });

  it('describes a foreground command that outlived its wait', () => {
    const task = createShellBackgroundTask(
      { commandId: 'sh-2', isBackground: false, running: true, success: true },
      { command: 'pnpm test', host, now: 5 },
    );

    expect(task).toMatchObject({ description: 'pnpm test', status: 'running', taskId: 'sh-2' });
  });

  it.each([
    ['a finished command', { commandId: 'sh-1', exitCode: 0, isBackground: false, success: true }],
    ['a command that failed to start', { commandId: 'sh-1', isBackground: true, success: false }],
    ['a command with an error', { commandId: 'sh-1', error: 'boom', isBackground: true }],
    ['a command without a handle', { isBackground: true, success: true }],
    ['a finished foreground command', { commandId: 'sh-1', isBackground: false, running: false }],
  ])('ignores %s', (_, state) => {
    expect(createShellBackgroundTask(state, { command: 'x', host })).toBeUndefined();
  });

  it('accepts the snake_case handle a device reports', () => {
    expect(
      createShellBackgroundTask(
        { isBackground: true, shell_id: 'sh-9', success: true },
        { command: 'x', host, now: 1 },
      )?.taskId,
    ).toBe('sh-9');
  });
});

describe('withShellBackgroundTask', () => {
  it('adds the snapshot next to the command state', () => {
    const state = { commandId: 'sh-1', isBackground: true, success: true };
    expect(withShellBackgroundTask(state, { command: 'x', host, now: 1 })).toEqual({
      ...state,
      backgroundTask: expect.objectContaining({ taskId: 'sh-1' }),
    });
  });

  it('returns a state without a running command unchanged', () => {
    const state = { exitCode: 0, isBackground: false, success: true };
    expect(withShellBackgroundTask(state, { command: 'x', host })).toBe(state);
  });
});

describe('settleShellBackgroundTask', () => {
  it('keeps a task that still runs', () => {
    const task = runningTask();
    expect(settleShellBackgroundTask(task, { running: true }, 9)).toBe(task);
  });

  it('keeps a task that already ended', () => {
    const task = runningTask({ endedAt: 5, status: 'completed' });
    expect(settleShellBackgroundTask(task, { exitCode: 1, running: false }, 9)).toBe(task);
  });

  it.each([
    ['completed', { exitCode: 0, running: false }],
    ['failed', { exitCode: 2, running: false }],
    ['failed', { error: 'spawn ENOENT', running: false }],
    ['stopped', { running: false, signal: 'SIGTERM' }],
    ['stopped', { running: false, stopped: true }],
    ['interrupted', { notFound: true, running: false }],
  ] as const)('ends as %s', (status, observation) => {
    expect(settleShellBackgroundTask(runningTask(), observation, 9)).toMatchObject({
      endedAt: 9,
      status,
    });
  });

  it('records the exit code', () => {
    expect(
      settleShellBackgroundTask(runningTask(), { exitCode: 3, running: false }, 9).exitCode,
    ).toBe(3);
  });
});

describe('observeCommandOutput', () => {
  it('reads a running command', () => {
    expect(observeCommandOutput({ running: true, success: true })).toEqual({ running: true });
  });

  it('reads an exit in either casing', () => {
    expect(observeCommandOutput({ exit_code: 1, running: false })).toMatchObject({
      exitCode: 1,
      running: false,
    });
    expect(observeCommandOutput({ exitCode: 0, running: false, signal: 'SIGKILL' })).toMatchObject({
      exitCode: 0,
      signal: 'SIGKILL',
    });
  });

  it('treats an unknown shell id as a process that is gone', () => {
    expect(
      observeCommandOutput({
        error: 'Shell ID sh-1 not found in this device process.',
        running: false,
        success: false,
      }),
    ).toEqual({
      error: 'Shell ID sh-1 not found in this device process.',
      notFound: true,
      running: false,
    });
  });

  it('reports nothing for a command another live device process owns', () => {
    expect(
      observeCommandOutput({
        error:
          'Shell ID sh-abc123-1a2b-4 belongs to another running device process (pid 14506); its output is not available here.',
        running: false,
        success: false,
      }),
    ).toBeUndefined();
  });

  it('falls back to the exit code when liveness is not reported', () => {
    expect(observeCommandOutput({ success: true })).toEqual({ running: true });
    const observation = observeCommandOutput({ exitCode: 0, success: true });
    expect(observation).toBeDefined();
    expect(observation!.running).toBe(false);
  });

  it('settles a signalled command without a running flag or exit code as stopped', () => {
    const observation = observeCommandOutput({ signal: 'SIGTERM', success: true });

    expect(observation).toEqual({ running: false, signal: 'SIGTERM' });
    expect(settleShellBackgroundTask(runningTask(), observation!, 2000)).toMatchObject({
      endedAt: 2000,
      status: 'stopped',
    });
  });

  it('returns nothing for a value that is not a command state', () => {
    expect(observeCommandOutput(undefined)).toBeUndefined();
    expect(observeCommandOutput('x')).toBeUndefined();
  });
});
