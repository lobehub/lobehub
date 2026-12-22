import { Command } from 'commander';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { log } from '../../utils/logger';
import { registerMessageReplyCommand } from '../message/reply';
import { registerTopicSendCommand } from './send';

const { client, mockGetTrpcClient } = vi.hoisted(() => ({
  client: {
    agentSteerQueue: { append: { mutate: vi.fn() } },
    aiAgent: { execAgent: { mutate: vi.fn() } },
    message: { getMessageOrigin: { query: vi.fn() } },
    topic: { getTopicDetail: { query: vi.fn() } },
  },
  mockGetTrpcClient: vi.fn(),
}));

vi.mock('../../api/http', () => ({
  resolveAgentStreamAuthInfo: async (workspaceId?: string) => ({
    serverUrl: 'http://localhost:3010',
    headers: { 'X-Workspace-Id': workspaceId ?? 'ambient' },
  }),
}));
vi.mock('../../api/client', () => ({ getTrpcClient: mockGetTrpcClient }));
vi.mock('../../api/workspaceRef', () => ({
  resolveWorkspaceRef: vi.fn(async (ref?: string) => (ref === 'chosen' ? 'ws' : undefined)),
}));

const run = async (...args: string[]) => {
  const program = new Command();
  program.exitOverride();
  registerTopicSendCommand(program.command('topic'));
  registerMessageReplyCommand(program.command('message'));
  await program.parseAsync(['node', 'lh', ...args]);
};

describe('lh topic send', () => {
  let exit: ReturnType<typeof vi.spyOn>;
  let logged: string[];

  beforeEach(() => {
    vi.stubEnv('LOBEHUB_OPERATION_ID', 'op-sender');
    vi.stubEnv('LOBEHUB_TOPIC_ID', 'tpc-here');
    mockGetTrpcClient.mockResolvedValue(client);
    client.topic.getTopicDetail.query.mockResolvedValue({ agentId: 'agt-target', groupId: null });
    client.agentSteerQueue.append.mutate.mockResolvedValue({ queued: false, reason: 'idle' });
    client.aiAgent.execAgent.mutate.mockResolvedValue({ operationId: 'op-new', success: true });
    logged = [];
    vi.spyOn(console, 'log').mockImplementation((...parts) => {
      logged.push(parts.join(' '));
    });
    exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
  });

  afterEach(() => {
    vi.mocked(log.error).mockClear();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    Object.values(client).forEach((router) =>
      Object.values(router).forEach((procedure) =>
        Object.values(procedure).forEach((fn) => (fn as any).mockReset()),
      ),
    );
  });

  it("starts the topic's own agent on the message, authored by the sending run", async () => {
    await run('topic', 'send', 'tpc-target', '-c', 'Please iterate the verifier.');

    const request = {
      agentId: 'agt-target',
      appContext: { topicId: 'tpc-target' },
      prompt: 'Please iterate the verifier.',
      sourceOperationId: 'op-sender',
      trigger: 'cli',
      userInterventionConfig: { approvalMode: 'headless' },
    };
    // Tried as a queued follow-up first, so a busy topic is never interrupted,
    // and started without superseding a run that begins in between.
    expect(client.agentSteerQueue.append.mutate).toHaveBeenCalledWith({
      id: expect.any(String),
      request,
    });
    expect(client.aiAgent.execAgent.mutate).toHaveBeenCalledWith({
      ...request,
      supersedeLiveRun: false,
    });
    expect(logged.join('\n')).toContain('op-new');
  });

  it('queues a Go follow-up with the validated sender and branch generation', async () => {
    client.topic.getTopicDetail.query.mockResolvedValue({
      agentId: 'agt-target',
      metadata: {
        harness: 'go-v1',
        runningOperation: { engine: 'go-v1', operationId: 'op', turnId: 'turn', generation: 4 },
      },
    });
    const post = vi
      .fn()
      .mockResolvedValue(Response.json({ acceptedSeq: 2, duplicate: false, turnId: 'turn' }));
    vi.stubGlobal('fetch', post);
    await run('topic', 'send', 'tpc-target', '-c', 'hello', '--workspace', 'chosen', '--json');
    expect(post).toHaveBeenCalledWith(
      'http://localhost:3010/api/loop/v1/turns/turn/commands',
      expect.objectContaining({
        headers: expect.objectContaining({ 'X-Workspace-Id': 'ws' }),
        method: 'POST',
        redirect: 'error',
      }),
    );
    expect(JSON.parse(post.mock.calls[0][1].body)).toEqual({
      kind: 'followUp',
      commandId: expect.any(String),
      generation: 4,
      sourceOperationId: 'op-sender',
      text: 'hello',
    });
    expect(client.agentSteerQueue.append.mutate).not.toHaveBeenCalled();
    expect(client.aiAgent.execAgent.mutate).not.toHaveBeenCalled();
    expect(JSON.parse(logged[0])).toMatchObject({ delivery: 'queued' });
  });

  it('rechecks a Go turn after conflict and starts with the original command ID', async () => {
    const topic = { agentId: 'agt-target', metadata: { harness: 'go-v1' } };
    client.topic.getTopicDetail.query
      .mockResolvedValueOnce({
        ...topic,
        metadata: { ...topic.metadata, runningOperation: { engine: 'go-v1', operationId: 'op' } },
      })
      .mockResolvedValueOnce(topic);
    const post = vi.fn().mockResolvedValue(new Response(null, { status: 409 }));
    vi.stubGlobal('fetch', post);
    await run('topic', 'send', 'tpc-target', '-c', 'hello', '--json');
    expect(client.aiAgent.execAgent.mutate).toHaveBeenCalledWith(
      expect.objectContaining({
        commandId: JSON.parse(post.mock.calls[0][1].body).commandId,
        clientCapabilities: ['go-v1'],
        supersedeLiveRun: false,
      }),
    );
    expect(client.agentSteerQueue.append.mutate).not.toHaveBeenCalled();
    expect(JSON.parse(logged[0])).toMatchObject({ delivery: 'started' });
  });

  it('never retries a Go delivery with an unknown outcome on the legacy queue', async () => {
    client.topic.getTopicDetail.query.mockResolvedValue({
      agentId: 'agt-target',
      metadata: { harness: 'go-v1', runningOperation: { engine: 'go-v1', operationId: 'op' } },
    });
    const post = vi.fn().mockRejectedValue(new Error('response lost'));
    vi.stubGlobal('fetch', post);
    await run('topic', 'send', 'tpc-target', '-c', 'hello', '--json');
    expect(exit).toHaveBeenCalledWith(1);
    expect(post).toHaveBeenCalledTimes(1);
    expect(client.agentSteerQueue.append.mutate).not.toHaveBeenCalled();
    expect(client.aiAgent.execAgent.mutate).not.toHaveBeenCalled();
  });

  it('queues behind a running turn instead of starting a second run', async () => {
    client.agentSteerQueue.append.mutate.mockResolvedValue({ id: 'q-1', queued: true });

    await run('topic', 'send', 'tpc-target', '-c', 'hello', '--json');

    expect(client.aiAgent.execAgent.mutate).not.toHaveBeenCalled();
    expect(JSON.parse(logged[0])).toMatchObject({ delivery: 'queued', topicId: 'tpc-target' });
  });

  // ROOT CAUSE:
  //
  // The queue answered "idle", then a person started a turn, and the direct
  // start — an interactive one — interrupted that person's turn.
  //
  // Before: execAgent superseded whatever run owned the topic.
  // After: the start refuses with CONFLICT and the message is queued instead.
  it('queues the message when a turn starts between the idle check and the start', async () => {
    client.agentSteerQueue.append.mutate
      .mockResolvedValueOnce({ queued: false, reason: 'idle' })
      .mockResolvedValueOnce({ id: 'q-1', queued: true });
    client.aiAgent.execAgent.mutate.mockRejectedValueOnce(
      Object.assign(new Error('busy'), { data: { code: 'CONFLICT' } }),
    );

    await run('topic', 'send', 'tpc-target', '-c', 'hello', '--json');

    expect(client.aiAgent.execAgent.mutate).toHaveBeenCalledTimes(1);
    const [first, second] = client.agentSteerQueue.append.mutate.mock.calls.map(([input]) => input);
    // The same entry id, so a retried append is stored at most once.
    expect(second.id).toBe(first.id);
    expect(JSON.parse(logged[0])).toMatchObject({ delivery: 'queued', topicId: 'tpc-target' });
  });

  it('refuses to send into the conversation it runs in', async () => {
    await run('topic', 'send', 'tpc-here', '-c', 'hello');

    expect(client.topic.getTopicDetail.query).not.toHaveBeenCalled();
    expect(exit).toHaveBeenCalledWith(1);
  });

  it('refuses a group conversation and a full queue', async () => {
    client.topic.getTopicDetail.query.mockResolvedValueOnce({ agentId: null, groupId: 'grp-1' });
    await run('topic', 'send', 'tpc-group', '-c', 'hello');
    expect(client.agentSteerQueue.append.mutate).not.toHaveBeenCalled();

    client.agentSteerQueue.append.mutate.mockResolvedValueOnce({ queued: false, reason: 'full' });
    await run('topic', 'send', 'tpc-target', '-c', 'hello');
    expect(client.aiAgent.execAgent.mutate).not.toHaveBeenCalled();

    expect(exit).toHaveBeenCalledTimes(2);
  });

  it('passes the relay-limit refusal through to the agent', async () => {
    client.agentSteerQueue.append.mutate.mockRejectedValue(
      new Error('Agent relay limit reached: this would be agent-to-agent send #6 in a row'),
    );

    await run('topic', 'send', 'tpc-target', '-c', 'hello');

    expect(vi.mocked(log.error).mock.calls[0][0]).toContain('Agent relay limit reached');
    expect(exit).toHaveBeenCalledWith(1);
  });

  describe('lh message reply', () => {
    it('follows the sender thread instead of the simultaneous main turn', async () => {
      client.message.getMessageOrigin.query.mockResolvedValue({
        agentSender: { agentId: 'agt-writer', threadId: 'thd-1', topicId: 'tpc-writer' },
        id: 'msg-1',
      });
      client.topic.getTopicDetail.query.mockResolvedValue({
        agentId: 'agt-writer',
        metadata: { harness: 'go-v1', runningOperation: { operationId: 'main', engine: 'go-v1' } },
      });
      const request = vi
        .fn()
        .mockResolvedValueOnce(
          Response.json({
            items: [],
            runningOperation: {
              agentId: 'agt-writer',
              topicId: 'tpc-writer',
              threadId: 'thd-1',
              operationId: 'thread-op',
              turnId: 'thread-op',
              engine: 'go-v1',
              generation: 3,
              assistantMessageId: 'msg-2',
            },
          }),
        )
        .mockResolvedValueOnce(
          Response.json({ acceptedSeq: 2, duplicate: false, turnId: 'thread-op' }),
        );
      vi.stubGlobal('fetch', request);
      await run('message', 'reply', 'msg-1', '-c', 'ready', '--workspace', 'chosen');
      expect(request).toHaveBeenNthCalledWith(
        1,
        'http://localhost:3010/api/loop/v1/actions?topicId=tpc-writer&threadId=thd-1',
        expect.objectContaining({ headers: expect.objectContaining({ 'X-Workspace-Id': 'ws' }) }),
      );
      expect(request).toHaveBeenNthCalledWith(
        2,
        'http://localhost:3010/api/loop/v1/turns/thread-op/commands',
        expect.anything(),
      );
      expect(client.aiAgent.execAgent.mutate).not.toHaveBeenCalled();
    });

    it("answers into the sender's conversation, waking it", async () => {
      client.message.getMessageOrigin.query.mockResolvedValue({
        agentSender: { agentId: 'agt-writer', threadId: 'thd-1', topicId: 'tpc-writer' },
        id: 'msg-1',
      });
      client.topic.getTopicDetail.query.mockResolvedValue({ agentId: 'agt-writer' });

      await run('message', 'reply', 'msg-1', '-c', 'Verifier v1.2 is ready.');

      expect(client.topic.getTopicDetail.query).toHaveBeenCalledWith({ id: 'tpc-writer' });
      expect(client.aiAgent.execAgent.mutate).toHaveBeenCalledWith(
        expect.objectContaining({
          agentId: 'agt-writer',
          appContext: { threadId: 'thd-1', topicId: 'tpc-writer' },
          prompt: 'Verifier v1.2 is ready.',
          sourceOperationId: 'op-sender',
        }),
      );
    });

    it('refuses a message a person wrote, and one whose origin was not kept', async () => {
      client.message.getMessageOrigin.query.mockResolvedValueOnce({ agentSender: null, id: 'm' });
      await run('message', 'reply', 'msg-1', '-c', 'hi');
      client.message.getMessageOrigin.query.mockResolvedValueOnce({
        agentSender: { agentId: 'agt-writer' },
        id: 'm',
      });
      await run('message', 'reply', 'msg-1', '-c', 'hi');

      expect(client.topic.getTopicDetail.query).not.toHaveBeenCalled();
      expect(exit).toHaveBeenCalledTimes(2);
      expect(vi.mocked(log.error).mock.calls[0][0]).toContain('lh topic send');
    });
  });
});
