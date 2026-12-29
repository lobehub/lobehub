import { EventEmitter } from 'node:events';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { PassThrough } from 'node:stream';

import { HETERO_PREWARM_CLAIM_READY_LINE } from '@lobechat/heterogeneous-agents/protocol';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { SpawnHeteroAgentRunParams } from './agentRun';
import type * as HeteroPrewarm from './heteroPrewarm';

const { spawnMock, credentialMock, listTasksMock } = vi.hoisted(() => ({
  credentialMock: vi.fn(),
  listTasksMock: vi.fn(),
  spawnMock: vi.fn(),
}));

vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  spawn: spawnMock,
}));
vi.mock('@lobechat/device-control/agent-credentials', () => ({
  resolveAgentCredentialSpawnEnv: credentialMock,
}));
vi.mock('./agentCredentials', () => ({ agentCredentialRootDir: () => '/nonexistent' }));
vi.mock('../daemon/taskRegistry', () => ({ listTasks: listTasksMock }));

const fakeWrapper = () => {
  const child = Object.assign(new EventEmitter(), {
    kill: vi.fn(),
    pid: undefined,
    stdin: new PassThrough(),
    stdout: new PassThrough(),
  });
  return child;
};

const dispatch: SpawnHeteroAgentRunParams = {
  agentId: 'agt',
  agentType: 'claude-code',
  args: ['--model', 'sonnet'],
  assistantMessageId: 'asst',
  cwd: '/work',
  jwt: 'jwt',
  operationId: 'op',
  permissionMode: 'bypassPermissions',
  prompt: 'hi',
  serverUrl: 'https://s',
  topicId: 'tpc',
};

/** Another conversation of the agent: the dispatched topic itself just ran. */
const prewarmParams = {
  agentId: 'agt',
  agentType: 'claude-code',
  permissionMode: 'bypassPermissions',
  topicId: 'tpc_other',
};

describe('heteroPrewarm', () => {
  let mod: typeof HeteroPrewarm;

  beforeEach(async () => {
    vi.resetModules();
    spawnMock.mockReset().mockImplementation(fakeWrapper);
    credentialMock.mockReset().mockResolvedValue({ kind: 'none' });
    listTasksMock.mockReset().mockReturnValue([]);
    mod = await import('./heteroPrewarm');
  });

  it('starts nothing for an agent that never ran on this device', async () => {
    expect(await mod.prewarmHeteroAgent(prewarmParams)).toMatchObject({ status: 'skipped' });
    expect(spawnMock).not.toHaveBeenCalled();
  });

  it('starts a spare launched like the last dispatch, without any run identity', async () => {
    vi.stubEnv('LOBEHUB_JWT', 'ancestor-jwt');
    vi.stubEnv('LOBEHUB_TOPIC_ID', 'ancestor-topic');
    mod.rememberAgentRunLaunch(dispatch);

    expect(await mod.prewarmHeteroAgent(prewarmParams)).toEqual({ status: 'started' });
    expect(await mod.prewarmHeteroAgent(prewarmParams)).toEqual({ status: 'kept' });

    expect(spawnMock).toHaveBeenCalledTimes(1);
    const [, args, options] = spawnMock.mock.calls[0];
    expect(args).toEqual(expect.arrayContaining(['--prewarm', '--cwd', '/work']));
    expect(args.slice(-2)).toEqual(['--model', 'sonnet']);
    expect(options.env).not.toHaveProperty('LOBEHUB_JWT');
    expect(options.env).not.toHaveProperty('LOBEHUB_TOPIC_ID');
    vi.unstubAllEnvs();
  });

  it.skipIf(process.platform === 'win32')(
    'puts an lh running this connector first on the spare PATH, kept past a stop',
    async () => {
      mod.rememberAgentRunLaunch(dispatch);
      await mod.prewarmHeteroAgent(prewarmParams);

      const [, , options] = spawnMock.mock.calls[0];
      const shimDir = String(options.env.PATH).split(path.delimiter)[0];
      const shim = readFileSync(path.join(shimDir, 'lh'), 'utf8');
      expect(shim).toContain(process.execPath);
      expect(shim).toContain(process.argv[1]);

      // Claimed runs outlive the connector and still run `lh` through it.
      mod.disposeHeteroPrewarm();
      expect(existsSync(shimDir)).toBe(true);
      rmSync(shimDir, { force: true, recursive: true });
    },
  );

  it('never prewarms an agent whose runs use a credential or account routing', async () => {
    mod.rememberAgentRunLaunch({
      ...dispatch,
      runCredential: { kind: 'oauth' },
    } as unknown as SpawnHeteroAgentRunParams);
    expect(await mod.prewarmHeteroAgent(prewarmParams)).toMatchObject({ status: 'skipped' });

    credentialMock.mockResolvedValue({ env: {}, kind: 'spawn' });
    mod.rememberAgentRunLaunch(dispatch);
    expect(await mod.prewarmHeteroAgent(prewarmParams)).toMatchObject({ status: 'skipped' });
    expect(spawnMock).not.toHaveBeenCalled();
  });

  it('does not prewarm while a run of the topic is still going', async () => {
    mod.rememberAgentRunLaunch(dispatch);
    listTasksMock.mockReturnValue([{ pid: process.pid, topicId: 'tpc_other' }]);
    expect(await mod.prewarmHeteroAgent(prewarmParams)).toMatchObject({
      reason: 'the topic is running',
      status: 'skipped',
    });
  });

  it('does not prewarm a topic whose dispatch has started but not registered yet', async () => {
    mod.rememberAgentRunLaunch(dispatch);
    expect(await mod.prewarmHeteroAgent({ ...prewarmParams, topicId: 'tpc' })).toMatchObject({
      reason: 'the topic is running',
      status: 'skipped',
    });
    expect(spawnMock).not.toHaveBeenCalled();
  });

  it('hands the next matching dispatch to the spare, and only that one', async () => {
    mod.rememberAgentRunLaunch(dispatch);
    await mod.prewarmHeteroAgent(prewarmParams);
    const spare = spawnMock.mock.results[0].value as ReturnType<typeof fakeWrapper>;

    const claiming = mod.claimPrewarmedAgentRun(dispatch, 'hi');
    await vi.waitFor(() => expect(spare.stdin.writableEnded).toBe(true));
    spare.stdout.write(`${HETERO_PREWARM_CLAIM_READY_LINE}\n`);
    expect(await claiming).toBe(spare);

    expect(await mod.claimPrewarmedAgentRun(dispatch, 'hi')).toBeUndefined();
  });

  it("starts the spare with the agent's core instruction, and misses once it changes", async () => {
    mod.rememberAgentRunLaunch({ ...dispatch, systemPrompt: 'Answer like a pirate.' });
    await mod.prewarmHeteroAgent(prewarmParams);
    const spare = spawnMock.mock.results[0].value as ReturnType<typeof fakeWrapper>;
    const init = JSON.parse(String(spare.stdin.read()).split('\n')[0]);
    expect(init).toEqual({ systemPrompt: 'Answer like a pirate.', type: 'init' });

    expect(
      await mod.claimPrewarmedAgentRun({ ...dispatch, systemPrompt: 'Answer briefly.' }, 'hi'),
    ).toBeUndefined();
  });

  it('retires a spare of the topic when a credential run of it moves the session on', async () => {
    mod.rememberAgentRunLaunch(dispatch);
    await mod.prewarmHeteroAgent(prewarmParams);
    const spare = spawnMock.mock.results[0].value as ReturnType<typeof fakeWrapper>;

    mod.rememberAgentRunLaunch({
      ...dispatch,
      runCredential: { kind: 'oauth' },
      topicId: 'tpc_other',
    } as unknown as SpawnHeteroAgentRunParams);
    expect(spare.stdin.writableEnded).toBe(true);

    expect(
      await mod.claimPrewarmedAgentRun({ ...dispatch, topicId: 'tpc_other' }, 'hi'),
    ).toBeUndefined();
  });

  it('retires a topic spare on a cold-only run carrying credentials without excluding future prewarms', async () => {
    mod.rememberAgentRunLaunch(dispatch);
    await mod.prewarmHeteroAgent(prewarmParams);
    const spare = spawnMock.mock.results[0].value as ReturnType<typeof fakeWrapper>;

    mod.rememberAgentRunLaunch({
      ...dispatch,
      credentials: { GITHUB_TOKEN: 'ghp_test' },
      topicId: 'tpc_other',
    });
    expect(spare.stdin.writableEnded).toBe(true);

    expect(
      await mod.claimPrewarmedAgentRun(
        { ...dispatch, credentials: { GITHUB_TOKEN: 'ghp_test' }, topicId: 'tpc_other' },
        'hi',
      ),
    ).toBeUndefined();
    expect(await mod.prewarmHeteroAgent({ ...prewarmParams, topicId: 'tpc_next' })).toEqual({
      status: 'started',
    });
  });

  it.each([
    ['agentEnv', { agentEnv: { CLAUDE_CONFIG_DIR: '/custom/claude' } }],
    ['handTools', { handTools: 'device' as const }],
  ])('never prewarms an agent whose runs set %s', async (_label, extra) => {
    mod.rememberAgentRunLaunch({
      ...dispatch,
      ...(extra as Partial<SpawnHeteroAgentRunParams>),
    });
    expect(await mod.prewarmHeteroAgent(prewarmParams)).toMatchObject({ status: 'skipped' });
    expect(spawnMock).not.toHaveBeenCalled();
  });

  it('starts no spare once the connector stopped during a pending prewarm', async () => {
    mod.rememberAgentRunLaunch(dispatch);
    let lookedUp!: (value: { kind: 'none' }) => void;
    credentialMock.mockReturnValue(new Promise((resolve) => (lookedUp = resolve)));

    const prewarming = mod.prewarmHeteroAgent(prewarmParams);
    mod.disposeHeteroPrewarm();
    lookedUp({ kind: 'none' });

    expect(await prewarming).toMatchObject({ status: 'skipped' });
    expect(spawnMock).not.toHaveBeenCalled();
  });

  it('misses a dispatch launched differently from the spare', async () => {
    mod.rememberAgentRunLaunch(dispatch);
    await mod.prewarmHeteroAgent(prewarmParams);
    expect(
      await mod.claimPrewarmedAgentRun({ ...dispatch, resumeSessionId: 'sess_new' }, 'hi'),
    ).toBeUndefined();
  });
});
