import { Command } from 'commander';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { log } from '../../utils/logger';
import { registerMessageSendCommand } from '../message/send';
import { registerTopicSendCommand } from './send';

const { client, mockGetTrpcClient, mockResolveLocalDeviceId } = vi.hoisted(() => ({
  client: {
    agent: { getAgentConfigById: { query: vi.fn() } },
    agentSteerQueue: { append: { mutate: vi.fn() } },
    config: { getGlobalConfig: { query: vi.fn() } },
    aiAgent: { execAgent: { mutate: vi.fn() }, submitWorktreeTurn: { mutate: vi.fn() } },
    device: { listDevices: { query: vi.fn() }, wakeManagedDevice: { mutate: vi.fn() } },
    topic: { getTopicDetail: { query: vi.fn() } },
  },
  mockGetTrpcClient: vi.fn(),
  mockResolveLocalDeviceId: vi.fn(),
}));

vi.mock('../../api/client', () => ({ getTrpcClient: mockGetTrpcClient }));
vi.mock('../../api/workspaceRef', () => ({ resolveWorkspaceRef: vi.fn(async () => undefined) }));
vi.mock('../../utils/device', () => ({ resolveLocalDeviceId: mockResolveLocalDeviceId }));
// The worktree submit backs off between retries; no need to wait in tests.
vi.mock('node:timers/promises', () => ({ setTimeout: vi.fn(async () => undefined) }));

const run = async (...args: string[]) => {
  const program = new Command();
  program.exitOverride();
  registerTopicSendCommand(program.command('topic'));
  registerMessageSendCommand(program.command('message'));
  await program.parseAsync(['node', 'lh', ...args]);
};

const errorLogged = () =>
  vi
    .mocked(log.error)
    .mock.calls.map(([message]) => message)
    .join('\n');

describe('sending into a new conversation', () => {
  let exit: ReturnType<typeof vi.spyOn>;
  let logged: string[];

  beforeEach(() => {
    vi.stubEnv('LOBEHUB_AGENT_ID', 'agt-self');
    vi.stubEnv('LOBEHUB_OPERATION_ID', 'op-sender');
    vi.stubEnv('LOBEHUB_TOPIC_ID', 'tpc-here');
    mockGetTrpcClient.mockResolvedValue(client);
    client.aiAgent.execAgent.mutate.mockResolvedValue({
      operationId: 'op-new',
      success: true,
      topicId: 'tpc-new',
    });
    client.device.listDevices.query.mockResolvedValue([
      { deviceId: 'dev-mac', online: true },
      { deviceId: 'dev-off', online: false },
      {
        deviceId: 'dev-cloud',
        identitySource: 'managed-cloud-device',
        managedPhase: 'suspended',
        online: false,
        scope: 'personal',
      },
    ]);
    mockResolveLocalDeviceId.mockReturnValue('dev-mac');
    logged = [];
    vi.spyOn(console, 'log').mockImplementation((...parts) => {
      logged.push(parts.join(' '));
    });
    exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
  });

  afterEach(() => {
    vi.mocked(log.error).mockClear();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    Object.values(client).forEach((router) =>
      Object.values(router).forEach((procedure) =>
        Object.values(procedure).forEach((fn) => (fn as any).mockReset()),
      ),
    );
  });

  it('opens a new conversation of the calling agent, authored by the sending run', async () => {
    await run('topic', 'send', '--new', '-c', 'Draft the release notes', '--json');

    expect(client.aiAgent.execAgent.mutate).toHaveBeenCalledWith({
      agentId: 'agt-self',
      clientCapabilities: ['go-v1'],
      commandId: expect.any(String),
      // Opened from inside a conversation: it becomes the new topic's parent.
      openedByTopicId: 'tpc-here',
      prompt: 'Draft the release notes',
      sourceOperationId: 'op-sender',
      trigger: 'cli',
      userInterventionConfig: { approvalMode: 'headless' },
    });
    // No topic is named, so nothing is queued and no existing topic is read.
    expect(client.agentSteerQueue.append.mutate).not.toHaveBeenCalled();
    expect(client.topic.getTopicDetail.query).not.toHaveBeenCalled();
    expect(JSON.parse(logged[0])).toEqual({
      agentId: 'agt-self',
      delivery: 'created',
      operationId: 'op-new',
      topicId: 'tpc-new',
    });
  });

  describe('the parent topic', () => {
    const request = () => client.aiAgent.execAgent.mutate.mock.calls[0][0];

    it('takes --parent-topic-id over the conversation running the command', async () => {
      await run('topic', 'send', '--new', '-c', 'x', '--parent-topic-id', 'tpc-other');

      expect(request().openedByTopicId).toBe('tpc-other');
    });

    it('links none with --detach', async () => {
      await run('topic', 'send', '--new', '-c', 'x', '--detach');

      expect(request()).not.toHaveProperty('openedByTopicId');
    });

    it('links none outside a conversation', async () => {
      vi.stubEnv('LOBEHUB_TOPIC_ID', '');

      await run('topic', 'send', '--new', '-c', 'x');

      expect(request()).not.toHaveProperty('openedByTopicId');
    });

    it('refuses --parent-topic-id with --detach, and both on an existing topic', async () => {
      await run('topic', 'send', '--new', '-c', 'x', '--detach', '--parent-topic-id', 'tpc-p');
      expect(errorLogged()).toMatch(/either --parent-topic-id or --detach/);

      await run('topic', 'send', 'tpc-target', '-c', 'x', '--detach');
      expect(errorLogged()).toMatch(/only apply with --new/);
      expect(client.aiAgent.execAgent.mutate).not.toHaveBeenCalled();
    });
  });

  it('runs the new conversation on the named device, with the given agent and title', async () => {
    await run(
      'topic',
      'send',
      '--new',
      '-c',
      'Check the build',
      '--agent-id',
      'agt-builder',
      '--device',
      'local',
      '--title',
      'Build check',
    );

    expect(client.aiAgent.execAgent.mutate).toHaveBeenCalledWith(
      expect.objectContaining({
        agentId: 'agt-builder',
        deviceId: 'dev-mac',
        title: 'Build check',
      }),
    );
  });

  it('refuses an offline or unknown device instead of running elsewhere', async () => {
    await run('topic', 'send', '--new', '-c', 'x', '--device', 'dev-off');
    await run('topic', 'send', '--new', '-c', 'x', '--device', 'dev-gone');

    expect(client.aiAgent.execAgent.mutate).not.toHaveBeenCalled();
    expect(exit).toHaveBeenCalledTimes(2);
    expect(errorLogged()).toContain('"dev-off" is not online');
    expect(errorLogged()).toContain('"dev-gone" was not found');
  });

  it('routes a registered device on a Go agent without assuming legacy gateway presence', async () => {
    client.device.listDevices.query.mockResolvedValue([
      { deviceId: 'go-device', registered: true, online: false },
    ]);
    client.agent.getAgentConfigById.query.mockResolvedValue({
      chatConfig: { newTopicHarness: 'go-v1' },
    });
    client.config.getGlobalConfig.query.mockResolvedValue({
      serverConfig: { goAgentGatewayUrl: 'https://go.example' },
    });
    await run('topic', 'send', '--new', '-c', 'local', '--device', 'go-device');
    expect(client.aiAgent.execAgent.mutate).toHaveBeenCalledWith(
      expect.objectContaining({
        clientCapabilities: ['go-v1'],
        deviceId: 'go-device',
        requireDevice: true,
      }),
    );
    expect(client.device.wakeManagedDevice.mutate).not.toHaveBeenCalled();
    expect(exit).not.toHaveBeenCalled();
  });

  it.each([
    { chatConfig: {} },
    // An external agent stays on the legacy gateway whatever the default says.
    { chatConfig: { newTopicHarness: 'go-v1' }, model: 'claude-code' },
  ])('still refuses a registered offline target of %j', async (config) => {
    client.device.listDevices.query.mockResolvedValue([
      { deviceId: 'offline', registered: true, online: false },
    ]);
    client.agent.getAgentConfigById.query.mockResolvedValue(config);
    await run('topic', 'send', '--new', '-c', 'local', '--device', 'offline');
    expect(client.aiAgent.execAgent.mutate).not.toHaveBeenCalled();
    expect(client.config.getGlobalConfig.query).not.toHaveBeenCalled();
    expect(errorLogged()).toContain('is not online');
  });

  it.each([
    ['has no Go engine', () => Promise.resolve({ serverConfig: {} })],
    ['cannot be asked', () => Promise.reject(new Error('offline'))],
  ])('refuses the offline device of a Go agent when the server %s', async (_label, answer) => {
    client.device.listDevices.query.mockResolvedValue([
      { deviceId: 'offline', registered: true, online: false },
    ]);
    client.agent.getAgentConfigById.query.mockResolvedValue({
      chatConfig: { newTopicHarness: 'go-v1' },
    });
    client.config.getGlobalConfig.query.mockImplementation(answer);
    await run('topic', 'send', '--new', '-c', 'local', '--device', 'offline');
    expect(client.aiAgent.execAgent.mutate).not.toHaveBeenCalled();
    expect(errorLogged()).toContain('is not online');
  });

  it('names the offline device even when the agent cannot be read', async () => {
    client.device.listDevices.query.mockResolvedValue([
      { deviceId: 'offline', registered: true, online: false },
    ]);
    client.agent.getAgentConfigById.query.mockRejectedValue(new Error('no access'));
    await run('topic', 'send', '--new', '-c', 'local', '--device', 'offline');
    expect(errorLogged()).toContain('is not online');
  });

  describe('a sleeping cloud device', () => {
    it('opens the conversation on it and leaves the wake to the server', async () => {
      await run('topic', 'send', '--new', '-c', 'Run the suite', '--device', 'dev-cloud', '--json');

      // Woken by the server once it routes the run there, never before it
      // refuses a run it would not send to the device.
      expect(client.device.wakeManagedDevice.mutate).not.toHaveBeenCalled();
      expect(client.aiAgent.execAgent.mutate).toHaveBeenCalledWith(
        expect.objectContaining({ deviceId: 'dev-cloud', requireDevice: true }),
      );
      expect(exit).not.toHaveBeenCalled();
      expect(JSON.parse(logged[0])).toMatchObject({
        delivery: 'created',
        deviceAsleep: 'dev-cloud',
        topicId: 'tpc-new',
      });
    });

    it('says the device is asleep and starts with the run', async () => {
      await run('message', 'send', '-c', 'Run the suite', '--device', 'dev-cloud');

      expect(logged.join('\n')).toContain(
        'dev-cloud is asleep; it is woken when the run is routed to it',
      );
    });

    it('refuses a cloud device that cannot be woken', async () => {
      client.device.listDevices.query.mockResolvedValue([
        {
          deviceId: 'dev-cloud',
          identitySource: 'managed-cloud-device',
          managedPhase: 'failed',
          online: false,
        },
      ]);

      await run('topic', 'send', '--new', '-c', 'x', '--device', 'dev-cloud');

      expect(client.aiAgent.execAgent.mutate).not.toHaveBeenCalled();
      expect(exit).toHaveBeenCalledWith(1);
      expect(errorLogged()).toContain('is failed and cannot be woken');
    });

    it('marks nothing for a device that is already online', async () => {
      await run('topic', 'send', '--new', '-c', 'x', '--device', 'dev-mac', '--json');

      expect(JSON.parse(logged[0])).not.toHaveProperty('deviceAsleep');
    });
  });

  // ROOT CAUSE:
  //
  // A workspace agent with a fixed execution target always runs on that target;
  // the server dropped a requested device for it, and the CLI still reported a
  // send to that machine. Whether the policy applies depends on the caller's
  // effective config (owners and private agents are exempt), which only the
  // server knows.
  //
  // Before: --device was a preference the fixed target silently overrode.
  // After: the CLI requires the device and the server refuses instead.
  it('requires the device, and surfaces the server refusing one the agent would ignore', async () => {
    client.aiAgent.execAgent.mutate.mockRejectedValueOnce(
      Object.assign(
        new Error(
          'This agent always runs on its configured execution target, so device dev-mac would be ignored.',
        ),
        { data: { code: 'PRECONDITION_FAILED' } },
      ),
    );

    await run('message', 'send', '-c', 'x', '--device', 'local');

    expect(client.aiAgent.execAgent.mutate).toHaveBeenCalledWith(
      expect.objectContaining({ deviceId: 'dev-mac', requireDevice: true }),
    );
    expect(exit).toHaveBeenCalledWith(1);
    expect(errorLogged()).toContain('would be ignored');
  });

  describe('deployment-specific parameters', () => {
    const request = () => client.aiAgent.execAgent.mutate.mock.calls[0][0];

    it('sends each --ext key=value as an extension of the new conversation', async () => {
      await run(
        'topic',
        'send',
        '--new',
        '-c',
        'x',
        '--ext',
        'runAccount=plan-1',
        '--ext',
        'note=a=b',
      );

      // The value is everything after the first `=`.
      expect(request().extensions).toEqual({ note: 'a=b', runAccount: 'plan-1' });
    });

    it('sends none without --ext', async () => {
      await run('topic', 'send', '--new', '-c', 'x');

      expect(request()).not.toHaveProperty('extensions');
    });

    it('rejects a malformed --ext before sending', async () => {
      await expect(run('topic', 'send', '--new', '-c', 'x', '--ext', 'runAccount')).rejects.toThrow(
        /key=value/,
      );
      await expect(run('topic', 'send', '--new', '-c', 'x', '--ext', '=plan-1')).rejects.toThrow(
        /key=value/,
      );

      expect(client.aiAgent.execAgent.mutate).not.toHaveBeenCalled();
    });

    it('keeps --ext off an existing conversation', async () => {
      await run('topic', 'send', 'tpc-target', '-c', 'x', '--ext', 'runAccount=plan-1');
      await run('message', 'send', '--topic-id', 'tpc-target', '-c', 'x', '--ext', 'k=v');

      expect(errorLogged()).toMatch(/--ext/);
      expect(client.topic.getTopicDetail.query).not.toHaveBeenCalled();
      expect(client.aiAgent.execAgent.mutate).not.toHaveBeenCalled();
    });

    it('passes --ext through lh message send', async () => {
      await run('message', 'send', '-c', 'x', '--ext', 'runAccount=device');

      expect(request().extensions).toEqual({ runAccount: 'device' });
    });
  });

  describe('a new git worktree', () => {
    const submitted = () => client.aiAgent.submitWorktreeTurn.mutate.mock.calls[0][0];

    beforeEach(() => {
      client.aiAgent.submitWorktreeTurn.mutate.mockImplementation(async (input: any) => ({
        topic: { id: input.topicId },
        userMessageId: input.userMessageId,
      }));
    });

    it('submits a worktree turn with ids minted here, keeping the new-conversation semantics', async () => {
      await run(
        'topic',
        'send',
        '--new',
        '-c',
        'Try the new parser',
        '--device',
        'local',
        '--cwd',
        '/Users/me/app',
        '--worktree',
        '--base-branch',
        'main',
        '--title',
        'Parser',
        '--json',
      );

      expect(client.aiAgent.execAgent.mutate).not.toHaveBeenCalled();
      expect(submitted()).toEqual({
        agentId: 'agt-self',
        assistantMessageId: expect.stringMatching(/^msg_\w{12}$/),
        openedByTopicId: 'tpc-here',
        prompt: 'Try the new parser',
        sourceOperationId: 'op-sender',
        title: 'Parser',
        topicId: expect.stringMatching(/^tpc_\w{12}$/),
        trigger: 'cli',
        userInterventionConfig: { approvalMode: 'headless' },
        userMessageId: expect.stringMatching(/^msg_\w{12}$/),
        worktree: {
          baseBranch: 'main',
          deviceId: 'dev-mac',
          path: '/Users/me/app',
          repoType: 'git',
          sourcePath: '/Users/me/app',
        },
      });
      expect(submitted().userMessageId).not.toBe(submitted().assistantMessageId);
      expect(JSON.parse(logged[0])).toEqual({
        agentId: 'agt-self',
        delivery: 'created',
        topicId: submitted().topicId,
        worktree: { baseBranch: 'main', repository: '/Users/me/app' },
      });
    });

    it('marks a repository the device knows as GitHub, and branches from HEAD without --base-branch', async () => {
      client.device.listDevices.query.mockResolvedValue([
        {
          deviceId: 'dev-mac',
          online: true,
          workingDirs: [{ path: '/Users/me/app', repoType: 'github' }],
        },
      ]);

      await run(
        'message',
        'send',
        '-c',
        'x',
        '--device',
        'dev-mac',
        '--cwd',
        '/Users/me/app',
        '--worktree',
      );

      expect(submitted().worktree).toEqual({
        deviceId: 'dev-mac',
        path: '/Users/me/app',
        repoType: 'github',
        sourcePath: '/Users/me/app',
      });
    });

    it('says the worktree is created on the device before the agent starts', async () => {
      await run(
        'topic',
        'send',
        '--new',
        '-c',
        'x',
        '--device',
        'local',
        '--cwd',
        '/srv/app',
        '--worktree',
      );

      expect(logged[0]).toContain('creates a new git worktree of /srv/app');
      expect(logged[0]).toContain('the agent starts in it once that is done');
    });

    it('needs --cwd and --device, and --base-branch needs --worktree', async () => {
      await run('topic', 'send', '--new', '-c', 'x', '--device', 'local', '--worktree');
      await run('topic', 'send', '--new', '-c', 'x', '--cwd', '/srv/app', '--worktree');
      await run('topic', 'send', '--new', '-c', 'x', '--cwd', '/srv/app', '--base-branch', 'main');

      expect(client.aiAgent.submitWorktreeTurn.mutate).not.toHaveBeenCalled();
      expect(client.aiAgent.execAgent.mutate).not.toHaveBeenCalled();
      expect(exit).toHaveBeenCalledTimes(3);
      expect(errorLogged()).toContain('--worktree needs --cwd');
      expect(errorLogged()).toContain('--base-branch only applies with --worktree');
    });

    // ROOT CAUSE:
    //
    // The shared device check refused an offline device before the worktree
    // turn was submitted, though the server queues that turn and creates the
    // worktree once the device is back.
    it('queues the turn for an offline device instead of refusing it', async () => {
      await run(
        'topic',
        'send',
        '--new',
        '-c',
        'x',
        '--device',
        'dev-off',
        '--cwd',
        '/srv/app',
        '--worktree',
      );

      expect(exit).not.toHaveBeenCalled();
      expect(submitted().worktree.deviceId).toBe('dev-off');
      expect(logged.join('\n')).toContain(
        'The device is offline: this waits until it comes back online.',
      );
    });

    it('reports waiting for an offline device in JSON, and still refuses an unknown one', async () => {
      await run(
        'message',
        'send',
        '-c',
        'x',
        '--device',
        'dev-off',
        '--cwd',
        '/srv/app',
        '--worktree',
        '--json',
      );
      expect(JSON.parse(logged[0]).worktree).toEqual({
        repository: '/srv/app',
        waitingForDevice: true,
      });

      await run(
        'message',
        'send',
        '-c',
        'x',
        '--device',
        'dev-gone',
        '--cwd',
        '/srv/app',
        '--worktree',
      );
      expect(exit).toHaveBeenCalledWith(1);
      expect(errorLogged()).toContain('"dev-gone" was not found');
      expect(client.aiAgent.submitWorktreeTurn.mutate).toHaveBeenCalledTimes(1);
    });

    it('surfaces a refusal, such as an agent fixed to another device, without retrying', async () => {
      client.aiAgent.submitWorktreeTurn.mutate.mockRejectedValue(
        Object.assign(new Error('The agent is fixed to another execution target.'), {
          data: { code: 'PRECONDITION_FAILED' },
        }),
      );

      await run(
        'topic',
        'send',
        '--new',
        '-c',
        'x',
        '--device',
        'local',
        '--cwd',
        '/srv/app',
        '--worktree',
      );

      expect(exit).toHaveBeenCalledWith(1);
      expect(errorLogged()).toContain('fixed to another execution target');
      expect(client.aiAgent.submitWorktreeTurn.mutate).toHaveBeenCalledTimes(1);
    });

    // ROOT CAUSE:
    //
    // A submit that committed but whose answer was lost was reported as a
    // failure, and sending again minted new ids, so the server could not tell
    // it was the same request and opened a second conversation and worktree.
    it('retries a submit that got no answer with the same ids', async () => {
      client.aiAgent.submitWorktreeTurn.mutate.mockRejectedValueOnce(new Error('fetch failed'));

      await run(
        'topic',
        'send',
        '--new',
        '-c',
        'x',
        '--device',
        'local',
        '--cwd',
        '/srv/app',
        '--worktree',
      );

      const calls = client.aiAgent.submitWorktreeTurn.mutate.mock.calls;
      expect(calls).toHaveLength(2);
      expect(calls[1][0]).toEqual(calls[0][0]);
      expect(exit).not.toHaveBeenCalled();
    });

    it('names the conversation to check when no answer ever arrives', async () => {
      client.aiAgent.submitWorktreeTurn.mutate.mockRejectedValue(new Error('fetch failed'));

      await run(
        'topic',
        'send',
        '--new',
        '-c',
        'x',
        '--device',
        'local',
        '--cwd',
        '/srv/app',
        '--worktree',
      );

      const { topicId } = client.aiAgent.submitWorktreeTurn.mutate.mock.calls[0][0];
      expect(client.aiAgent.submitWorktreeTurn.mutate).toHaveBeenCalledTimes(3);
      expect(exit).toHaveBeenCalledWith(1);
      expect(errorLogged()).toContain(`check 'lh topic view ${topicId}' before sending again`);
    });

    it('says a sleeping cloud device has to be woken for the worktree', async () => {
      await run(
        'topic',
        'send',
        '--new',
        '-c',
        'x',
        '--device',
        'dev-cloud',
        '--cwd',
        '/srv/app',
        '--worktree',
      );

      expect(submitted().worktree.deviceId).toBe('dev-cloud');
      expect(logged.join('\n')).toContain(
        "is asleep: this waits until it is woken ('lh device wake dev-cloud')",
      );
    });

    it('passes --ext to the worktree turn too', async () => {
      await run(
        'topic',
        'send',
        '--new',
        '-c',
        'x',
        '--device',
        'local',
        '--cwd',
        '/srv/app',
        '--worktree',
        '--ext',
        'runAccount=plan-1',
      );

      expect(submitted().extensions).toEqual({ runAccount: 'plan-1' });
    });

    it('keeps --worktree and --base-branch off an existing conversation', async () => {
      await run('topic', 'send', 'tpc-target', '-c', 'x', '--worktree');
      await run('message', 'send', '--topic-id', 'tpc-target', '-c', 'x', '--base-branch', 'main');

      expect(client.agentSteerQueue.append.mutate).not.toHaveBeenCalled();
      expect(client.aiAgent.submitWorktreeTurn.mutate).not.toHaveBeenCalled();
      expect(exit).toHaveBeenCalledTimes(2);
    });
  });

  describe('the working directory', () => {
    const request = () => client.aiAgent.execAgent.mutate.mock.calls[0][0];

    it('starts the new topic in --cwd, kept for its later turns', async () => {
      await run('topic', 'send', '--new', '-c', 'x', '--device', 'local', '--cwd', '/Users/me/app');

      expect(request().appContext).toEqual({
        initialTopicMetadata: {
          workingDirectory: '/Users/me/app',
          workingDirectoryConfig: { path: '/Users/me/app' },
        },
      });
    });

    it('takes a Windows path for a Windows device, as given', async () => {
      await run('message', 'send', '-c', 'x', '--cwd', String.raw`C:\work\app`);

      expect(request().appContext.initialTopicMetadata.workingDirectory).toBe(
        String.raw`C:\work\app`,
      );
    });

    it('sends no directory without --cwd', async () => {
      await run('topic', 'send', '--new', '-c', 'x');

      expect(request()).not.toHaveProperty('appContext');
    });

    it('refuses a relative path before sending, since it names a place on another machine', async () => {
      await run('topic', 'send', '--new', '-c', 'x', '--cwd', 'code/app');
      await run('topic', 'send', '--new', '-c', 'x', '--cwd', '');

      expect(client.aiAgent.execAgent.mutate).not.toHaveBeenCalled();
      expect(exit).toHaveBeenCalledTimes(2);
      expect(errorLogged()).toContain('--cwd must be an absolute path');
    });

    it('keeps --cwd off an existing conversation', async () => {
      await run('topic', 'send', 'tpc-target', '-c', 'x', '--cwd', '/srv/app');
      await run('message', 'send', '--topic-id', 'tpc-target', '-c', 'x', '--cwd', '/srv/app');

      expect(client.agentSteerQueue.append.mutate).not.toHaveBeenCalled();
      expect(client.topic.getTopicDetail.query).not.toHaveBeenCalled();
      expect(exit).toHaveBeenCalledTimes(2);
      expect(errorLogged()).toContain('--cwd');
    });
  });

  it('does not require a device it was not given', async () => {
    await run('topic', 'send', '--new', '-c', 'x');

    expect(client.aiAgent.execAgent.mutate.mock.calls[0][0]).not.toHaveProperty('requireDevice');
  });

  it('needs exactly one of a topic id and --new, and keeps new-only options off existing topics', async () => {
    await run('topic', 'send', 'tpc-target', '--new', '-c', 'x');
    await run('topic', 'send', '-c', 'x');
    await run('topic', 'send', 'tpc-target', '-c', 'x', '--device', 'local');

    expect(client.aiAgent.execAgent.mutate).not.toHaveBeenCalled();
    expect(exit).toHaveBeenCalledTimes(3);
  });

  it('asks for an agent when none is running this command', async () => {
    vi.stubEnv('LOBEHUB_AGENT_ID', '');

    await run('topic', 'send', '--new', '-c', 'x');

    expect(client.aiAgent.execAgent.mutate).not.toHaveBeenCalled();
    expect(errorLogged()).toContain('--agent-id');
  });

  describe('lh message send', () => {
    it('opens a new conversation without --topic-id', async () => {
      await run('message', 'send', '-c', 'Draft the release notes', '--title', 'Notes');

      expect(client.aiAgent.execAgent.mutate).toHaveBeenCalledWith(
        expect.objectContaining({ agentId: 'agt-self', title: 'Notes' }),
      );
      expect(client.agentSteerQueue.append.mutate).not.toHaveBeenCalled();
    });

    it('sends to the conversation named with --topic-id, like topic send', async () => {
      client.topic.getTopicDetail.query.mockResolvedValue({ agentId: 'agt-target' });
      client.agentSteerQueue.append.mutate.mockResolvedValue({ id: 'q-1', queued: true });

      await run('message', 'send', '--topic-id', 'tpc-target', '-c', 'hello', '--json');

      expect(client.agentSteerQueue.append.mutate).toHaveBeenCalledWith({
        id: expect.any(String),
        request: expect.objectContaining({ agentId: 'agt-target', prompt: 'hello' }),
      });
      expect(JSON.parse(logged[0])).toMatchObject({ delivery: 'queued', topicId: 'tpc-target' });
    });

    it('keeps new-conversation options off an existing conversation', async () => {
      await run('message', 'send', '--topic-id', 'tpc-target', '-c', 'x', '--title', 'T');

      expect(client.topic.getTopicDetail.query).not.toHaveBeenCalled();
      expect(exit).toHaveBeenCalledWith(1);
    });
  });
});
