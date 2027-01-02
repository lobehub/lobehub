import type { HeteroBackgroundTask } from '@lobechat/heterogeneous-agents';
import { describe, expect, it } from 'vitest';

import {
  collectBackgroundTasks,
  findLiveOperation,
  groupBackgroundTasks,
  locateToolCall,
  outputDirectoryOf,
  resolveStopRoute,
} from './backgroundTaskList';

const task = (overrides: Partial<HeteroBackgroundTask> = {}): HeteroBackgroundTask => ({
  description: 'ping',
  operationId: 'op-live',
  startedAt: 100,
  status: 'running',
  taskId: 't-1',
  toolName: 'Bash',
  ...overrides,
});

const toolMessage = (id: string, backgroundTask?: unknown) => ({
  id,
  pluginState: backgroundTask ? { backgroundTask } : undefined,
  role: 'tool',
  tool_call_id: `call-${id}`,
});

const isLive = (operationId: string | undefined) => operationId === 'op-live';

describe('collectBackgroundTasks', () => {
  it('lists tool messages that carry a task, newest first', () => {
    const items = collectBackgroundTasks(
      [
        toolMessage('a', task({ startedAt: 100, taskId: 'a' })),
        { id: 'assistant', role: 'assistant' },
        toolMessage('plain'),
        toolMessage('b', task({ endedAt: 500, status: 'completed', taskId: 'b' })),
        toolMessage('c', task({ startedAt: 300, taskId: 'c' })),
      ],
      isLive,
    );

    expect(items.map((item) => item.task.taskId)).toEqual(['b', 'c', 'a']);
    expect(items[0]).toMatchObject({ messageId: 'b', toolCallId: 'call-b' });
  });

  it('shows a running task whose run is gone as interrupted', () => {
    const [item] = collectBackgroundTasks(
      [toolMessage('a', task({ operationId: 'op-dead' }))],
      isLive,
    );
    expect(item.status).toBe('interrupted');
    expect(item.task.status).toBe('running');
  });

  it('keeps a finished task as reported, live run or not', () => {
    const [item] = collectBackgroundTasks(
      [toolMessage('a', task({ operationId: 'op-dead', status: 'stopped' }))],
      isLive,
    );
    expect(item.status).toBe('stopped');
  });

  it('skips malformed snapshots', () => {
    expect(
      collectBackgroundTasks(
        [
          toolMessage('a', { status: 'running' }),
          toolMessage('b', task({ status: 'weird' as any })),
        ],
        isLive,
      ),
    ).toEqual([]);
  });
});

describe('collectBackgroundTasks with shell commands', () => {
  const shellTask = {
    description: 'dev server',
    host: { kind: 'sandbox' },
    startedAt: 100,
    status: 'running',
    taskId: 'cmd-1',
    taskType: 'shell',
    toolName: 'runCommand',
  };

  it('keeps a shell command running after the run that started it ended', () => {
    const [item] = collectBackgroundTasks([toolMessage('a', shellTask)], isLive);

    expect(item.status).toBe('running');
    expect(item.shell).toEqual(shellTask);
  });

  it('ends a shell command a later output check saw finish', () => {
    const [item] = collectBackgroundTasks(
      [
        toolMessage('a', shellTask),
        {
          createdAt: 900,
          id: 'b',
          plugin: {
            apiName: 'getCommandOutput',
            arguments: JSON.stringify({ commandId: 'cmd-1' }),
            identifier: 'lobe-cloud-sandbox',
          },
          pluginState: { exitCode: 0, running: false },
          role: 'tool',
          tool_call_id: 'call-b',
        },
      ],
      isLive,
    );

    expect(item).toMatchObject({ status: 'completed', task: { endedAt: 900 } });
  });

  it('treats a shell snapshot without a host as a plain task', () => {
    const { host: _, ...withoutHost } = shellTask;
    expect(collectBackgroundTasks([toolMessage('a', { ...withoutHost })], isLive)).toHaveLength(1);
    expect(
      collectBackgroundTasks([toolMessage('a', { ...withoutHost })], isLive)[0].shell,
    ).toBeUndefined();
  });
});

describe('groupBackgroundTasks', () => {
  const items = collectBackgroundTasks(
    [
      toolMessage('run', task({ taskId: 'run' })),
      toolMessage('ok', task({ endedAt: 1000, status: 'completed', taskId: 'ok' })),
      toolMessage('bad', task({ endedAt: 1001, status: 'failed', taskId: 'bad' })),
      toolMessage('halt', task({ endedAt: 1002, status: 'stopped', taskId: 'halt' })),
    ],
    isLive,
  );

  it('keeps failed tasks in view and folds the ones that ended as asked', () => {
    const groups = groupBackgroundTasks(items);
    const ids = (list: typeof items) => list.map((item) => item.task.taskId).sort();
    expect(ids(groups.running)).toEqual(['run']);
    expect(ids(groups.attention)).toEqual(['bad']);
    expect(ids(groups.settled)).toEqual(['halt', 'ok']);
  });
});

describe('resolveStopRoute', () => {
  const operations = [
    { id: 'local-op', metadata: {}, status: 'running' },
    { id: 'gw-local', metadata: { serverOperationId: 'server-op' }, status: 'running' },
    { id: 'done-op', metadata: { serverOperationId: 'old-server-op' }, status: 'completed' },
  ];

  it('stops through this window when it hosts the session', () => {
    expect(resolveStopRoute(operations, 'local-op', true)).toBe('local');
  });

  it('stops through the server for a server-hosted run', () => {
    expect(resolveStopRoute(operations, 'server-op', false)).toBe('server');
  });

  it('offers nothing for a local CLI spawn or a finished run', () => {
    expect(resolveStopRoute(operations, 'local-op', false)).toBeUndefined();
    expect(resolveStopRoute(operations, 'old-server-op', false)).toBeUndefined();
    expect(resolveStopRoute(operations, undefined, false)).toBeUndefined();
  });

  it('finds a live run by local or server id', () => {
    expect(findLiveOperation(operations, 'server-op')?.id).toBe('gw-local');
    expect(findLiveOperation(operations, 'done-op')).toBeUndefined();
  });
});

describe('outputDirectoryOf', () => {
  it('returns the parent directory', () => {
    expect(outputDirectoryOf('/tmp/claude/tasks/b1.output')).toBe('/tmp/claude/tasks');
    expect(outputDirectoryOf('C:\\tmp\\b1.output')).toBe('C:\\tmp');
  });
});

describe('locateToolCall', () => {
  it('finds the assistant group that renders the tool call', () => {
    const messages = [
      { id: 'user-1' },
      { children: [{ id: 'block-1', tools: [{ id: 'call-other' }] }], id: 'group-1' },
      {
        children: [{ id: 'block-2' }, { id: 'block-3', tools: [{ id: 'call-bash' }] }],
        id: 'group-2',
      },
    ];
    expect(locateToolCall(messages, 'call-bash')).toEqual({ elementId: 'group-2', index: 2 });
  });

  it('finds a plain assistant message carrying the tool', () => {
    expect(locateToolCall([{ id: 'a', tools: [{ id: 'call-bash' }] }], 'call-bash')).toEqual({
      elementId: 'a',
      index: 0,
    });
  });

  it('returns nothing for a call not displayed', () => {
    expect(locateToolCall([{ id: 'a' }], 'call-bash')).toBeUndefined();
  });
});
