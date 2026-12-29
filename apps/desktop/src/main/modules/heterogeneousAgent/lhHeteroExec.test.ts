import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';

import { HETERO_PREWARM_CLAIM_READY_LINE } from '@lobechat/heterogeneous-agents/protocol';
import { HeteroPrewarmHost } from '@lobechat/heterogeneous-agents/spawn';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { prewarmLaunchOf, settleLhHeteroExecStart, spawnLhHeteroExecSpare } from './lhHeteroExec';

const { spawnMock } = vi.hoisted(() => ({ spawnMock: vi.fn() }));

vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  spawn: spawnMock,
}));
vi.mock('@/modules/cliEmbedding', () => ({
  withEmbeddedCliEnv: (env: Record<string, string>) => ({ ...env, ELECTRON_RUN_AS_NODE: '1' }),
}));
vi.mock('@/utils/logger', () => ({
  createLogger: () => ({ debug: vi.fn(), error: vi.fn(), info: vi.fn(), warn: vi.fn() }),
}));

const fakeWrapper = () =>
  Object.assign(new EventEmitter(), {
    kill: vi.fn(),
    pid: undefined,
    stdin: new PassThrough(),
    stdout: new PassThrough(),
  });

const dispatch = {
  agentId: 'agt',
  agentType: 'claude-code',
  args: ['--model', 'sonnet'],
  assistantMessageId: 'asst',
  cwd: '/work',
  jwt: 'device-jwt',
  operationId: 'op',
  permissionMode: 'bypassPermissions' as const,
  prompt: 'hi',
  serverUrl: 'https://s',
  topicId: 'tpc',
};

const createHost = () =>
  new HeteroPrewarmHost({
    defaultCwd: () => '/work',
    hasInstalledCredential: async () => false,
    isTopicRunning: () => false,
    spawnSpare: (spec) =>
      spawnLhHeteroExecSpare(spec, { cliScript: '/cli/index.js', proxyEnv: {} }),
  });

describe('desktop lh hetero exec prewarming', () => {
  beforeEach(() => {
    spawnMock.mockReset().mockImplementation(fakeWrapper);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('starts a spare launched like the last dispatch, without any run identity', async () => {
    vi.stubEnv('LOBEHUB_JWT', 'ancestor-jwt');
    vi.stubEnv('LOBEHUB_TOPIC_ID', 'ancestor-topic');
    const host = createHost();
    host.remember(prewarmLaunchOf(dispatch));

    expect(
      await host.prewarm({ agentId: 'agt', agentType: 'claude-code', topicId: 'tpc_other' }),
    ).toEqual({ status: 'started' });

    expect(spawnMock).toHaveBeenCalledOnce();
    const [, args, options] = spawnMock.mock.calls[0];
    expect(args).toEqual(
      expect.arrayContaining(['/cli/index.js', 'hetero', 'exec', '--prewarm', '--cwd', '/work']),
    );
    expect(args.slice(-2)).toEqual(['--model', 'sonnet']);
    expect(options.detached).toBe(true);
    expect(options.env).toMatchObject({ ELECTRON_RUN_AS_NODE: '1' });
    expect(options.env).not.toHaveProperty('LOBEHUB_JWT');
    expect(options.env).not.toHaveProperty('LOBEHUB_TOPIC_ID');
  });

  it('hands the next matching dispatch to the spare and accepts it without a stdin payload', async () => {
    const host = createHost();
    host.remember(prewarmLaunchOf(dispatch));
    await host.prewarm({
      agentId: 'agt',
      agentType: 'claude-code',
      permissionMode: 'bypassPermissions',
      topicId: 'tpc_other',
    });
    const spare = spawnMock.mock.results[0].value as ReturnType<typeof fakeWrapper>;

    const launch = prewarmLaunchOf(dispatch);
    expect(host.canClaim(launch)).toBe(true);
    const claiming = host.claim(launch, { identity: { ...dispatch }, input: 'hi' });
    await vi.waitFor(() => expect(spare.stdin.writableEnded).toBe(true));
    spare.stdout.write(`${HETERO_PREWARM_CLAIM_READY_LINE}\n`);
    const claimed = await claiming;
    expect(claimed).toBe(spare);

    const onChildSpawned = vi.fn();
    await expect(
      settleLhHeteroExecStart(claimed!, { onChildSpawned, operationId: 'op' }),
    ).resolves.toEqual({ status: 'accepted' });
    expect(onChildSpawned).toHaveBeenCalledWith(spare);
    expect(host.canClaim(launch)).toBe(false);
  });

  it('never offers a credential-backed dispatch to a spare', async () => {
    const host = createHost();
    host.remember(prewarmLaunchOf({ ...dispatch, usesCredential: true }));
    expect(
      await host.prewarm({ agentId: 'agt', agentType: 'claude-code', topicId: 'tpc_other' }),
    ).toMatchObject({ status: 'skipped' });
    expect(spawnMock).not.toHaveBeenCalled();
  });

  it.each([
    ['coldOnly (run credentials)', { coldOnly: true }],
    ['denyToolPermissions', { denyToolPermissions: true }],
    ['callerTools', { callerTools: [{ api: 'run', identifier: 'tool', parameters: {} }] }],
    ['builtinTools none', { builtinTools: 'none' as const }],
    ['runtimePrompt none', { runtimePrompt: 'none' as const }],
  ])(
    'never claims a spare for %s and retires the topic spare without excluding the agent',
    async (_label, extra) => {
      const host = createHost();
      host.remember(prewarmLaunchOf(dispatch));
      await host.prewarm({
        agentId: 'agt',
        agentType: 'claude-code',
        permissionMode: 'bypassPermissions',
        topicId: 'tpc_other',
      });
      const spare = spawnMock.mock.results[0].value as ReturnType<typeof fakeWrapper>;

      const coldLaunch = prewarmLaunchOf({
        ...dispatch,
        ...(extra as Partial<typeof dispatch>),
        topicId: 'tpc_other',
      });
      host.remember(coldLaunch);
      expect(spare.stdin.writableEnded).toBe(true);
      expect(host.canClaim(coldLaunch)).toBe(false);
      expect(await host.claim(coldLaunch, { identity: { ...dispatch }, input: 'hi' })).toBe(
        undefined,
      );

      expect(
        await host.prewarm({
          agentId: 'agt',
          agentType: 'claude-code',
          permissionMode: 'bypassPermissions',
          topicId: 'tpc_next',
        }),
      ).toEqual({ status: 'started' });
    },
  );
});
