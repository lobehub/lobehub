import { EventEmitter } from 'node:events';
import { statSync } from 'node:fs';
import os from 'node:os';

import {
  HETERO_EXEC_INHERIT_PROCESS_GROUP_ENV,
  lobeHubCliGuideBlock,
} from '@lobechat/heterogeneous-agents/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { resolveCompileCacheDir } from '../utils/compileCache';
import { spawnHeteroAgentRun } from './agentRun';
import { markAgentRunStopRequested, onUnsettledAgentRunExit } from './agentRunRegistry';

const { spawnMock } = vi.hoisted(() => ({ spawnMock: vi.fn() }));
const { saveTaskMock, getTaskMock, removeTaskMock } = vi.hoisted(() => ({
  getTaskMock: vi.fn(),
  removeTaskMock: vi.fn(),
  saveTaskMock: vi.fn(),
}));
const { claimPrewarmedMock, rememberLaunchMock } = vi.hoisted(() => ({
  claimPrewarmedMock: vi.fn(),
  rememberLaunchMock: vi.fn(),
}));
const { codexIdentityMock, identityMock, hasLoginMock } = vi.hoisted(() => ({
  codexIdentityMock: vi.fn(),
  hasLoginMock: vi.fn(),
  identityMock: vi.fn(),
}));

vi.mock('node:child_process', () => ({ spawn: spawnMock }));
// Never read the developer's real `~/.lobehub/agent-credentials`.
vi.mock('./agentCredentials', () => ({
  agentCredentialRootDir: () => '/nonexistent/lobehub-test/agent-credentials',
}));
// The device's own Claude Code login, read for account routing.
vi.mock('@lobechat/heterogeneous-agents/quota-sampler', () => ({
  hasClaudeCodeLogin: hasLoginMock,
  readClaudeCodeIdentity: identityMock,
  readCodexAccountIdentity: codexIdentityMock,
}));
vi.mock('./heteroPrewarm', () => ({
  claimPrewarmedAgentRun: claimPrewarmedMock,
  rememberAgentRunLaunch: rememberLaunchMock,
}));
vi.mock('../daemon/taskRegistry', () => ({
  getTask: getTaskMock,
  removeTask: removeTaskMock,
  saveTask: saveTaskMock,
}));
// `resolveHeteroSpawnCwd` stats the candidate directories; treat every path as
// an existing directory unless a test says otherwise.
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, statSync: vi.fn() };
});

const asDirectory = { isDirectory: () => true } as ReturnType<typeof statSync>;
const mockMissingDir = (missing: string) =>
  vi
    .mocked(statSync)
    .mockImplementation((candidate) => (candidate === missing ? undefined : asDirectory) as never);

const makeFakeChild = () => {
  const child = new EventEmitter() as EventEmitter & {
    stdin: { end: ReturnType<typeof vi.fn>; write: ReturnType<typeof vi.fn> };
  };
  child.stdin = { end: vi.fn(), write: vi.fn() };
  return child;
};

const baseParams = {
  agentType: 'claudeCode',
  assistantMessageId: 'asst',
  jwt: 'jwt',
  operationId: 'op',
  prompt: 'hi',
  serverUrl: 'https://app.lobehub.com',
  topicId: 'tpc',
};

describe('spawnHeteroAgentRun', () => {
  beforeEach(() => {
    vi.mocked(statSync).mockReturnValue(asDirectory);
    saveTaskMock.mockReset();
    getTaskMock.mockReset();
    removeTaskMock.mockReset();
    claimPrewarmedMock.mockReset().mockResolvedValue(undefined);
    rememberLaunchMock.mockReset();
  });

  afterEach(() => {
    spawnMock.mockReset();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('does not hand the dispatched run an ancestor agent run identity or JWT file', () => {
    // `lh connect` running inside a Codex shell: the CLI prefers LOBEHUB_JWT_FILE over
    // LOBEHUB_JWT, so an inherited file would replace this dispatch's fresh token.
    vi.stubEnv('LOBEHUB_JWT_FILE', '/tmp/ancestor/jwt');
    vi.stubEnv('LOBEHUB_TASK_ID', 'ancestor-task');
    spawnMock.mockReturnValue(makeFakeChild());

    void spawnHeteroAgentRun({ ...baseParams, jwt: 'fresh-token' });

    const { env } = spawnMock.mock.calls[0][2];
    expect(env.LOBEHUB_JWT).toBe('fresh-token');
    expect(env).not.toHaveProperty('LOBEHUB_JWT_FILE');
    expect(env).not.toHaveProperty('LOBEHUB_TASK_ID');
  });

  it('lets the wrapper reuse the compiled CLI bundle, unless the device chose its own cache', () => {
    spawnMock.mockReturnValue(makeFakeChild());
    void spawnHeteroAgentRun({ ...baseParams, jwt: 'tok' });
    expect(spawnMock.mock.calls[0][2].env.NODE_COMPILE_CACHE).toBe(resolveCompileCacheDir());

    vi.stubEnv('NODE_COMPILE_CACHE', '/my/cache');
    spawnMock.mockReturnValue(makeFakeChild());
    void spawnHeteroAgentRun({ ...baseParams, jwt: 'tok' });
    expect(spawnMock.mock.calls[1][2].env.NODE_COMPILE_CACHE).toBe('/my/cache');
  });

  it('spawns `lh hetero exec` in server-ingest mode via the current CLI entry', async () => {
    const child = makeFakeChild();
    spawnMock.mockReturnValue(child);

    const ackPromise = spawnHeteroAgentRun({
      ...baseParams,
      cwd: '/work/dir',
      jwt: 'jwt-token',
      operationId: 'op-1',
      topicId: 'tpc-1',
    });

    expect(spawnMock).toHaveBeenCalledTimes(1);
    const [bin, args, opts] = spawnMock.mock.calls[0];

    expect(bin).toBe(process.execPath);
    expect(args).toEqual([
      ...process.execArgv,
      process.argv[1],
      'hetero',
      'exec',
      '--type',
      'claudeCode',
      '--operation-id',
      'op-1',
      '--topic',
      'tpc-1',
      '--render',
      'none',
      '--input-json',
      '-',
      '--cwd',
      '/work/dir',
    ]);
    expect(opts).toMatchObject({
      cwd: '/work/dir',
      detached: true,
      env: expect.objectContaining({
        [HETERO_EXEC_INHERIT_PROCESS_GROUP_ENV]: '1',
        LOBEHUB_ASSISTANT_MESSAGE_ID: 'asst',
        LOBEHUB_JWT: 'jwt-token',
        LOBEHUB_SERVER: 'https://app.lobehub.com',
      }),
      windowsHide: true,
    });
    expect(opts.env).not.toHaveProperty('LOBEHUB_WORKSPACE_ID');

    // stdin is only written after the child actually spawns.
    expect(child.stdin.write).not.toHaveBeenCalled();
    child.emit('spawn');

    await expect(ackPromise).resolves.toEqual({ status: 'accepted' });
    expect(child.stdin.write).toHaveBeenCalledWith(
      JSON.stringify([lobeHubCliGuideBlock, { text: 'hi', type: 'text' }]),
    );
    expect(child.stdin.end).toHaveBeenCalledTimes(1);
  });

  it.each([undefined, 'agt_dispatched'])(
    'replaces the launcher conversation context with dispatched agent %s',
    async (agentId) => {
      for (const key of ['AGENT', 'TASK', 'OPERATION', 'TOPIC', 'WORKSPACE', 'ASSISTANT_MESSAGE']) {
        vi.stubEnv(`LOBEHUB_${key}_ID`, `launcher-${key}`);
      }
      const child = makeFakeChild();
      spawnMock.mockReturnValue(child);

      const ack = spawnHeteroAgentRun({ ...baseParams, agentId, assistantMessageId: undefined });
      const env = spawnMock.mock.calls[0][2].env;
      expect(env.LOBEHUB_OPERATION_ID).toBe('op');
      expect(env.LOBEHUB_TOPIC_ID).toBe('tpc');
      expect(env.LOBEHUB_AGENT_ID).toBe(agentId);
      for (const key of ['TASK', 'WORKSPACE', 'ASSISTANT_MESSAGE']) {
        expect(env).not.toHaveProperty(`LOBEHUB_${key}_ID`);
      }
      child.emit('spawn');
      await expect(ack).resolves.toEqual({ status: 'accepted' });
    },
  );

  it('starts the wrapper from home so its inner preflight can report a missing cwd', async () => {
    const missingCwd = '/missing';
    const child = makeFakeChild();
    spawnMock.mockReturnValue(child);
    mockMissingDir(missingCwd);

    const ackPromise = spawnHeteroAgentRun({ ...baseParams, cwd: missingCwd });

    const [, args, options] = spawnMock.mock.calls[0];
    const cwdArgIndex = args.indexOf('--cwd');
    expect(options.cwd).toBe(os.homedir());
    expect(args[cwdArgIndex + 1]).toBe(missingCwd);
    child.emit('spawn');

    await expect(ackPromise).resolves.toEqual({ status: 'accepted' });
    expect(child.stdin.write).toHaveBeenCalledWith(
      JSON.stringify([lobeHubCliGuideBlock, { text: 'hi', type: 'text' }]),
    );
  });

  it('rejects when the wrapper process still fails to spawn from the fallback cwd', async () => {
    const missingCwd = '/missing';
    const child = makeFakeChild();
    spawnMock.mockReturnValue(child);
    mockMissingDir(missingCwd);

    const ackPromise = spawnHeteroAgentRun({ ...baseParams, cwd: missingCwd });
    child.emit('error', new Error('spawn EACCES'));

    await expect(ackPromise).resolves.toEqual({ reason: 'spawn EACCES', status: 'rejected' });
    expect(child.stdin.write).not.toHaveBeenCalled();
  });

  it('hands the caller tools and built-in tool switch to the wrapper in its input envelope', async () => {
    const child = makeFakeChild();
    spawnMock.mockReturnValue(child);
    const callerTools = [{ name: 'cad_step', parameters: { type: 'object' } }];

    const ackPromise = spawnHeteroAgentRun({ ...baseParams, builtinTools: 'none', callerTools });
    child.emit('spawn');
    await ackPromise;

    const written = JSON.parse(child.stdin.write.mock.calls[0][0]);
    expect(written).toMatchObject({ builtinTools: 'none', callerTools });
  });

  it('drops the lh guide and tells the wrapper about a runtimePrompt none run', async () => {
    const child = makeFakeChild();
    spawnMock.mockReturnValue(child);

    const ackPromise = spawnHeteroAgentRun({ ...baseParams, runtimePrompt: 'none' });
    child.emit('spawn');
    await ackPromise;

    const written = JSON.parse(child.stdin.write.mock.calls[0][0]);
    expect(written).toEqual({ content: [{ text: 'hi', type: 'text' }], runtimePrompt: 'none' });
  });

  it('forwards the topic workspace as LOBEHUB_WORKSPACE_ID for ingest', async () => {
    const child = makeFakeChild();
    spawnMock.mockReturnValue(child);

    const ackPromise = spawnHeteroAgentRun({
      ...baseParams,
      workspaceId: 'ws-lobehub',
    });
    child.emit('spawn');
    await ackPromise;

    const [, , opts] = spawnMock.mock.calls[0];
    expect(opts.env).toEqual(
      expect.objectContaining({
        LOBEHUB_WORKSPACE_ID: 'ws-lobehub',
      }),
    );
  });

  it('forwards a Claude Code launch source opt-out to the wrapper', async () => {
    vi.stubEnv('CLAUDE_CODE_ENTRYPOINT', 'lobehub');
    const child = makeFakeChild();
    spawnMock.mockReturnValue(child);

    const ack = spawnHeteroAgentRun({
      ...baseParams,
      agentType: 'claude-code',
      claudeCodeEntrypoint: '',
    });
    await vi.waitFor(() => expect(spawnMock).toHaveBeenCalled());
    child.emit('spawn');

    expect(await ack).toEqual({ status: 'accepted' });
    expect(spawnMock.mock.calls[0][2].env.CLAUDE_CODE_ENTRYPOINT).toBe('');
  });

  it('hands a Claude Code run to a prewarmed agent instead of spawning one', async () => {
    const prewarmed = Object.assign(makeFakeChild(), { pid: 4242 });
    claimPrewarmedMock.mockResolvedValue(prewarmed);

    const ack = await spawnHeteroAgentRun({
      ...baseParams,
      agentId: 'agt',
      agentType: 'claude-code',
      prompt: 'do it',
    });

    expect(ack).toEqual({ status: 'accepted' });
    expect(spawnMock).not.toHaveBeenCalled();
    expect(rememberLaunchMock).toHaveBeenCalledWith(expect.objectContaining({ agentId: 'agt' }));
    const [claimedParams, input] = claimPrewarmedMock.mock.calls[0];
    expect(claimedParams).toMatchObject({ operationId: 'op', topicId: 'tpc' });
    expect(JSON.stringify(input)).toContain('do it');
    // Tracked like a cold run, so Stop finds it by operation id.
    expect(saveTaskMock).toHaveBeenCalledWith(
      expect.objectContaining({ operationId: 'op', pid: 4242, topicId: 'tpc' }),
    );
  });

  it('spawns cold when no prewarmed agent takes the run', async () => {
    const child = makeFakeChild();
    spawnMock.mockReturnValue(child);

    const ack = spawnHeteroAgentRun({ ...baseParams, agentType: 'claude-code' });
    await vi.waitFor(() => expect(spawnMock).toHaveBeenCalled());
    child.emit('spawn');

    expect(await ack).toEqual({ status: 'accepted' });
    expect(claimPrewarmedMock).toHaveBeenCalledTimes(1);
  });

  it('spawns a run carrying run credentials cold so they reach its env', async () => {
    claimPrewarmedMock.mockResolvedValue(Object.assign(makeFakeChild(), { pid: 4242 }));
    const child = makeFakeChild();
    spawnMock.mockReturnValue(child);

    const ack = spawnHeteroAgentRun({
      ...baseParams,
      agentType: 'claude-code',
      credentials: { GITHUB_TOKEN: 'ghp_test' },
    });
    await vi.waitFor(() => expect(spawnMock).toHaveBeenCalled());
    child.emit('spawn');

    expect(await ack).toEqual({ status: 'accepted' });
    expect(claimPrewarmedMock).not.toHaveBeenCalled();
    expect(spawnMock.mock.calls[0][2].env.GITHUB_TOKEN).toBe('ghp_test');
  });

  it('never offers an account-routed run to a prewarmed agent', async () => {
    hasLoginMock.mockResolvedValue(true);
    identityMock.mockResolvedValue({ externalAccountId: 'acc-default' });
    const child = makeFakeChild();
    spawnMock.mockReturnValue(child);

    const ack = spawnHeteroAgentRun({
      ...baseParams,
      agentType: 'claude-code',
      claudeAccountRouting: { candidates: [{ externalAccountId: 'acc-default' }], mode: 'pinned' },
    });
    await vi.waitFor(() => expect(spawnMock).toHaveBeenCalled());
    child.emit('spawn');
    await ack;

    expect(claimPrewarmedMock).not.toHaveBeenCalled();
  });

  it.each([
    ['agentEnv', { agentEnv: { CLAUDE_CONFIG_DIR: '/custom/claude' } }],
    ['handTools', { handTools: 'device' as const }],
    ['denyToolPermissions', { denyToolPermissions: true }],
    ['callerTools', { callerTools: [{ api: 'run', identifier: 'tool', parameters: {} }] }],
    ['builtinTools none', { builtinTools: 'none' as const }],
    ['brainExec', { brainExec: { handDeviceId: 'dev-1', mode: 'local-system' as const } }],
    ['runtimePrompt none', { runtimePrompt: 'none' as const }],
  ])('spawns a run with %s cold instead of claiming a spare', async (_label, extra) => {
    claimPrewarmedMock.mockResolvedValue(Object.assign(makeFakeChild(), { pid: 4242 }));
    const child = makeFakeChild();
    spawnMock.mockReturnValue(child);

    const ack = spawnHeteroAgentRun({
      ...baseParams,
      agentType: 'claude-code',
      ...(extra as Partial<typeof baseParams>),
    });
    await vi.waitFor(() => expect(spawnMock).toHaveBeenCalled());
    child.emit('spawn');

    expect(await ack).toEqual({ status: 'accepted' });
    expect(claimPrewarmedMock).not.toHaveBeenCalled();
  });

  it('appends --resume when resuming a session', () => {
    const child = makeFakeChild();
    spawnMock.mockReturnValue(child);

    void spawnHeteroAgentRun({ ...baseParams, resumeSessionId: 'sess-9' });

    const [, args] = spawnMock.mock.calls[0];
    expect(args).toContain('--resume');
    expect(args).toContain('sess-9');
  });

  it('forwards resolved args to lh hetero exec', () => {
    const child = makeFakeChild();
    spawnMock.mockReturnValue(child);

    void spawnHeteroAgentRun({
      ...baseParams,
      args: ['--model', 'opus', '--effort', 'high'],
    });

    const [, args] = spawnMock.mock.calls[0];
    expect(args.slice(-4)).toEqual(['--model', 'opus', '--effort', 'high']);
  });

  it('sends a content-block array to stdin when systemContext is provided', async () => {
    const child = makeFakeChild();
    spawnMock.mockReturnValue(child);

    const ackPromise = spawnHeteroAgentRun({
      ...baseParams,
      prompt: 'do it',
      systemContext: 'workspace rules',
    });
    child.emit('spawn');
    await ackPromise;

    expect(child.stdin.write).toHaveBeenCalledWith(
      JSON.stringify([
        { text: 'workspace rules', type: 'text' },
        lobeHubCliGuideBlock,
        { text: 'do it', type: 'text' },
      ]),
    );
  });

  it('sends recovery history only in the resume fallback prompt', async () => {
    const child = makeFakeChild();
    spawnMock.mockReturnValue(child);

    const ackPromise = spawnHeteroAgentRun({
      ...baseParams,
      prompt: 'continue',
      resumeFallbackSystemContext: 'workspace rules\n\nprevious conversation',
      resumeSessionId: 'session-1',
      systemContext: 'workspace rules',
    });
    child.emit('spawn');
    await ackPromise;

    expect(child.stdin.write).toHaveBeenCalledWith(
      JSON.stringify({
        content: [
          { text: 'workspace rules', type: 'text' },
          { text: 'continue', type: 'text' },
        ],
        resumeFallback: [
          { text: 'workspace rules\n\nprevious conversation', type: 'text' },
          // Resuming, so the primary prompt above skips the CLI introduction the
          // first turn already delivered — but the fallback starts a fresh
          // session, which has to be told again.
          lobeHubCliGuideBlock,
          { text: 'continue', type: 'text' },
        ],
      }),
    );
  });

  it('skips the CLI introduction when it resumes an existing session', async () => {
    const child = makeFakeChild();
    spawnMock.mockReturnValue(child);

    const ackPromise = spawnHeteroAgentRun({ ...baseParams, resumeSessionId: 'session-1' });
    child.emit('spawn');
    await ackPromise;

    expect(child.stdin.write).toHaveBeenCalledWith(JSON.stringify('hi'));
  });

  it('appends image blocks to stdin when imageList is provided', async () => {
    const child = makeFakeChild();
    spawnMock.mockReturnValue(child);

    const ackPromise = spawnHeteroAgentRun({
      ...baseParams,
      imageList: [{ id: 'file-1', url: 'https://signed/a.png' }],
      prompt: 'look at this',
    });
    child.emit('spawn');
    await ackPromise;

    expect(child.stdin.write).toHaveBeenCalledWith(
      JSON.stringify([
        lobeHubCliGuideBlock,
        { text: 'look at this', type: 'text' },
        { source: { id: 'file-1', type: 'url', url: 'https://signed/a.png' }, type: 'image' },
      ]),
    );
  });

  // ─── Cancel regression: process registration ───
  // The connect daemon must register the spawned CLI child into the task
  // registry so `cancelHeteroTask` dispatched from the server can resolve it
  // by operationId and signal the whole process group.

  it('registers the spawned child PID into the task registry on spawn', async () => {
    const child = makeFakeChild();
    Object.defineProperty(child, 'pid', { value: 12345 });
    spawnMock.mockReturnValue(child);

    const ackPromise = spawnHeteroAgentRun({
      ...baseParams,
      agentType: 'devin',
      operationId: 'op-cancel-reg',
      topicId: 'tpc-cancel-reg',
      workspaceId: 'ws-reg',
    });
    child.emit('spawn');
    await ackPromise;

    expect(saveTaskMock).toHaveBeenCalledWith(
      expect.objectContaining({
        agentType: 'devin',
        operationId: 'op-cancel-reg',
        pid: 12345,
        taskId: 'op-cancel-reg',
        topicId: 'tpc-cancel-reg',
        workspaceId: 'ws-reg',
      }),
    );
  });

  it('removes the task registry entry on child exit when the PID still matches', async () => {
    vi.spyOn(process, 'kill').mockImplementation(() => {
      throw Object.assign(new Error('process group exited'), { code: 'ESRCH' });
    });
    const child = makeFakeChild();
    Object.defineProperty(child, 'pid', { value: 9988 });
    spawnMock.mockReturnValue(child);
    // The exit handler checks getTask to guard against stale exits clearing a
    // newer entry — simulate the registry still owning this PID.
    getTaskMock.mockReturnValue({ pid: 9988 });

    const ackPromise = spawnHeteroAgentRun({
      ...baseParams,
      operationId: 'op-exit-cleanup',
    });
    child.emit('spawn');
    await ackPromise;

    child.emit('exit', 0, null);

    expect(getTaskMock).toHaveBeenCalledWith('op-exit-cleanup');
    expect(removeTaskMock).toHaveBeenCalledWith('op-exit-cleanup');
  });

  it('retains cancellation identity when descendants outlive the wrapper', async () => {
    vi.spyOn(process, 'kill').mockReturnValue(true);
    const child = Object.assign(makeFakeChild(), { pid: 9988 });
    spawnMock.mockReturnValue(child);
    getTaskMock.mockReturnValue({ pid: 9988 });
    const ack = spawnHeteroAgentRun({ ...baseParams, operationId: 'op-live-descendant' });
    child.emit('spawn');
    await ack;
    child.emit('exit', 0, null);
    expect(removeTaskMock).not.toHaveBeenCalled();
  });

  it.each([
    ['killed outright', null, 'SIGKILL'],
    ['caught SIGTERM and reported only cancelled', 143, null],
  ] as const)(
    'keeps the entry and asks the daemon to settle a wrapper %s',
    async (_label, code, signal) => {
      vi.spyOn(process, 'kill').mockImplementation(() => {
        throw Object.assign(new Error('process group exited'), { code: 'ESRCH' });
      });
      const unsettled = vi.fn();
      onUnsettledAgentRunExit(unsettled);
      const child = Object.assign(makeFakeChild(), { pid: 9977 });
      spawnMock.mockReturnValue(child);
      getTaskMock.mockReturnValue({ pid: 9977 });
      const ack = spawnHeteroAgentRun({
        ...baseParams,
        agentType: 'antigravity',
        operationId: `op-unsettled-${code}`,
      });
      await vi.waitFor(() => expect(spawnMock).toHaveBeenCalled());
      child.emit('spawn');
      await ack;

      child.emit('exit', code, signal);

      expect(removeTaskMock).not.toHaveBeenCalled();
      expect(unsettled).toHaveBeenCalledTimes(1);
      onUnsettledAgentRunExit(undefined);
    },
  );

  it('drops the entry of a killed remote-platform wrapper, whose stop the server never confirms', async () => {
    vi.spyOn(process, 'kill').mockImplementation(() => {
      throw Object.assign(new Error('process group exited'), { code: 'ESRCH' });
    });
    const unsettled = vi.fn();
    onUnsettledAgentRunExit(unsettled);
    const child = Object.assign(makeFakeChild(), { pid: 9944 });
    spawnMock.mockReturnValue(child);
    getTaskMock.mockReturnValue({ pid: 9944 });
    const ack = spawnHeteroAgentRun({
      ...baseParams,
      agentType: 'openclaw',
      operationId: 'op-remote-killed',
    });
    child.emit('spawn');
    await ack;

    child.emit('exit', null, 'SIGKILL');

    expect(removeTaskMock).toHaveBeenCalledWith('op-remote-killed');
    expect(unsettled).not.toHaveBeenCalled();
    onUnsettledAgentRunExit(undefined);
  });

  it('drops the entry of a killed wrapper when the daemon cannot settle runs (managed device)', async () => {
    vi.spyOn(process, 'kill').mockImplementation(() => {
      throw Object.assign(new Error('process group exited'), { code: 'ESRCH' });
    });
    onUnsettledAgentRunExit(undefined);
    const child = Object.assign(makeFakeChild(), { pid: 9955 });
    spawnMock.mockReturnValue(child);
    getTaskMock.mockReturnValue({ pid: 9955 });
    const ack = spawnHeteroAgentRun({ ...baseParams, operationId: 'op-managed-killed' });
    child.emit('spawn');
    await ack;

    child.emit('exit', null, 'SIGKILL');

    expect(removeTaskMock).toHaveBeenCalledWith('op-managed-killed');
  });

  it('removes the entry of a wrapper the server stopped, without a settle request', async () => {
    vi.spyOn(process, 'kill').mockImplementation(() => {
      throw Object.assign(new Error('process group exited'), { code: 'ESRCH' });
    });
    const unsettled = vi.fn();
    onUnsettledAgentRunExit(unsettled);
    const child = Object.assign(makeFakeChild(), { pid: 9966 });
    spawnMock.mockReturnValue(child);
    getTaskMock.mockReturnValue({ pid: 9966 });
    const ack = spawnHeteroAgentRun({ ...baseParams, operationId: 'op-server-stop' });
    child.emit('spawn');
    await ack;

    markAgentRunStopRequested('op-server-stop');
    child.emit('exit', 130, null);

    expect(removeTaskMock).toHaveBeenCalledWith('op-server-stop');
    expect(unsettled).not.toHaveBeenCalled();
    onUnsettledAgentRunExit(undefined);
  });

  it('does not remove the registry entry on exit when a newer PID replaced it', async () => {
    const child = makeFakeChild();
    Object.defineProperty(child, 'pid', { value: 7777 });
    spawnMock.mockReturnValue(child);
    // A newer run reused the same operationId with a different PID.
    getTaskMock.mockReturnValue({ pid: 8888 });

    const ackPromise = spawnHeteroAgentRun({
      ...baseParams,
      operationId: 'op-stale-exit',
    });
    child.emit('spawn');
    await ackPromise;

    child.emit('exit', 0, null);

    expect(removeTaskMock).not.toHaveBeenCalled();
  });
});

describe('spawnHeteroAgentRun Claude Code account routing', () => {
  beforeEach(() => {
    vi.mocked(statSync).mockReturnValue(asDirectory);
    identityMock.mockResolvedValue({ externalAccountId: 'acc-default' });
    hasLoginMock.mockResolvedValue(true);
  });

  afterEach(() => {
    spawnMock.mockReset();
  });

  it('rejects a run pinned to an account this device is not signed in to', async () => {
    const result = await spawnHeteroAgentRun({
      ...baseParams,
      claudeAccountRouting: {
        candidates: [{ externalAccountId: 'acc-other', name: 'other@example.com' }],
        mode: 'pinned',
      },
    });

    expect(result.status).toBe('rejected');
    expect(result.reason).toContain('other@example.com');
    expect(spawnMock).not.toHaveBeenCalled();
  });

  it('runs a run pinned to the account this device is signed in to', async () => {
    const child = makeFakeChild();
    spawnMock.mockReturnValue(child);

    const pending = spawnHeteroAgentRun({
      ...baseParams,
      claudeAccountRouting: { candidates: [{ externalAccountId: 'acc-default' }], mode: 'pinned' },
    });
    await vi.waitFor(() => expect(spawnMock).toHaveBeenCalled());
    child.emit('spawn');

    expect(await pending).toEqual({ status: 'accepted' });
  });
});

describe('spawnHeteroAgentRun Codex account routing', () => {
  const pinned = (externalAccountId: string) => ({
    agentType: 'codex',
    codexAccountRouting: {
      candidates: [{ externalAccountId, name: `${externalAccountId}@example.com` }],
      mode: 'pinned' as const,
    },
  });

  beforeEach(() => {
    vi.mocked(statSync).mockReturnValue(asDirectory);
    codexIdentityMock.mockResolvedValue({ externalAccountId: 'seat-a' });
  });

  afterEach(() => {
    spawnMock.mockReset();
    vi.unstubAllEnvs();
  });

  it('rejects a run the pool pinned to another Codex account than this device holds', async () => {
    const result = await spawnHeteroAgentRun({ ...baseParams, ...pinned('seat-b') });

    expect(result).toEqual({
      reason: expect.stringContaining('seat-b@example.com'),
      status: 'rejected',
    });
    expect(spawnMock).not.toHaveBeenCalled();
  });

  it('runs a run pinned to the Codex account this device is signed in to', async () => {
    vi.stubEnv('CODEX_API_KEY', 'ambient-key');
    vi.stubEnv('OPENAI_API_KEY', 'ambient-key');
    const child = makeFakeChild();
    spawnMock.mockReturnValue(child);

    const pending = spawnHeteroAgentRun({ ...baseParams, ...pinned('seat-a') });
    await vi.waitFor(() => expect(spawnMock).toHaveBeenCalled());
    child.emit('spawn');

    expect(await pending).toEqual({ status: 'accepted' });
    expect(codexIdentityMock).toHaveBeenCalledOnce();
    // The pool chose a subscription login: an inherited API key must not outrank it.
    const childEnv = spawnMock.mock.calls[0][2].env;
    expect(childEnv).not.toHaveProperty('CODEX_API_KEY');
    expect(childEnv).not.toHaveProperty('OPENAI_API_KEY');
  });
});

describe('spawnHeteroAgentRun brainExec session pre-seeding', () => {
  it('forwards brainExec in stdin payload', async () => {
    vi.mocked(statSync).mockReturnValue(asDirectory);
    const child = makeFakeChild();
    spawnMock.mockReturnValue(child);

    const pending = spawnHeteroAgentRun({
      ...baseParams,
      brainExec: {
        deviceName: 'MacBook Pro',
        handDeviceId: 'dev_hand_1',
        handDeviceWorkspaceId: 'ws_1',
        handWorkingDirectory: '/Users/dev/repo',
        mode: 'local-system',
      },
    });
    await vi.waitFor(() => expect(spawnMock).toHaveBeenCalled());
    child.emit('spawn');
    expect(await pending).toEqual({ status: 'accepted' });

    const written = vi
      .mocked(child.stdin.write)
      .mock.calls.map(([c]) => String(c))
      .join('');
    const parsed = JSON.parse(written);
    expect(parsed.brainExec).toEqual({
      deviceName: 'MacBook Pro',
      handDeviceId: 'dev_hand_1',
      handDeviceWorkspaceId: 'ws_1',
      handWorkingDirectory: '/Users/dev/repo',
      mode: 'local-system',
    });
  });

  it('hosts a loopback proxy for claude-oauth-local-proxy, keeps the real token out of child env, and closes it on exit', async () => {
    vi.mocked(statSync).mockReturnValue(asDirectory);
    const tmpRoot = await import('node:fs/promises').then((m) =>
      m.mkdtemp(`${os.tmpdir()}/lobe-agent-run-local-proxy-`),
    );
    const child = makeFakeChild();
    spawnMock.mockReturnValue(child);
    vi.stubEnv('CLAUDE_CODE_OAUTH_TOKEN', 'ambient-oauth-should-be-cleared');

    // Use a writable temp root for the seeded CLAUDE_CONFIG_DIR in this test.
    const credsMod = await import('./agentCredentials');
    vi.spyOn(credsMod, 'agentCredentialRootDir').mockReturnValue(tmpRoot);

    const pending = spawnHeteroAgentRun({
      ...baseParams,
      agentType: 'claude-code',
      brainExec: {
        handDeviceId: 'dev_hand_1',
        mode: 'local-system',
      },
      runCredential: {
        provider: 'claude-code',
        secret: {
          expiresAt: '2027-01-01T00:00:00.000Z',
          token: 'sk-ant-oat-super-secret',
          type: 'claude-oauth-local-proxy',
        },
      },
    });
    await vi.waitFor(() => expect(spawnMock).toHaveBeenCalled());
    child.emit('spawn');
    expect(await pending).toEqual({ status: 'accepted' });

    const childEnv = spawnMock.mock.calls[0][2].env as Record<string, string | undefined>;
    expect(childEnv.ANTHROPIC_BASE_URL).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(childEnv.ANTHROPIC_AUTH_TOKEN).toBeTruthy();
    expect(childEnv.ANTHROPIC_AUTH_TOKEN).not.toContain('sk-ant-oat-super-secret');
    expect(childEnv.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined();
    expect(JSON.stringify(childEnv)).not.toContain('sk-ant-oat-super-secret');

    const proxyUrl = childEnv.ANTHROPIC_BASE_URL!;
    // Proxy responds to unauthorized requests while alive (401, not connection refused).
    const aliveRes = await fetch(`${proxyUrl}/v1/messages`, { method: 'POST' });
    expect(aliveRes.status).toBe(401);

    // Exiting the child tears down the ephemeral loopback proxy immediately.
    child.emit('exit', 0, null);
    await vi.waitFor(async () => {
      await expect(fetch(`${proxyUrl}/v1/messages`, { method: 'POST' })).rejects.toThrow();
    });

    await import('node:fs/promises').then((m) =>
      m.rm(tmpRoot, { force: true, recursive: true }).catch(() => {}),
    );
  });

  it('rejects an expired claude-oauth-local-proxy credential without spawning', async () => {
    vi.mocked(statSync).mockReturnValue(asDirectory);
    const result = await spawnHeteroAgentRun({
      ...baseParams,
      agentType: 'claude-code',
      runCredential: {
        provider: 'claude-code',
        secret: {
          expiresAt: '2020-01-01T00:00:00.000Z',
          token: 'sk-ant-oat-expired',
          type: 'claude-oauth-local-proxy',
        },
      },
    });

    expect(result.status).toBe('rejected');
    expect(result.reason).toMatch(/expired/i);
    expect(spawnMock).not.toHaveBeenCalled();
  });
});
