import type * as TypesModule from '@lobechat/types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { runHeteroTask } from './heteroTask';

const spawnMock = vi.hoisted(() => vi.fn());
const execFileSyncMock = vi.hoisted(() => vi.fn());
const notifyMutateMock = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
const prepareSpawnMock = vi.hoisted(() => vi.fn());
const resolveRemotePlatformRuntimeMock = vi.hoisted(() => vi.fn());

vi.mock('node:child_process', () => ({
  execFileSync: execFileSyncMock,
  spawn: spawnMock,
}));

vi.mock('node:fs', () => ({
  default: {
    mkdirSync: vi.fn(),
    readFileSync: vi.fn(() => {
      throw new Error('File not found');
    }),
    writeFileSync: vi.fn(),
  },
}));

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
  findOperationProcessGroups: vi.fn(),
}));

const taskStore: Record<string, any> = {};
vi.mock('../daemon/taskRegistry', () => ({
  getTask: vi.fn((id: string) => taskStore[id]),
  listTasks: vi.fn(() => Object.values(taskStore)),
  removeTask: vi.fn((id: string) => {
    delete taskStore[id];
  }),
  saveTask: vi.fn((entry: any) => {
    taskStore[entry.taskId] = entry;
  }),
}));

vi.mock('../api/client', () => ({
  getTrpcClient: vi.fn().mockResolvedValue({
    agentNotify: {
      notify: { mutate: notifyMutateMock },
    },
  }),
}));

vi.mock('../utils/logger', () => ({
  log: { error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}));

function makeMockStream() {
  return { on: vi.fn() };
}

function makeMockChild(pid = 9999) {
  return {
    on: vi.fn(),
    pid,
    stderr: makeMockStream(),
    stdout: makeMockStream(),
    unref: vi.fn(),
  };
}

describe.each(['openclaw', 'hermes'] as const)('runHeteroTask (%s) identity', (agentType) => {
  beforeEach(() => {
    vi.clearAllMocks();
    for (const key of Object.keys(taskStore)) delete taskStore[key];
    execFileSyncMock.mockReturnValue('/usr/local/bin/lh\n');
    spawnMock.mockReturnValue(makeMockChild());
    notifyMutateMock.mockResolvedValue(undefined);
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
    vi.stubEnv('LOBEHUB_JWT_FILE', '/tmp/ancestor-agent/jwt');

    await runHeteroTask({
      agentType,
      operationId: 'operation-current',
      prompt: 'hello',
      runToken: 'run-scoped-jwt',
      taskId: 'device-task-current',
      topicId: 'topic-current',
    });
    expect(spawnMock.mock.calls[0][2].env.LOBEHUB_JWT).toBe('run-scoped-jwt');
    expect(spawnMock.mock.calls[0][2].env.LOBEHUB_JWT_FILE).toBeUndefined();
    spawnMock.mockClear();
    await runHeteroTask({
      agentType,
      operationId: 'operation-older-server',
      prompt: 'hello',
      taskId: 'device-task-older-server',
      topicId: 'topic-other',
    });
    expect(spawnMock.mock.calls[0][2].env.LOBEHUB_JWT).toBeUndefined();
    expect(spawnMock.mock.calls[0][2].env.LOBEHUB_JWT_FILE).toBeUndefined();
  });
});
