import { EventEmitter } from 'node:events';

import { describe, expect, it, vi } from 'vitest';

import { executeGatewayAgentRun, type GatewayAgentRunDeps } from '../gatewayAgentRun';

const createDeps = (ctr: Partial<GatewayAgentRunDeps['heterogeneousAgentCtr']> = {}) =>
  ({
    getServerUrl: vi.fn().mockResolvedValue('https://app.lobehub.com'),
    heterogeneousAgentCtr: {
      getClaudeCodeInheritedRoutingEnv: vi.fn().mockResolvedValue({}),
      listClaudeCodeAccounts: vi.fn().mockResolvedValue([]),
      resolveClaudeCodeAccount: vi.fn().mockResolvedValue({ kind: 'missing' }),
      spawnLhHeteroExec: vi.fn().mockResolvedValue({ status: 'accepted' }),
      ...ctr,
    },
    platformTasks: new Map(),
    // Never read this machine's real credential store.
    resolveAgentCredential: vi.fn().mockResolvedValue({ kind: 'none' }),
  }) as unknown as GatewayAgentRunDeps;

const request = (extra: Record<string, unknown> = {}) =>
  ({
    agentType: 'claude-code',
    jwt: 'dispatch-jwt',
    operationId: 'op-1',
    prompt: 'hi',
    topicId: 'topic-1',
    type: 'agent_run_request',
    ...extra,
  }) as Parameters<typeof executeGatewayAgentRun>[0];

describe('executeGatewayAgentRun', () => {
  it('spawns an unrouted run without reading the local logins', async () => {
    const deps = createDeps();

    expect(await executeGatewayAgentRun(request(), deps)).toEqual({ status: 'accepted' });
    expect(deps.heterogeneousAgentCtr.listClaudeCodeAccounts).not.toHaveBeenCalled();
    expect(deps.heterogeneousAgentCtr.spawnLhHeteroExec).toHaveBeenCalledWith(
      expect.objectContaining({
        accountEnv: {
          CLAUDE_CODE_DISABLE_TERMINAL_TITLE: '1',
          CLAUDE_CODE_ENTRYPOINT: 'lobehub',
        },
        jwt: 'dispatch-jwt',
      }),
    );
  });

  it('hands the saved keys its person allowed to the agent process only', async () => {
    const redeemRunCredentials = vi.fn().mockResolvedValue({
      ANTHROPIC_API_KEY: 'would-replace-the-login',
      DEEPSEEK_API_KEY: 'synthetic-value',
    });
    const getAccessToken = async () => 'login';
    const deps = { ...createDeps(), getAccessToken, redeemRunCredentials };

    await executeGatewayAgentRun(request({ credentialTicket: 'ticket-1' }), deps);

    expect(redeemRunCredentials).toHaveBeenCalledWith('ticket-1', {
      serverUrl: 'https://app.lobehub.com',
      token: 'login',
    });
    const [{ accountEnv }] = vi.mocked(deps.heterogeneousAgentCtr.spawnLhHeteroExec).mock.calls[0];
    expect(accountEnv).toMatchObject({
      DEEPSEEK_API_KEY: 'synthetic-value',
      LOBEHUB_MASKED_ENV: 'DEEPSEEK_API_KEY',
    });
    expect(accountEnv).not.toHaveProperty('ANTHROPIC_API_KEY');
  });

  it('runs without the saved keys when they cannot be fetched', async () => {
    const redeemRunCredentials = vi.fn().mockRejectedValue(new Error('offline'));
    const getAccessToken = async () => 'login';
    const deps = { ...createDeps(), getAccessToken, redeemRunCredentials };

    expect(await executeGatewayAgentRun(request({ credentialTicket: 'ticket-1' }), deps)).toEqual({
      status: 'accepted',
    });
    await executeGatewayAgentRun(request(), deps);
    expect(redeemRunCredentials).toHaveBeenCalledTimes(1);
  });

  it('passes runtimePrompt none to the embedded CLI', async () => {
    const deps = createDeps();

    await executeGatewayAgentRun(request({ runtimePrompt: 'none' }), deps);

    expect(deps.heterogeneousAgentCtr.spawnLhHeteroExec).toHaveBeenCalledWith(
      expect.objectContaining({ runtimePrompt: 'none' }),
    );
  });

  it('hands the embedded CLI the machine a moved run works on', async () => {
    const deps = createDeps();
    const brainExec = {
      handDeviceId: 'studio',
      handWorkingDirectory: '/Users/me/app',
      mode: 'local-system' as const,
    };

    await executeGatewayAgentRun(request({ brainExec }), deps);

    expect(deps.heterogeneousAgentCtr.spawnLhHeteroExec).toHaveBeenCalledWith(
      expect.objectContaining({ brainExec }),
    );
  });

  it('records the spawned wrapper and reports its exit for settlement', async () => {
    const child = Object.assign(new EventEmitter(), { pid: 4242 });
    const gatewayRuns = { exited: vi.fn(), spawned: vi.fn() };
    const deps = {
      ...createDeps({
        spawnLhHeteroExec: vi.fn(async ({ onChildSpawned }) => {
          onChildSpawned?.(child as never);
          return { status: 'accepted' as const };
        }),
      }),
      gatewayRuns,
    };

    await executeGatewayAgentRun(request({ agentType: 'codex', workspaceId: 'ws-1' }), deps);
    expect(gatewayRuns.spawned).toHaveBeenCalledWith({
      agentType: 'codex',
      operationId: 'op-1',
      pid: 4242,
      topicId: 'topic-1',
      workspaceId: 'ws-1',
    });

    child.emit('exit', 143, null);
    expect(deps.platformTasks.has('op-1')).toBe(false);
    expect(gatewayRuns.exited).toHaveBeenCalledWith('op-1', 4242, 143, null);
  });

  it('passes the Claude Code launch source opt-out to the embedded CLI', async () => {
    const deps = createDeps();

    await executeGatewayAgentRun(request({ claudeCodeEntrypoint: '' }), deps);

    expect(deps.heterogeneousAgentCtr.spawnLhHeteroExec).toHaveBeenCalledWith(
      expect.objectContaining({ accountEnv: { CLAUDE_CODE_ENTRYPOINT: '' } }),
    );
  });

  it.each([undefined, '', '   '])(
    'rejects a missing/blank dispatch token (%j) without launching',
    async (jwt) => {
      const deps = createDeps();

      expect(await executeGatewayAgentRun(request({ jwt }), deps)).toEqual({
        reason: 'Missing operation token',
        status: 'rejected',
      });
      expect(deps.heterogeneousAgentCtr.spawnLhHeteroExec).not.toHaveBeenCalled();
    },
  );

  it('spawns a routed run on the profile of its account', async () => {
    const deps = createDeps({
      listClaudeCodeAccounts: vi.fn().mockResolvedValue([
        { configDir: null, identity: { externalAccountId: 'acc-default' } },
        { configDir: '/profiles/acc-pinned', identity: { externalAccountId: 'acc-pinned' } },
      ]),
      resolveClaudeCodeAccount: vi
        .fn()
        .mockResolvedValue({ configDir: '/profiles/acc-pinned', kind: 'profile' }),
    });

    await executeGatewayAgentRun(
      request({
        claudeAccountRouting: { candidates: [{ externalAccountId: 'acc-pinned' }], mode: 'pinned' },
      }),
      deps,
    );

    expect(deps.heterogeneousAgentCtr.spawnLhHeteroExec).toHaveBeenCalledWith(
      expect.objectContaining({
        accountEnv: {
          CLAUDE_CODE_DISABLE_TERMINAL_TITLE: '1',
          CLAUDE_CODE_ENTRYPOINT: 'lobehub',
          CLAUDE_CONFIG_DIR: '/profiles/acc-pinned',
          LOBEHUB_ROUTED_ACCOUNT_ID: 'acc-pinned',
        },
      }),
    );
  });

  it('rejects a run pinned to an account this desktop is not signed in to', async () => {
    const deps = createDeps({
      listClaudeCodeAccounts: vi
        .fn()
        .mockResolvedValue([{ configDir: null, identity: { externalAccountId: 'acc-default' } }]),
    });

    const ack = await executeGatewayAgentRun(
      request({
        claudeAccountRouting: {
          candidates: [{ externalAccountId: 'acc-pinned', name: 'pinned@example.com' }],
          mode: 'pinned',
        },
      }),
      deps,
    );

    expect(ack).toEqual({
      reason: expect.stringContaining('pinned@example.com'),
      status: 'rejected',
    });
    expect(deps.heterogeneousAgentCtr.spawnLhHeteroExec).not.toHaveBeenCalled();
  });

  it('runs a Codex run on the account the pool pinned when this desktop is signed in to it', async () => {
    const deps = {
      ...createDeps(),
      readCodexIdentity: vi.fn().mockResolvedValue({ externalAccountId: 'seat-a' }),
    };
    const routing = { candidates: [{ externalAccountId: 'seat-a' }], mode: 'pinned' };

    expect(
      await executeGatewayAgentRun(
        request({ agentType: 'codex', codexAccountRouting: routing }),
        deps,
      ),
    ).toEqual({ status: 'accepted' });
    expect(deps.heterogeneousAgentCtr.spawnLhHeteroExec).toHaveBeenCalledWith(
      expect.objectContaining({
        accountEnv: {},
        // An inherited API key would outrank the pool's subscription login.
        accountUnsetEnv: ['CODEX_API_KEY', 'OPENAI_API_KEY'],
        agentType: 'codex',
      }),
    );
  });

  it('rejects a Codex run pinned to an account this desktop is not signed in to', async () => {
    const deps = {
      ...createDeps(),
      readCodexIdentity: vi.fn().mockResolvedValue({ externalAccountId: 'seat-a' }),
    };

    const ack = await executeGatewayAgentRun(
      request({
        agentType: 'codex',
        codexAccountRouting: {
          candidates: [{ externalAccountId: 'seat-b', name: 'b@example.com' }],
          mode: 'pinned',
        },
      }),
      deps,
    );

    expect(ack).toEqual({ reason: expect.stringContaining('b@example.com'), status: 'rejected' });
    expect(deps.heterogeneousAgentCtr.spawnLhHeteroExec).not.toHaveBeenCalled();
  });

  it('lets an installed Codex credential outrank the pool routing', async () => {
    const readCodexIdentity = vi.fn();
    const deps = {
      ...createDeps(),
      readCodexIdentity,
      resolveAgentCredential: vi
        .fn()
        .mockResolvedValue({ env: { CODEX_API_KEY: 'k' }, kind: 'spawn' }),
    };

    expect(
      await executeGatewayAgentRun(
        request({
          agentType: 'codex',
          codexAccountRouting: { candidates: [{ externalAccountId: 'seat-b' }], mode: 'pinned' },
        }),
        deps,
      ),
    ).toEqual({ status: 'accepted' });
    expect(readCodexIdentity).not.toHaveBeenCalled();
  });
});
