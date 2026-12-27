import type * as TypesModule from '@lobechat/types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTrpcClient } from '../../api/client';
import { removeTask, saveTask } from '../../daemon/taskRegistry';
import { cancelHeteroTask, getUndeliveredTaskCount, runHeteroTask } from '../heteroTask';

// ─── Mocks ───

const spawnMock = vi.hoisted(() => vi.fn());
const execFileSyncMock = vi.hoisted(() => vi.fn());
const fsState = vi.hoisted(() => ({ content: undefined as string | undefined }));
const notifyMutateMock = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
const prepareSpawnMock = vi.hoisted(() => vi.fn());
const resolveRemotePlatformRuntimeMock = vi.hoisted(() => vi.fn());
const findOperationProcessGroupsMock = vi.hoisted(() => vi.fn());

vi.mock('node:child_process', () => ({
  execFileSync: execFileSyncMock,
  spawn: spawnMock,
}));

// The runner resolves every external agent through `resolveExternalAgent`; for the presets that
// is the catalog invocation plus the preset runtime these tests drive.
vi.mock('@lobechat/heterogeneous-agents/scanHost', async () => {
  const { EXTERNAL_AGENT_CONFIGS } = await vi.importActual<typeof TypesModule>('@lobechat/types');
  return {
    resolveExternalAgent: async (
      { externalAgentId, type }: { externalAgentId?: string; type: string },
      env: NodeJS.ProcessEnv,
    ) => {
      const preset = EXTERNAL_AGENT_CONFIGS.find((config) => config.type === type);
      if (!preset) return { available: false, error: `Unknown external agent: ${type}` };
      const runtime = await resolveRemotePlatformRuntimeMock(type, env);
      if (!runtime.available) return runtime;
      return { agentId: externalAgentId, available: true, invocation: preset.invocation, runtime };
    },
    resolveExternalAgentPresetRuntime: resolveRemotePlatformRuntimeMock,
  };
});

vi.mock('@lobechat/heterogeneous-agents/heteroExecProcess', () => ({
  findOperationProcessGroups: findOperationProcessGroupsMock,
}));

vi.mock('node:fs', () => ({
  default: {
    mkdirSync: vi.fn(),
    readFileSync: vi.fn(() => {
      if (fsState.content === undefined) throw new Error('File not found');
      return fsState.content;
    }),
    writeFileSync: vi.fn((_path: string, content: string) => {
      fsState.content = content;
    }),
  },
}));

// task registry — use real implementation backed by a temporary in-memory map
const taskStore: Record<string, any> = {};
vi.mock('../../daemon/taskRegistry', () => ({
  getTask: vi.fn((id: string) => taskStore[id]),
  listTasks: vi.fn(() => Object.values(taskStore)),
  removeTask: vi.fn((id: string) => {
    delete taskStore[id];
  }),
  saveTask: vi.fn((entry: any) => {
    taskStore[entry.taskId] = entry;
  }),
}));

vi.mock('../../api/client', () => ({
  getTrpcClient: vi.fn().mockResolvedValue({
    agentNotify: {
      notify: { mutate: notifyMutateMock },
    },
  }),
}));

const getTrpcClientMock = vi.mocked(getTrpcClient);

vi.mock('../../utils/logger', () => ({
  log: { error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}));

beforeEach(() => {
  resolveRemotePlatformRuntimeMock.mockImplementation(
    async (type: 'hermes' | 'openclaw', baseEnv: NodeJS.ProcessEnv) => ({
      available: true,
      execute: vi.fn(),
      prepareSpawn: (args: string[]) => prepareSpawnMock(type, args, baseEnv),
    }),
  );
  prepareSpawnMock.mockImplementation(
    async (type: 'hermes' | 'openclaw', args: string[], baseEnv: NodeJS.ProcessEnv) => ({
      args,
      command: `/resolved/bin/${type}`,
      env: {
        ...baseEnv,
        PATH: '/resolved/bin:/runtime/bin:/usr/bin',
      },
    }),
  );
});

// ─── Helpers ───

function resetTrpcClientMock() {
  notifyMutateMock.mockResolvedValue(undefined);
  getTrpcClientMock.mockImplementation(
    () =>
      Promise.resolve({
        agentNotify: { notify: { mutate: notifyMutateMock } },
      }) as ReturnType<typeof getTrpcClient>,
  );
}

function makeMockStream() {
  const listeners: Array<(chunk: Buffer) => void> = [];

  return {
    on: vi.fn((_event: string, cb: (chunk: Buffer) => void) => listeners.push(cb)),
    _emit: (content: string) => listeners.forEach((cb) => cb(Buffer.from(content))),
  };
}

function makeMockChild(pid = 9999) {
  const listeners: Record<string, Array<(...a: any[]) => void>> = {};
  return {
    on: vi.fn((event: string, cb: (...a: any[]) => void) => {
      (listeners[event] ??= []).push(cb);
    }),
    pid,
    stderr: makeMockStream(),
    stdout: makeMockStream(),
    unref: vi.fn(),
    _emit: (event: string, ...args: any[]) => listeners[event]?.forEach((cb) => cb(...args)),
  };
}

// ─── Tests ───

describe.each(['openclaw', 'hermes'] as const)('runHeteroTask (%s) identity', (agentType) => {
  beforeEach(() => {
    vi.clearAllMocks();
    for (const key of Object.keys(taskStore)) delete taskStore[key];
    execFileSyncMock.mockReturnValue('/usr/local/bin/lh\n');
    spawnMock.mockReturnValue(makeMockChild());
    resetTrpcClientMock();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it.each([
    { agentId: 'agent-current', inherited: false, workspaceId: 'workspace-current' },
    { agentId: 'agent-current', inherited: true, workspaceId: 'workspace-current' },
    { agentId: undefined, inherited: true, workspaceId: undefined },
  ])('isolates dispatched identity ($agentId, inherited=$inherited)', async (params) => {
    for (const key of [
      'AGENT_ID',
      'TOPIC_ID',
      'OPERATION_ID',
      'ASSISTANT_MESSAGE_ID',
      'TASK_ID',
      'WORKSPACE_ID',
    ]) {
      vi.stubEnv(`LOBEHUB_${key}`, params.inherited ? `ancestor-${key}` : undefined);
    }

    await runHeteroTask({
      agentId: params.agentId,
      agentType,
      operationId: 'operation-current',
      prompt: 'hello',
      taskId: 'device-task-current',
      topicId: 'topic-current',
      workspaceId: params.workspaceId,
    });

    expect(spawnMock).toHaveBeenCalledTimes(1);
    const env = spawnMock.mock.calls[0][2].env;
    expect(env.LOBEHUB_AGENT_ID).toBe(params.agentId);
    expect(env.LOBEHUB_TOPIC_ID).toBe('topic-current');
    expect(env.LOBEHUB_OPERATION_ID).toBe('operation-current');
    expect(env.LOBEHUB_WORKSPACE_ID).toBe(params.workspaceId);
    expect(env.LOBEHUB_ASSISTANT_MESSAGE_ID).toBeUndefined();
    expect(env.LOBEHUB_TASK_ID).toBeUndefined();
  });

  it("signs the agent in with its run's own token, never an inherited one", async () => {
    vi.stubEnv('LOBEHUB_JWT', 'owner-session-jwt');

    await runHeteroTask({
      agentType,
      operationId: 'operation-current',
      prompt: 'hello',
      runToken: 'run-scoped-jwt',
      taskId: 'device-task-current',
      topicId: 'topic-current',
    });
    expect(spawnMock.mock.calls[0][2].env.LOBEHUB_JWT).toBe('run-scoped-jwt');
    spawnMock.mockClear();
    await runHeteroTask({
      agentType,
      operationId: 'operation-older-server',
      prompt: 'hello',
      taskId: 'device-task-older-server',
      topicId: 'topic-other',
    });
    expect(spawnMock.mock.calls[0][2].env.LOBEHUB_JWT).toBeUndefined();
  });
});

describe('runHeteroTask (openclaw)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Clear task store
    for (const key of Object.keys(taskStore)) delete taskStore[key];
    execFileSyncMock.mockReturnValue('/usr/local/bin/lh\n');
    resetTrpcClientMock();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it.each([undefined, "'/home/agent/app tools/lh'"])(
    'injects the OpenClaw notify protocol with callback %s',
    async (notifyCommand) => {
      const command = notifyCommand ? 'wsl.exe' : 'openclaw';
      resolveRemotePlatformRuntimeMock.mockResolvedValueOnce({
        available: true,
        notifyCommand,
        prepareSpawn: async (args: string[]) => ({ args, command, env: {} }),
      });
      spawnMock.mockReturnValue(makeMockChild());

      await runHeteroTask({
        agentType: 'openclaw',
        operationId: 'op-1',
        prompt: 'what time is it',
        taskId: 'task-1',
        topicId: 'topic-1',
      });

      expect(spawnMock).toHaveBeenCalledTimes(1);
      const [spawnedCommand, args] = spawnMock.mock.calls[0] as [string, string[]];
      const message = args[args.indexOf('--message') + 1];
      expect(spawnedCommand).toBe(command);
      expect(message).toContain('what time is it');
      expect(message).toContain(
        `MSG_ID=$(${notifyCommand ?? '/usr/local/bin/lh'} notify --topic topic-1`,
      );
    },
  );

  it.each([
    {
      environmentAgentId: 'ops-default',
      expectedAgentId: 'researcher',
      platformAgentId: ' researcher ',
    },
    {
      environmentAgentId: 'ops-default',
      expectedAgentId: 'ops-default',
      platformAgentId: undefined,
    },
    {
      environmentAgentId: 'ops-default',
      expectedAgentId: 'ops-default',
      platformAgentId: '   ',
    },
    { environmentAgentId: '', expectedAgentId: 'main', platformAgentId: undefined },
  ])(
    'selects OpenClaw agent $expectedAgentId from platform config before environment fallback',
    async ({ environmentAgentId, expectedAgentId, platformAgentId }) => {
      vi.stubEnv('OPENCLAW_AGENT_ID', environmentAgentId);
      spawnMock.mockReturnValue(makeMockChild());

      await runHeteroTask({
        agentType: 'openclaw',
        operationId: 'op-agent-selection',
        platformAgentId,
        prompt: 'hello',
        taskId: 'task-agent-selection',
        topicId: 'topic-agent-selection',
      });

      const [, spawnArgs] = spawnMock.mock.calls[0] as [string, string[]];
      expect(spawnArgs[spawnArgs.indexOf('--agent') + 1]).toBe(expectedAgentId);
    },
  );

  it('always injects protocol even on the second turn of the same session', async () => {
    const child1 = makeMockChild(1111);
    const child2 = makeMockChild(2222);
    spawnMock.mockReturnValueOnce(child1).mockReturnValueOnce(child2);

    // First turn
    await runHeteroTask({
      agentType: 'openclaw',
      operationId: 'op-1',
      prompt: 'hello',
      taskId: 'task-1',
      topicId: 'topic-1',
    });
    // Simulate process exit so task is removed
    child1._emit('close', 0, null);

    // Second turn (same topicId)
    await runHeteroTask({
      agentType: 'openclaw',
      operationId: 'op-2',
      prompt: 'follow up',
      taskId: 'task-2',
      topicId: 'topic-1',
    });

    expect(spawnMock).toHaveBeenCalledTimes(2);
    for (const call of spawnMock.mock.calls) {
      const args = call[1] as string[];
      const msg = args[args.indexOf('--message') + 1];
      expect(msg).toContain('lh notify');
    }
  });

  it('kills an existing concurrent process for the same topicId before spawning', async () => {
    const killSpy = vi.spyOn(process, 'kill').mockImplementation(() => true);

    const child1 = makeMockChild(1111);
    spawnMock.mockReturnValueOnce(child1);
    await runHeteroTask({
      agentType: 'openclaw',
      operationId: 'op-1',
      prompt: 'msg1',
      taskId: 'task-1',
      topicId: 'topic-same',
    });
    // task-1 is still "running" (close not fired)

    const child2 = makeMockChild(2222);
    spawnMock.mockReturnValueOnce(child2);
    await runHeteroTask({
      agentType: 'openclaw',
      operationId: 'op-2',
      prompt: 'msg2',
      taskId: 'task-2',
      topicId: 'topic-same',
    });

    expect(killSpy).toHaveBeenCalledWith(1111, 'SIGTERM');
    expect(spawnMock).toHaveBeenCalledTimes(2);
  });

  it('isolates concurrent group members that share a topic', async () => {
    const killSpy = vi.spyOn(process, 'kill').mockImplementation(() => true);
    spawnMock.mockReturnValueOnce(makeMockChild(1111)).mockReturnValueOnce(makeMockChild(2222));

    await runHeteroTask({
      agentType: 'openclaw',
      operationId: 'op-child-1',
      parentOperationId: 'op-parent',
      prompt: 'member one',
      taskId: 'task-child-1',
      topicId: 'topic-shared',
    });
    await runHeteroTask({
      agentType: 'openclaw',
      operationId: 'op-child-2',
      parentOperationId: 'op-parent',
      prompt: 'member two',
      taskId: 'task-child-2',
      topicId: 'topic-shared',
    });

    expect(killSpy).not.toHaveBeenCalled();
    const firstArgs = spawnMock.mock.calls[0][1] as string[];
    const secondArgs = spawnMock.mock.calls[1][1] as string[];
    expect(firstArgs[firstArgs.indexOf('--session-id') + 1]).toBe('op-child-1');
    expect(secondArgs[secondArgs.indexOf('--session-id') + 1]).toBe('op-child-2');
    expect(saveTask).toHaveBeenLastCalledWith(
      expect.objectContaining({ parentOperationId: 'op-parent', taskId: 'task-child-2' }),
    );
  });

  it('does not kill processes for a different topicId', async () => {
    const killSpy = vi.spyOn(process, 'kill').mockImplementation(() => true);

    const child1 = makeMockChild(3333);
    spawnMock.mockReturnValueOnce(child1);
    await runHeteroTask({
      agentType: 'openclaw',
      operationId: 'op-1',
      prompt: 'a',
      taskId: 'task-a',
      topicId: 'topic-A',
    });

    const child2 = makeMockChild(4444);
    spawnMock.mockReturnValueOnce(child2);
    await runHeteroTask({
      agentType: 'openclaw',
      operationId: 'op-2',
      prompt: 'b',
      taskId: 'task-b',
      topicId: 'topic-B',
    });

    expect(killSpy).not.toHaveBeenCalled();
  });

  it('saves task entry with correct fields after spawn', async () => {
    const child = makeMockChild(5555);
    spawnMock.mockReturnValue(child);

    await runHeteroTask({
      agentId: 'agent-1',
      agentType: 'openclaw',
      operationId: 'op-x',
      prompt: 'test',
      taskId: 'task-x',
      topicId: 'topic-x',
    });

    expect(saveTask).toHaveBeenCalledWith(
      expect.objectContaining({
        agentType: 'openclaw',
        pid: 5555,
        taskId: 'task-x',
        topicId: 'topic-x',
      }),
    );
  });

  it('passes --session-id and --agent args to openclaw', async () => {
    const child = makeMockChild();
    spawnMock.mockReturnValue(child);

    await runHeteroTask({
      agentType: 'openclaw',
      operationId: 'op-1',
      prompt: 'hello',
      taskId: 'task-1',
      topicId: 'my-topic-id',
    });

    const [, spawnArgs] = spawnMock.mock.calls[0] as [string, string[]];
    expect(spawnArgs).toContain('--session-id');
    expect(spawnArgs[spawnArgs.indexOf('--session-id') + 1]).toBe('my-topic-id');
    expect(spawnArgs).toContain('--agent');
    expect(spawnArgs).toContain('--local');
  });

  it('spawns the resolved OpenClaw executable with its recovered PATH', async () => {
    const child = makeMockChild();
    spawnMock.mockReturnValue(child);

    await runHeteroTask({
      agentType: 'openclaw',
      operationId: 'op-resolved',
      prompt: 'hello',
      taskId: 'task-resolved',
      topicId: 'topic-resolved',
    });

    expect(resolveRemotePlatformRuntimeMock).toHaveBeenCalledWith(
      'openclaw',
      expect.objectContaining({ LOBEHUB_OPERATION_ID: 'op-resolved' }),
    );
    expect(prepareSpawnMock).toHaveBeenCalledWith(
      'openclaw',
      expect.any(Array),
      expect.objectContaining({ LOBEHUB_OPERATION_ID: 'op-resolved' }),
    );
    expect(spawnMock).toHaveBeenCalledWith(
      '/resolved/bin/openclaw',
      expect.any(Array),
      expect.objectContaining({
        env: expect.objectContaining({ PATH: '/resolved/bin:/runtime/bin:/usr/bin' }),
      }),
    );
  });

  it('removes task and ignores already-exited process when killing concurrent task', async () => {
    const killSpy = vi.spyOn(process, 'kill').mockImplementation(() => {
      throw new Error('No such process');
    });

    const child1 = makeMockChild(7777);
    spawnMock.mockReturnValueOnce(child1);
    await runHeteroTask({
      agentType: 'openclaw',
      operationId: 'op-1',
      prompt: 'msg1',
      taskId: 'task-1',
      topicId: 'topic-gone',
    });

    const child2 = makeMockChild(8888);
    spawnMock.mockReturnValueOnce(child2);
    // Should not throw even though kill fails
    await expect(
      runHeteroTask({
        agentType: 'openclaw',
        operationId: 'op-2',
        prompt: 'msg2',
        taskId: 'task-2',
        topicId: 'topic-gone',
      }),
    ).resolves.not.toThrow();

    expect(removeTask).toHaveBeenCalledWith('task-1');
    killSpy.mockRestore();
  });

  it('threads workspaceId into the saved task entry and the spawned child env', async () => {
    const child = makeMockChild(6666);
    spawnMock.mockReturnValue(child);

    await runHeteroTask({
      agentId: 'agent-ws',
      agentType: 'openclaw',
      operationId: 'op-ws',
      prompt: 'workspace dispatch',
      taskId: 'task-ws',
      topicId: 'topic-ws',
      workspaceId: 'ws-42',
    });

    expect(saveTask).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: 'ws-42' }));

    const [, , spawnOpts] = spawnMock.mock.calls[0] as [
      string,
      string[],
      { env: NodeJS.ProcessEnv },
    ];
    expect(spawnOpts.env.LOBEHUB_OPERATION_ID).toBe('op-ws');
    expect(spawnOpts.env.LOBEHUB_WORKSPACE_ID).toBe('ws-42');
  });

  it('passes workspaceId to getTrpcClient when the close handler auto-notifies', async () => {
    const child = makeMockChild(7777);
    spawnMock.mockReturnValue(child);

    await runHeteroTask({
      agentId: 'agent-ws',
      agentType: 'openclaw',
      operationId: 'op-ws-2',
      prompt: 'ws prompt',
      taskId: 'task-ws-2',
      topicId: 'topic-ws-2',
      workspaceId: 'ws-99',
    });

    getTrpcClientMock.mockClear();
    // Abnormal exit triggers sendAutoNotify + sendDoneSignal — both must scope
    // to the dispatching workspace or agentNotify resolves the topic in
    // personal mode and 404s.
    child._emit('close', 1, null);
    // Await microtask drain so the close-handler promise chain settles.
    await new Promise((r) => setImmediate(r));

    expect(getTrpcClientMock.mock.calls.length).toBeGreaterThan(0);
    for (const call of getTrpcClientMock.mock.calls) {
      expect(call[0]).toBe('ws-99');
    }
  });

  it('counts a finished task until its reply and end signal are delivered', async () => {
    const child = makeMockChild(7799);
    spawnMock.mockReturnValue(child);
    await runHeteroTask({
      agentType: 'openclaw',
      operationId: 'op-delivery',
      prompt: 'answer me',
      taskId: 'task-delivery',
      topicId: 'topic-delivery',
    });
    expect(getUndeliveredTaskCount()).toBe(0);

    const deliveries: (() => void)[] = [];
    notifyMutateMock.mockImplementation(
      () => new Promise<void>((resolve) => deliveries.push(resolve)),
    );
    child._emit('close', 1, null);
    for (const delivered of [0, 1]) {
      await vi.waitFor(() => expect(deliveries).toHaveLength(delivered + 1));
      expect(getUndeliveredTaskCount()).toBe(1);
      deliveries[delivered]();
    }
    await vi.waitFor(() => expect(getUndeliveredTaskCount()).toBe(0));
  });

  it('reports a signal exit as a cancelled terminal signal', async () => {
    const child = makeMockChild(7788);
    spawnMock.mockReturnValue(child);

    await runHeteroTask({
      agentType: 'openclaw',
      operationId: 'op-cancelled',
      prompt: 'cancel me',
      taskId: 'task-cancelled',
      topicId: 'topic-cancelled',
    });

    child._emit('close', null, 'SIGINT');
    await new Promise((resolve) => setImmediate(resolve));

    expect(notifyMutateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        cancelled: true,
        done: true,
        operationId: 'op-cancelled',
        role: 'assistant',
        topicId: 'topic-cancelled',
      }),
    );
  });
});

describe('runHeteroTask retry ownership', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    fsState.content = undefined;
    for (const key of Object.keys(taskStore)) delete taskStore[key];
    execFileSyncMock.mockReturnValue('/usr/local/bin/lh\n');
    resetTrpcClientMock();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each(['openclaw', 'hermes'] as const)(
    'ignores the stale %s close callback after an exact task retry',
    async (agentType) => {
      const killSpy = vi.spyOn(process, 'kill').mockImplementation(() => true);
      const oldChild = makeMockChild(1111);
      const replacementChild = makeMockChild(2222);
      spawnMock.mockReturnValueOnce(oldChild).mockReturnValueOnce(replacementChild);

      await runHeteroTask({
        agentType,
        operationId: 'op-old',
        prompt: 'first attempt',
        taskId: 'task-retry',
        topicId: 'topic-retry',
      });
      await runHeteroTask({
        agentType,
        operationId: 'op-replacement',
        prompt: 'retry',
        taskId: 'task-retry',
        topicId: 'topic-retry',
      });

      expect(killSpy).toHaveBeenCalledWith(1111, 'SIGTERM');
      expect(taskStore['task-retry']).toEqual(expect.objectContaining({ pid: 2222 }));

      oldChild._emit('close', null, 'SIGTERM');
      await new Promise((resolve) => setImmediate(resolve));

      expect(taskStore['task-retry']).toEqual(expect.objectContaining({ pid: 2222 }));
      expect(getTrpcClientMock).not.toHaveBeenCalled();
      expect(notifyMutateMock).not.toHaveBeenCalled();
    },
  );
});

describe('runHeteroTask (hermes)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    fsState.content = undefined;
    for (const key of Object.keys(taskStore)) delete taskStore[key];
    execFileSyncMock.mockReturnValue('/usr/local/bin/lh\n');
    resetTrpcClientMock();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('relays stdout intact and saves the final session id from stderr', async () => {
    const child = makeMockChild();
    spawnMock.mockReturnValue(child);

    await runHeteroTask({
      agentType: 'hermes',
      operationId: 'op-hermes-1',
      prompt: 'hello',
      taskId: 'task-hermes-1',
      topicId: 'topic-hermes',
    });

    const [, , spawnOptions] = spawnMock.mock.calls[0] as [string, string[], { stdio: string[] }];
    expect(spawnOptions.stdio).toEqual(['ignore', 'pipe', 'pipe']);

    child.stdout._emit('session_id: part of the final answer\nHello from Hermes\n');
    child.stderr._emit(
      'Resuming session metadata...\r\nsession_id: session-before-compaction\r\n' +
        'Context compacted\r\nsession_id: session-continuation\r\n',
    );
    child._emit('close', 0, null);
    await new Promise((resolve) => setImmediate(resolve));

    expect(notifyMutateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        content: 'session_id: part of the final answer\nHello from Hermes',
        topicId: 'topic-hermes',
      }),
    );
    // One map for every external agent that captures its own session id, keyed by agent type.
    expect(JSON.parse(fsState.content!)).toEqual({
      'hermes:topic-hermes': 'session-continuation',
    });
  });

  it('spawns the resolved Hermes executable with its recovered PATH', async () => {
    const child = makeMockChild();
    spawnMock.mockReturnValue(child);

    await runHeteroTask({
      agentType: 'hermes',
      operationId: 'op-resolved',
      prompt: 'hello',
      taskId: 'task-resolved',
      topicId: 'topic-resolved',
    });

    expect(resolveRemotePlatformRuntimeMock).toHaveBeenCalledWith(
      'hermes',
      expect.objectContaining({ LOBEHUB_OPERATION_ID: 'op-resolved' }),
    );
    expect(prepareSpawnMock).toHaveBeenCalledWith(
      'hermes',
      ['chat', '--query', 'hello', '--quiet', '--accept-hooks'],
      expect.objectContaining({ LOBEHUB_OPERATION_ID: 'op-resolved' }),
    );
    expect(spawnMock).toHaveBeenCalledWith(
      '/resolved/bin/hermes',
      expect.any(Array),
      expect.objectContaining({
        env: expect.objectContaining({ PATH: '/resolved/bin:/runtime/bin:/usr/bin' }),
      }),
    );
  });

  it('resumes the saved session and replaces it with a continuation id', async () => {
    const firstChild = makeMockChild(1001);
    const secondChild = makeMockChild(1002);
    const thirdChild = makeMockChild(1003);
    spawnMock
      .mockReturnValueOnce(firstChild)
      .mockReturnValueOnce(secondChild)
      .mockReturnValueOnce(thirdChild);

    await runHeteroTask({
      agentType: 'hermes',
      operationId: 'op-1',
      prompt: 'remember this',
      taskId: 'task-1',
      topicId: 'topic-multi-turn',
    });
    firstChild.stderr._emit('session_id: session-a\n');
    firstChild._emit('close', 0, null);

    await runHeteroTask({
      agentType: 'hermes',
      operationId: 'op-2',
      prompt: 'what did I say?',
      taskId: 'task-2',
      topicId: 'topic-multi-turn',
    });
    expect(spawnMock.mock.calls[1][1]).toEqual([
      'chat',
      '--query',
      'what did I say?',
      '--quiet',
      '--accept-hooks',
      '--resume',
      'session-a',
    ]);

    secondChild.stderr._emit('session_id: session-continuation\n');
    secondChild._emit('close', 0, null);

    await runHeteroTask({
      agentType: 'hermes',
      operationId: 'op-3',
      prompt: 'continue',
      taskId: 'task-3',
      topicId: 'topic-multi-turn',
    });
    expect(spawnMock.mock.calls[2][1]).toContain('session-continuation');
  });

  it('still relays a successful response when stderr has no session id', async () => {
    const child = makeMockChild();
    spawnMock.mockReturnValue(child);

    await runHeteroTask({
      agentType: 'hermes',
      operationId: 'op-no-session',
      prompt: 'hello',
      taskId: 'task-no-session',
      topicId: 'topic-no-session',
    });
    child.stdout._emit('Successful response\n');
    child.stderr._emit('Provider diagnostic only\n');
    child._emit('close', 0, null);
    await new Promise((resolve) => setImmediate(resolve));

    expect(notifyMutateMock).toHaveBeenCalledWith(
      expect.objectContaining({ content: 'Successful response' }),
    );
    expect(fsState.content).toBeUndefined();
  });
});

// ─── cancelHeteroTask: process-group kill regression ───
// When a local CLI agent (devin/claude-code/codex/…) is dispatched through
// `lh connect`, the spawned child runs in its own process group. The cancel
// handler must signal the whole group (negative PID) so the CLI wrapper, the
// ACP client, and any agent subprocesses all receive the signal — not just
// the top-level node wrapper.

describe('cancelHeteroTask (process-group kill)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    for (const key of Object.keys(taskStore)) delete taskStore[key];
    resetTrpcClientMock();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('signals the whole process group via negative PID on Unix', async () => {
    let groupAlive = true;
    const killSpy = vi.spyOn(process, 'kill').mockImplementation((_pid, signal) => {
      if (signal === 'SIGINT') groupAlive = false;
      if (signal === 0 && !groupAlive) {
        throw Object.assign(new Error('No such process'), { code: 'ESRCH' });
      }
      return true;
    });
    // Simulate a registered local CLI agent task.
    taskStore['op-cli-cancel'] = {
      agentType: 'devin',
      operationId: 'op-cli-cancel',
      pid: 4242,
      startedAt: new Date().toISOString(),
      taskId: 'op-cli-cancel',
      topicId: 'tpc-cli',
    };

    const result = await cancelHeteroTask({ signal: 'SIGINT', taskId: 'op-cli-cancel' });

    expect(killSpy).toHaveBeenCalledWith(-4242, 'SIGINT');
    expect(result).toEqual({
      exited: true,
      pid: 4242,
      signal: 'SIGINT',
      taskId: 'op-cli-cancel',
    });
    killSpy.mockRestore();
  });

  it.each([
    ['antigravity', false],
    ['openclaw', true],
  ])(
    'for a %s run already gone, posts the closing notify only for platform agents',
    async (agentType, notifies) => {
      vi.spyOn(process, 'kill').mockImplementation(() => {
        throw Object.assign(new Error('No such process'), { code: 'ESRCH' });
      });
      taskStore['op-gone'] = {
        agentType,
        operationId: 'op-gone',
        pid: 4343,
        startedAt: new Date().toISOString(),
        taskId: 'op-gone',
        topicId: 'tpc-gone',
      };

      const result = await cancelHeteroTask({ signal: 'SIGINT', taskId: 'op-gone' });

      expect(result).toMatchObject({ exited: true, taskId: 'op-gone' });
      expect(taskStore['op-gone']).toBeUndefined();
      // A CLI run streams into its own assistant message; a notify would overwrite it.
      expect(notifyMutateMock).toHaveBeenCalledTimes(notifies ? 1 : 0);
    },
  );

  it('kills the persisted process tree with taskkill on Windows', async () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32');
    let exitHandler: ((code: number) => void) | undefined;
    spawnMock.mockReturnValue({
      once: vi.fn((event: string, handler: (code: number) => void) => {
        if (event === 'exit') exitHandler = handler;
      }),
    });
    taskStore['op-windows-cancel'] = {
      agentType: 'codex',
      operationId: 'op-windows-cancel',
      pid: 4242,
      startedAt: new Date().toISOString(),
      taskId: 'op-windows-cancel',
      topicId: 'tpc-cli',
    };

    const cancellation = cancelHeteroTask({ signal: 'SIGINT', taskId: 'op-windows-cancel' });
    await vi.waitFor(() => expect(exitHandler).toBeDefined());
    exitHandler?.(0);

    await expect(cancellation).resolves.toEqual({
      exited: true,
      pid: 4242,
      signal: 'SIGINT',
      taskId: 'op-windows-cancel',
    });
    expect(spawnMock).toHaveBeenCalledWith('taskkill', ['/pid', '4242', '/T', '/F'], {
      stdio: 'ignore',
      windowsHide: true,
    });
  });

  it('still escalates after the wrapper exits and removes its registry entry', async () => {
    vi.useFakeTimers();
    let groupAlive = true;
    const killSpy = vi.spyOn(process, 'kill').mockImplementation((_pid, signal) => {
      if (signal === 'SIGKILL') groupAlive = false;
      if (signal === 0 && !groupAlive) {
        throw Object.assign(new Error('No such process'), { code: 'ESRCH' });
      }
      return true;
    });
    taskStore['op-cli-orphan'] = {
      agentType: 'devin',
      operationId: 'op-cli-orphan',
      pid: 4343,
      startedAt: new Date().toISOString(),
      taskId: 'op-cli-orphan',
      topicId: 'tpc-cli',
    };

    try {
      const cancellation = cancelHeteroTask({ signal: 'SIGINT', taskId: 'op-cli-orphan' });
      await Promise.resolve();
      removeTask('op-cli-orphan');
      await vi.advanceTimersByTimeAsync(2_000);
      const result = await cancellation;

      expect(killSpy).toHaveBeenCalledWith(-4343, 'SIGINT');
      expect(killSpy).toHaveBeenCalledWith(-4343, 'SIGKILL');
      expect(result).toEqual({
        exited: true,
        pid: 4343,
        signal: 'SIGINT',
        taskId: 'op-cli-orphan',
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('reports an unconfirmed cancellation when the group survives SIGKILL', async () => {
    vi.useFakeTimers();
    const killSpy = vi.spyOn(process, 'kill').mockImplementation(() => true);
    taskStore['op-cli-stuck'] = {
      agentType: 'codex',
      operationId: 'op-cli-stuck',
      pid: 4444,
      startedAt: new Date().toISOString(),
      taskId: 'op-cli-stuck',
      topicId: 'tpc-cli',
    };

    try {
      const cancellation = cancelHeteroTask({ signal: 'SIGINT', taskId: 'op-cli-stuck' });
      await vi.advanceTimersByTimeAsync(5_100);

      await expect(cancellation).resolves.toEqual({
        exited: false,
        pid: 4444,
        signal: 'SIGINT',
        taskId: 'op-cli-stuck',
      });
      expect(killSpy).toHaveBeenCalledWith(-4444, 'SIGKILL');
    } finally {
      vi.useRealTimers();
    }
  });

  it('confirms the exit when no process for the operation is left on the device', async () => {
    findOperationProcessGroupsMock.mockResolvedValue([]);

    const result = await cancelHeteroTask({
      heteroType: 'claude-code',
      signal: 'SIGINT',
      taskId: 'op-missing',
    });

    expect(findOperationProcessGroupsMock).toHaveBeenCalledWith('op-missing');
    expect(result).toEqual({
      exited: true,
      reason: 'not_found',
      success: true,
      taskId: 'op-missing',
    });
  });

  it('terminates an orphaned wrapper the registries no longer track', async () => {
    findOperationProcessGroupsMock.mockResolvedValue([6161]);
    let groupAlive = true;
    const killSpy = vi.spyOn(process, 'kill').mockImplementation((_pid, signal) => {
      if (signal === 'SIGINT') groupAlive = false;
      if (signal === 0 && !groupAlive) {
        throw Object.assign(new Error('No such process'), { code: 'ESRCH' });
      }
      return true;
    });

    const result = await cancelHeteroTask({
      heteroType: 'claude-code',
      signal: 'SIGINT',
      taskId: 'op-orphan',
    });

    expect(killSpy).toHaveBeenCalledWith(-6161, 'SIGINT');
    expect(result).toEqual({
      exited: true,
      pids: [6161],
      reason: 'orphan_terminated',
      signal: 'SIGINT',
      success: true,
      taskId: 'op-orphan',
    });
  });

  it.each(['openclaw', 'hermes'] as const)(
    'still stops a %s group whose leader closed before a detached child',
    async (agentType) => {
      execFileSyncMock.mockReturnValue('/usr/local/bin/lh\n');
      const child = makeMockChild(7171);
      spawnMock.mockReturnValue(child);
      await runHeteroTask({
        agentType,
        operationId: `op-${agentType}-leader-closed`,
        prompt: 'hello',
        taskId: `op-${agentType}-leader-closed`,
        topicId: 'tpc-platform',
      });
      // The leader closes cleanly, but its detached tool child keeps the group alive.
      child._emit('close', 0, null);
      findOperationProcessGroupsMock.mockResolvedValue([]);
      let groupAlive = true;
      const killSpy = vi.spyOn(process, 'kill').mockImplementation((_pid, signal) => {
        if (signal === 'SIGINT') groupAlive = false;
        if (signal === 0 && !groupAlive) {
          throw Object.assign(new Error('No such process'), { code: 'ESRCH' });
        }
        return true;
      });

      const result = await cancelHeteroTask({
        heteroType: agentType,
        signal: 'SIGINT',
        taskId: `op-${agentType}-leader-closed`,
      });

      expect(killSpy).toHaveBeenCalledWith(-7171, 'SIGINT');
      expect(result).toMatchObject({
        exited: true,
        pids: [7171],
        reason: 'orphan_terminated',
        success: true,
      });

      // The confirmed group is forgotten: a later stop never signals its id
      // again, and with nothing left to prove the run gone it stays unconfirmed.
      killSpy.mockClear();
      groupAlive = true;
      await expect(
        cancelHeteroTask({
          heteroType: agentType,
          signal: 'SIGINT',
          taskId: `op-${agentType}-leader-closed`,
        }),
      ).resolves.toMatchObject({ success: false });
      expect(killSpy).not.toHaveBeenCalled();
    },
  );

  it('does not confirm an orphan it is not permitted to signal', async () => {
    findOperationProcessGroupsMock.mockResolvedValue([6363]);
    vi.spyOn(process, 'kill').mockImplementation(() => {
      throw Object.assign(new Error('Operation not permitted'), { code: 'EPERM' });
    });

    const result = await cancelHeteroTask({
      heteroType: 'claude-code',
      signal: 'SIGINT',
      taskId: 'op-orphan-eperm',
    });

    expect(result).toMatchObject({ exited: false, reason: 'orphan_alive', success: false });
  });

  it('reports an unconfirmed cancellation when an orphan survives SIGKILL', async () => {
    vi.useFakeTimers();
    findOperationProcessGroupsMock.mockResolvedValue([6262]);
    const killSpy = vi.spyOn(process, 'kill').mockImplementation(() => true);

    try {
      const cancellation = cancelHeteroTask({
        heteroType: 'claude-code',
        signal: 'SIGINT',
        taskId: 'op-orphan-stuck',
      });
      await vi.advanceTimersByTimeAsync(5_100);

      await expect(cancellation).resolves.toEqual({
        exited: false,
        pids: [6262],
        reason: 'orphan_alive',
        signal: 'SIGINT',
        success: false,
        taskId: 'op-orphan-stuck',
      });
      expect(killSpy).toHaveBeenCalledWith(-6262, 'SIGKILL');
    } finally {
      vi.useRealTimers();
    }
  });

  it('kills groups the wrapper detached once the wrapper is gone', async () => {
    // A live wrapper is matched by argv; the detached Codex app-server only
    // shows up through its environment after the wrapper exits.
    findOperationProcessGroupsMock.mockResolvedValueOnce([6001]).mockResolvedValueOnce([7001]);
    const alive = new Set([6001, 7001]);
    const killSpy = vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
      const group = Math.abs(pid);
      if (signal === 'SIGINT' || signal === 'SIGKILL') alive.delete(group);
      if (signal === 0 && !alive.has(group)) {
        throw Object.assign(new Error('No such process'), { code: 'ESRCH' });
      }
      return true;
    });

    const result = await cancelHeteroTask({
      heteroType: 'codex',
      signal: 'SIGINT',
      taskId: 'op-codex',
    });

    expect(findOperationProcessGroupsMock).toHaveBeenCalledTimes(2);
    expect(killSpy).toHaveBeenCalledWith(-7001, 'SIGKILL');
    expect(result).toEqual({
      exited: true,
      pids: [6001, 7001],
      reason: 'orphan_terminated',
      signal: 'SIGINT',
      success: true,
      taskId: 'op-codex',
    });
  });

  it('does not confirm the exit when the recheck cannot read the process table', async () => {
    findOperationProcessGroupsMock
      .mockResolvedValueOnce([6001])
      .mockRejectedValueOnce(new Error('ps timed out'));
    vi.spyOn(process, 'kill').mockImplementation((_pid, signal) => {
      if (signal === 0) throw Object.assign(new Error('No such process'), { code: 'ESRCH' });
      return true;
    });

    const result = await cancelHeteroTask({
      heteroType: 'codex',
      signal: 'SIGINT',
      taskId: 'op-recheck',
    });

    expect(result).toMatchObject({ exited: false, reason: 'lookup_failed', success: false });
  });

  it('does not confirm the exit when the process table cannot be read', async () => {
    findOperationProcessGroupsMock.mockRejectedValue(new Error('ps failed'));

    const result = await cancelHeteroTask({
      heteroType: 'claude-code',
      signal: 'SIGINT',
      taskId: 'op-unknown',
    });

    expect(result).toEqual({
      exited: false,
      message: 'Could not inspect running processes for taskId: op-unknown',
      reason: 'lookup_failed',
      success: false,
      taskId: 'op-unknown',
    });
  });

  it.each([
    { heteroType: 'openclaw', label: 'a platform agent the daemon no longer remembers' },
    { heteroType: undefined, label: 'a run of unknown type (older server)' },
  ])('keeps the unconfirmed answer for $label', async ({ heteroType }) => {
    findOperationProcessGroupsMock.mockResolvedValue([]);

    const result = await cancelHeteroTask({ heteroType, signal: 'SIGINT', taskId: 'op-direct' });

    expect(findOperationProcessGroupsMock).not.toHaveBeenCalled();
    expect(result).toEqual({ message: 'No task found with taskId: op-direct', success: false });
  });

  it('keeps the unconfirmed answer on Windows, which has no process lookup', async () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32');

    const result = await cancelHeteroTask({ signal: 'SIGINT', taskId: 'op-missing' });

    expect(findOperationProcessGroupsMock).not.toHaveBeenCalled();
    expect(result).toEqual({
      message: 'No task found with taskId: op-missing',
      success: false,
    });
  });
});
