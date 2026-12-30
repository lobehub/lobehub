import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { Command } from 'commander';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { registerLifecycleCommands } from './lifecycle';

const { client, followAgentRun, pollAgentRunStatus } = vi.hoisted(() => ({
  client: {
    task: {
      addComment: { mutate: vi.fn() },
      find: { query: vi.fn() },
      heartbeat: { mutate: vi.fn() },
      run: { mutate: vi.fn() },
      skipRun: { mutate: vi.fn() },
      update: { mutate: vi.fn() },
      updateStatus: { mutate: vi.fn() },
    },
    topic: { getTopicDetail: { query: vi.fn() } },
  },
  followAgentRun: vi.fn(),
  pollAgentRunStatus: vi.fn(),
}));

vi.mock('../../api/client', () => ({ getTrpcClient: vi.fn(async () => client) }));
vi.mock('../agent/followRun', () => ({ followAgentRun }));
vi.mock('../agent/runStatus', () => ({
  RUN_POLL_INTERVAL_MS: 10_000,
  pollAgentRunStatus,
}));
vi.mock('../../utils/logger', () => ({
  log: { error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}));

const createProgram = () => {
  const program = new Command();
  program.exitOverride();
  registerLifecycleCommands(program.command('task'));
  return program;
};

describe('task comment attribution', () => {
  const comment = () =>
    createProgram().parseAsync(['node', 'test', 'task', 'comment', 'T-1', '-m', 'Sync finished']);

  beforeEach(() => {
    vi.stubEnv('LOBEHUB_AGENT_ID', '');
    vi.stubEnv('LOBEHUB_TOPIC_ID', '');
    vi.stubEnv('LOBEHUB_OPERATION_ID', '');
    vi.stubEnv('LOBEHUB_JWT', '');
    client.task.addComment.mutate.mockReset();
    client.topic.getTopicDetail.query.mockReset();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('keeps ordinary terminal comments user-authored', async () => {
    await comment();

    expect(client.task.addComment.mutate).toHaveBeenCalledWith({
      content: 'Sync finished',
      id: 'T-1',
    });
    expect(client.topic.getTopicDetail.query).not.toHaveBeenCalled();
  });

  it('reads a comment of several lines from a file', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'lh-task-comment-'));
    const file = path.join(dir, 'comment.md');
    const content = `# Title\n\n${'Long body. '.repeat(1000)}`;
    writeFileSync(file, content);

    try {
      await createProgram().parseAsync(['node', 'test', 'task', 'comment', 'T-1', '-F', file]);
    } finally {
      rmSync(dir, { recursive: true });
    }

    expect(client.task.addComment.mutate).toHaveBeenCalledWith({ content, id: 'T-1' });
  });

  it.each([
    [[], 'The comment is empty'],
    [['-m', '  '], 'The comment is empty'],
    [['-m', 'a', '-F', 'b.md'], 'not both'],
  ])('refuses %j before posting', async (args, message) => {
    await expect(
      createProgram().parseAsync(['node', 'test', 'task', 'comment', 'T-1', ...args]),
    ).rejects.toThrow(message);
    expect(client.task.addComment.mutate).not.toHaveBeenCalled();
  });

  it('uses the executing agent, not the task assignee', async () => {
    vi.stubEnv('LOBEHUB_AGENT_ID', 'agt_writer');
    vi.stubEnv('LOBEHUB_TOPIC_ID', 'tpc_current');

    await comment();

    expect(client.task.addComment.mutate).toHaveBeenCalledWith({
      authorAgentId: 'agt_writer',
      content: 'Sync finished',
      id: 'T-1',
      topicId: 'tpc_current',
    });
    expect(client.topic.getTopicDetail.query).not.toHaveBeenCalled();
  });

  it('preserves the dispatched author after JWT is cleared even when the topic belongs to another agent', async () => {
    vi.stubEnv('LOBEHUB_AGENT_ID', 'agt_device');
    vi.stubEnv('LOBEHUB_TOPIC_ID', 'tpc_device');
    vi.stubEnv('LOBEHUB_OPERATION_ID', 'op_device');
    client.topic.getTopicDetail.query.mockResolvedValue({ agentId: 'agt_topic_owner' });

    await comment();

    expect(client.topic.getTopicDetail.query).not.toHaveBeenCalled();
    expect(client.task.addComment.mutate).toHaveBeenCalledWith({
      authorAgentId: 'agt_device',
      content: 'Sync finished',
      id: 'T-1',
      topicId: 'tpc_device',
    });
  });

  it.each([null, { agentId: 'agt_topic_owner' }])(
    'does not infer the author from a topic (%j)',
    async (topic) => {
      vi.stubEnv('LOBEHUB_TOPIC_ID', 'tpc_missing');
      client.topic.getTopicDetail.query.mockResolvedValue(topic);

      await expect(comment()).rejects.toThrow('Cannot determine the agent author');
      expect(client.topic.getTopicDetail.query).not.toHaveBeenCalled();
      expect(client.task.addComment.mutate).not.toHaveBeenCalled();
    },
  );

  it('refuses an agent run missing both agent and topic context', async () => {
    vi.stubEnv('LOBEHUB_OPERATION_ID', 'op_incomplete');

    await expect(comment()).rejects.toThrow('Cannot determine the agent author');
    expect(client.task.addComment.mutate).not.toHaveBeenCalled();
  });
});

describe('task complete', () => {
  beforeEach(() => {
    vi.stubEnv('LOBEHUB_OPERATION_ID', '');
    client.task.updateStatus.mutate.mockReset();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('passes the current run so completing its own task is deferred', async () => {
    vi.stubEnv('LOBEHUB_OPERATION_ID', 'op_tick');
    client.task.updateStatus.mutate.mockResolvedValue({
      completionDeferred: true,
      data: { identifier: 'T-1' },
    });

    await createProgram().parseAsync(['node', 'test', 'task', 'complete', 'T-1']);

    expect(client.task.updateStatus.mutate).toHaveBeenCalledWith({
      id: 'T-1',
      operationId: 'op_tick',
      status: 'completed',
    });
  });

  it('omits the operation outside an agent run', async () => {
    client.task.updateStatus.mutate.mockResolvedValue({ data: { identifier: 'T-1' } });

    await createProgram().parseAsync(['node', 'test', 'task', 'complete', 'T-1']);

    expect(client.task.updateStatus.mutate).toHaveBeenCalledWith({
      id: 'T-1',
      operationId: undefined,
      status: 'completed',
    });
  });
});

describe('task skip', () => {
  beforeEach(() => {
    vi.stubEnv('LOBEHUB_OPERATION_ID', '');
    client.task.skipRun.mutate.mockReset();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('reports the current run as having nothing to do', async () => {
    vi.stubEnv('LOBEHUB_OPERATION_ID', 'op_tick');
    client.task.skipRun.mutate.mockResolvedValue({ data: { identifier: 'T-1' } });

    await createProgram().parseAsync(['node', 'test', 'task', 'skip', 'T-1']);

    expect(client.task.skipRun.mutate).toHaveBeenCalledWith({ id: 'T-1', operationId: 'op_tick' });
  });

  it('refuses outside an agent run, without calling the server', async () => {
    await expect(
      createProgram().parseAsync(['node', 'test', 'task', 'skip', 'T-1']),
    ).rejects.toThrow('only works inside a running agent run');
    expect(client.task.skipRun.mutate).not.toHaveBeenCalled();
  });
});

describe('task cancel', () => {
  beforeEach(() => {
    vi.stubEnv('LOBEHUB_OPERATION_ID', '');
    client.task.updateStatus.mutate.mockReset();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('passes the current run so cancelling its own task is deferred', async () => {
    vi.stubEnv('LOBEHUB_OPERATION_ID', 'op_run');
    client.task.updateStatus.mutate.mockResolvedValue({
      cancellationDeferred: true,
      data: { identifier: 'T-1' },
    });

    await createProgram().parseAsync(['node', 'test', 'task', 'cancel', 'T-1']);

    expect(client.task.updateStatus.mutate).toHaveBeenCalledWith({
      id: 'T-1',
      operationId: 'op_run',
      status: 'canceled',
    });
  });

  it('omits the operation outside an agent run', async () => {
    client.task.updateStatus.mutate.mockResolvedValue({ data: { identifier: 'T-1' } });

    await createProgram().parseAsync(['node', 'test', 'task', 'cancel', 'T-1']);

    expect(client.task.updateStatus.mutate).toHaveBeenCalledWith({
      id: 'T-1',
      operationId: undefined,
      status: 'canceled',
    });
  });
});

describe('task lifecycle — following the agent stream', () => {
  let exitSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    exitSpy = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`process.exit(${code})`);
    }) as any);
    for (const fn of Object.values(client.task)) Object.values(fn)[0].mockReset();
    followAgentRun.mockReset();
    pollAgentRunStatus.mockReset();
    client.task.find.query.mockResolvedValue({
      data: { assigneeAgentId: 'agt_1', identifier: 'T-1', status: 'backlog' },
    });
    client.task.updateStatus.mutate.mockResolvedValue({ data: { identifier: 'T-1' } });
    client.task.run.mutate.mockResolvedValue({
      operationId: 'op-1',
      success: true,
      taskIdentifier: 'T-1',
      topicId: 'tpc_1',
    });
    client.task.heartbeat.mutate.mockResolvedValue({});
  });

  afterEach(() => {
    exitSpy.mockRestore();
    process.exitCode = undefined;
  });

  it('task run sends --model and --provider only with the first topic', async () => {
    followAgentRun.mockResolvedValue({ kind: 'completed' });
    await createProgram().parseAsync([
      'node',
      'test',
      'task',
      'run',
      'T-1',
      '--model',
      'fixed-model',
      '--provider',
      'working',
      '--topics',
      '2',
    ]);
    expect(client.task.run.mutate).toHaveBeenNthCalledWith(1, {
      id: 'T-1',
      model: 'fixed-model',
      provider: 'working',
    });
    expect(client.task.run.mutate).toHaveBeenNthCalledWith(2, { id: 'T-1' });
  });

  it('task run --topics 2 stops with exit 1 when a run fails, without starting the next one', async () => {
    followAgentRun.mockResolvedValue({
      error: 'boom',
      kind: 'failed',
      status: 'error',
    });

    await createProgram().parseAsync(['node', 'test', 'task', 'run', 'T-1', '--topics', '2']);
    expect(process.exitCode).toBe(1);

    expect(client.task.run.mutate).toHaveBeenCalledTimes(1);
    expect(client.task.heartbeat.mutate).not.toHaveBeenCalled();
  });

  it('task start --follow exits 1 on a failed run', async () => {
    followAgentRun.mockResolvedValue({
      error: 'boom',
      kind: 'failed',
      status: 'error',
    });

    await createProgram().parseAsync(['node', 'test', 'task', 'start', 'T-1', '--follow']);
    expect(process.exitCode).toBe(1);
  });

  it('a completed run sends the heartbeat and continues the sequence', async () => {
    followAgentRun.mockResolvedValue({ kind: 'completed', status: 'done' });

    await createProgram().parseAsync(['node', 'test', 'task', 'run', 'T-1', '--topics', '2']);

    expect(client.task.run.mutate).toHaveBeenCalledTimes(2);
    expect(client.task.heartbeat.mutate).toHaveBeenCalledTimes(2);
    expect(exitSpy).not.toHaveBeenCalled();
    // task streams opt out of the quiet-window probe: a long silent tool call is healthy
    expect(followAgentRun.mock.calls[0][1]).not.toHaveProperty('onStall');
  });

  it('falls back to status polling when the server has no agent event journal', async () => {
    followAgentRun.mockRejectedValue(
      Object.assign(new Error('This server has no agent event journal'), {
        name: 'AgentJournalUnsupportedError',
      }),
    );
    pollAgentRunStatus.mockResolvedValue({ kind: 'completed', status: 'done' });

    await createProgram().parseAsync(['node', 'test', 'task', 'start', 'T-1', '--follow']);

    expect(pollAgentRunStatus).toHaveBeenCalledWith(
      client,
      'op-1',
      expect.objectContaining({ json: undefined }),
    );
    expect(client.task.heartbeat.mutate).toHaveBeenCalled();
    expect(process.exitCode).toBeUndefined();
  });

  it.each([
    ['waiting_for_human', 2],
    ['interrupted', 1],
    ['unknown', 3],
  ] as const)(
    'stops the topic sequence for %s without a completion heartbeat',
    async (kind, code) => {
      followAgentRun.mockResolvedValue({ kind });
      await createProgram().parseAsync(['node', 'test', 'task', 'run', 'T-1', '--topics', '2']);
      expect(process.exitCode).toBe(code);
      expect(client.task.run.mutate).toHaveBeenCalledTimes(1);
      expect(client.task.heartbeat.mutate).not.toHaveBeenCalled();
    },
  );
});
