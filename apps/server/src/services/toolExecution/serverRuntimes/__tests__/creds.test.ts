import { beforeEach, describe, expect, it, vi } from 'vitest';

import { MarketService } from '@/server/services/market';

import { type ToolExecutionContext } from '../../types';
import { credsRuntime, ServerCredsService } from '../creds';

const { findOperation, getMember, resolveSandboxSessionConfig, resolveVault } = vi.hoisted(() => ({
  findOperation: vi.fn(),
  getMember: vi.fn(),
  resolveSandboxSessionConfig: vi.fn(),
  resolveVault: vi.fn(),
}));

vi.mock('@/business/server/credentialVault', () => ({ resolveCredentialVault: resolveVault }));

vi.mock('@/database/models/agentOperation', () => ({
  AgentOperationModel: vi.fn().mockImplementation(function () {
    return { findOwnOperationById: findOperation };
  }),
}));

vi.mock('@/server/services/sandbox', () => ({
  getSandboxProviderKind: () => 'market',
  MarketSandboxProvider: vi.fn(function (this: any) {
    this.callTool = vi.fn(async () => ({ result: {}, success: true }));
  }),
  resolveSandboxSessionConfig,
}));

vi.mock('@/database/models/workspaceMember', () => ({
  WorkspaceMemberModel: vi.fn().mockImplementation(function () {
    return { getMember };
  }),
}));

vi.mock('@/server/services/market', () => ({
  MarketService: vi.fn(),
}));

describe('credsRuntime', () => {
  const serverDB = {} as NonNullable<ToolExecutionContext['serverDB']>;

  beforeEach(() => {
    vi.clearAllMocks();
    getMember.mockResolvedValue({ role: 'member' });
    resolveSandboxSessionConfig.mockResolvedValue({
      claim: null,
      drive: 'personal',
      mode: 'ephemeral',
    });
  });

  it('signs verified workspace context into the Market trusted-client identity', async () => {
    await credsRuntime.factory({
      serverDB,
      toolManifestMap: {},
      topicId: 'topic-1',
      userId: 'user-1',
      workspaceId: 'workspace-1',
    });

    expect(getMember).toHaveBeenCalledWith('workspace-1', 'user-1');
    expect(MarketService).toHaveBeenCalledWith({
      userInfo: expect.objectContaining({ userId: 'user-1', workspaceId: 'workspace-1' }),
    });
  });

  it('rejects workspace context without an active membership', async () => {
    getMember.mockResolvedValue(undefined);

    await expect(
      credsRuntime.factory({
        serverDB,
        toolManifestMap: {},
        userId: 'user-1',
        workspaceId: 'workspace-1',
      }),
    ).rejects.toThrow('Workspace membership is required for workspace Creds execution');
    expect(MarketService).not.toHaveBeenCalled();
  });

  it('fails closed when workspace membership cannot be queried', async () => {
    await expect(
      credsRuntime.factory({
        toolManifestMap: {},
        userId: 'user-1',
        workspaceId: 'workspace-1',
      }),
    ).rejects.toThrow('serverDB is required for workspace Creds execution');
    expect(getMember).not.toHaveBeenCalled();
    expect(MarketService).not.toHaveBeenCalled();
  });

  it('keeps personal runtime identity outside a workspace', async () => {
    await credsRuntime.factory({
      toolManifestMap: {},
      topicId: 'topic-1',
      userId: 'user-1',
    });

    expect(getMember).not.toHaveBeenCalled();
    expect(MarketService).toHaveBeenCalledWith({
      userInfo: expect.objectContaining({ userId: 'user-1', workspaceId: undefined }),
    });
  });

  it('rejects runtime creation without a user identity', async () => {
    await expect(credsRuntime.factory({ toolManifestMap: {} })).rejects.toThrow(
      'userId is required for Creds execution',
    );
  });

  // `lobe-creds` is already absent from `AGENT_SHARE_ALLOWED_BUILTIN_IDENTIFIERS`,
  // so this runtime should never even be constructed for a share visitor —
  // this is the belt-and-braces backstop in case that allowlist gate is ever
  // bypassed: the sandbox write path must refuse on its own too, since
  // `~/.creds/env` must never receive the creator's decrypted credentials
  // inside a sandbox a visitor's model can run arbitrary shell commands in.
  it('refuses to write credentials into the sandbox for a share-visitor run', async () => {
    vi.mocked(MarketService).mockImplementation(function () {
      return {
        market: {
          creds: {
            inject: vi.fn().mockResolvedValue({
              credentials: { env: { FOO: 'bar' } },
            }),
          },
        },
      } as any;
    });

    const runtime = await credsRuntime.factory({
      agentShareVisitor: { agentId: 'agent-1' } as any,
      serverDB,
      toolManifestMap: {},
      topicId: 'topic-1',
      userId: 'user-1',
    });

    const result = await (runtime as any).injectCredsToSandbox({ keys: ['FOO'] });

    expect(result.success).toBe(false);
    expect(result.error?.message).toContain('unavailable in shared conversations');
  });

  describe('injectCredsToSandbox', () => {
    const mockInject = () => {
      const inject = vi.fn().mockResolvedValue({ credentials: { env: {} }, success: true });
      vi.mocked(MarketService).mockImplementation(function () {
        return { market: { creds: { inject } } } as any;
      });
      return inject;
    };

    // Regression: inject only sent keys/sandbox/topicId/userId, so a topic on a
    // persistent environment or a drive had its credentials written into a
    // throwaway sandbox, which the next persistent tool call then replaced.
    it.each([
      ['persistent', 'inst-1'],
      ['drive', undefined],
    ] as const)('routes injection to the topic %s sandbox', async (mode, environment) => {
      resolveSandboxSessionConfig.mockResolvedValue({
        claim: { key: 'u-user-1' },
        drive: 'personal',
        environment,
        mode,
      });
      const inject = mockInject();

      const runtime = await credsRuntime.factory({
        serverDB,
        toolManifestMap: {},
        topicId: 'topic-1',
        userId: 'user-1',
      });
      const result = await (runtime as any).injectCredsToSandbox({ keys: ['FOO'] });

      expect(result.success).toBe(true);
      expect(inject).toHaveBeenCalledWith(
        expect.objectContaining({
          keys: ['FOO'],
          sandboxInstanceId: environment,
          sandboxMode: mode,
          topicId: 'topic-1',
        }),
      );
    });

    // A device-routed run executes commands on the device, so an injection
    // would report success while no command could ever read the values.
    it('refuses when the run is routed to a device', async () => {
      const inject = mockInject();

      const runtime = await credsRuntime.factory({
        activeDeviceId: 'device-1',
        executionPlan: { deviceId: 'device-1', kind: 'device', target: 'device' },
        serverDB,
        toolManifestMap: {},
        topicId: 'topic-1',
        userId: 'user-1',
      });
      const result = await (runtime as any).injectCredsToSandbox({ keys: ['FOO'] });

      expect(result.success).toBe(false);
      expect(result.error?.type).toBe('SandboxUnreachable');
      expect(inject).not.toHaveBeenCalled();
    });

    // In auto mode the Cloud Sandbox tool still reaches the sandbox even with a
    // device routed, so refusing on "target is not sandbox" would block it.
    it('allows injection in auto mode with a device routed', async () => {
      const inject = mockInject();

      const runtime = await credsRuntime.factory({
        activeDeviceId: 'device-1',
        executionPlan: { deviceId: 'device-1', kind: 'device', target: 'auto' },
        serverDB,
        toolManifestMap: {},
        topicId: 'topic-1',
        userId: 'user-1',
      });
      const result = await (runtime as any).injectCredsToSandbox({ keys: ['FOO'] });

      expect(result.success).toBe(true);
      expect(inject).toHaveBeenCalledTimes(1);
    });

    // A member asked, another member allowed their own key on the card, and the
    // sandbox answered "Not found. Please configure them": the agent asked for
    // the same key again, and each new approval changed nothing.
    describe('a key that was not found', () => {
      const injectMissingKey = async () => {
        const inject = mockInject();
        inject.mockResolvedValue({ notFound: ['DC_CLI_TOKEN'], success: true });
        const runtime = await credsRuntime.factory({
          operationId: 'op-1',
          serverDB,
          toolManifestMap: {},
          topicId: 'topic-1',
          userId: 'requester',
          workspaceId: 'workspace-1',
        });
        return (runtime as any).injectCredsToSandbox({ keys: ['DC_CLI_TOKEN'] });
      };

      beforeEach(() => {
        findOperation.mockResolvedValue({ metadata: { attachedCredentials: ['DC_CLI_TOKEN'] } });
        resolveVault.mockResolvedValue(undefined);
      });

      it('is explained when another member allowed it for the run', async () => {
        resolveVault.mockResolvedValue({
          credentialId: 7,
          includePrivate: true,
          userId: 'grantor',
        });

        const { content, state } = await injectMissingKey();

        expect(content).toContain('Allowed by another person, but not usable here: DC_CLI_TOKEN.');
        expect(content).not.toContain('Please configure them');
        expect(state).toMatchObject({ injected: [], notFound: ['DC_CLI_TOKEN'], success: false });
        // Explaining is not using: the grantor's list must not count it.
        expect(resolveVault).toHaveBeenCalledWith(expect.objectContaining({ record: false }));
      });

      it('stays a missing key when nobody else allowed it', async () => {
        expect((await injectMissingKey()).content).toContain('Not found: DC_CLI_TOKEN.');
      });

      it('stays a missing key when the permission cannot be checked', async () => {
        findOperation.mockRejectedValue(new Error('database unavailable'));
        expect((await injectMissingKey()).content).toContain('Not found: DC_CLI_TOKEN.');
      });
    });
  });
});

describe('ServerCredsService keeps Mac unlock passwords from agents', () => {
  const unlockKey = 'lobehub-device-unlock-mac-1';
  const buildMarketService = () => {
    const creds = {
      get: vi.fn(async () => ({ values: { MAC_LOGIN_PASSWORD: 'secret' } })),
      inject: vi.fn(),
      list: vi.fn(async () => ({
        data: [
          { id: 1, key: 'github-token-x7k2m9' },
          { id: 2, key: unlockKey },
        ],
      })),
    };
    return { creds, service: new ServerCredsService({ market: { creds } } as any) };
  };

  it('leaves them out of the list an agent reads', async () => {
    const { service } = buildMarketService();
    expect((await service.listCreds()).data?.map((cred) => cred.key)).toEqual([
      'github-token-x7k2m9',
    ]);
  });

  it('refuses to read or inject one', async () => {
    const { creds, service } = buildMarketService();
    await expect(service.getByKey(unlockKey, { decrypt: true })).rejects.toThrow();
    await expect(
      service.injectCreds({ keys: [unlockKey], topicId: 'topic-1', userId: 'user-1' }),
    ).rejects.toThrow();
    expect(creds.get).not.toHaveBeenCalled();
    expect(creds.inject).not.toHaveBeenCalled();
  });
});

describe('ServerCredsService.injectCreds', () => {
  const buildMarketService = (inject = vi.fn()) =>
    ({ market: { creds: { inject } } }) as unknown as MarketService;

  // Regression test: an earlier version of this method took the
  // `credentials.env` map back from market's `/inject-creds` response and
  // wrote it into the sandbox a second time. But that response is already
  // masked for safe display (market itself writes the *real* values into
  // ~/.creds/env server-side when `sandbox` is true) — so the second write
  // appended a masked `export` line after market's real one, and since
  // re-sourcing the file applies `export`s in file order, the masked line
  // silently shadowed the real credential for every later command. The fix
  // is to only forward market's response, never re-write it — this test
  // locks that in by asserting `market.creds.inject` is the only call made
  // and its result is returned untouched.
  it("forwards market.creds.inject's result without writing it into the sandbox again", async () => {
    const injectResult = {
      credentials: { env: { DC_CLI_TOKEN: '8f******vZ' } },
      notFound: [],
      success: true,
    };
    const inject = vi.fn().mockResolvedValue(injectResult);
    const service = new ServerCredsService(buildMarketService(inject), {
      workspaceId: 'workspace-1',
    });

    const result = await service.injectCreds({
      keys: ['dc-cli-token'],
      sandbox: true,
      topicId: 'topic-1',
      userId: 'user-1',
    });

    expect(inject).toHaveBeenCalledTimes(1);
    expect(inject).toHaveBeenCalledWith({
      keys: ['dc-cli-token'],
      sandbox: true,
      topicId: 'topic-1',
      userId: 'user-1',
    });
    expect(result).toEqual({
      ...injectResult,
      envVarsByKey: { 'dc-cli-token': ['DC_CLI_TOKEN'] },
    });
  });

  it('maps each key to its own variables and merges ~/.creds/env after injecting', async () => {
    const inject = vi.fn().mockImplementation(async ({ keys }: { keys: string[] }) => {
      const byKey: Record<string, Record<string, string>> = {
        'deepseek': { DEEPSEEK_API_KEY: 'sk******ab' },
        'lobehub-database': {
          CLOUD_DATABASE_URL: 'po******db',
          LOBEHUB_DATABASE_URL: 'po******db',
          MARKET_DATABASE_URL: 'po******db',
        },
      };
      return {
        credentials: { env: Object.assign({}, ...keys.map((key) => byKey[key])) },
        notFound: [],
        success: true,
      };
    });
    const callTool = vi.fn().mockResolvedValue({ result: {}, success: true });
    const service = new ServerCredsService(buildMarketService(inject), {
      sandboxProvider: { callTool },
    });

    const result = await service.injectCreds({
      keys: ['lobehub-database', 'deepseek'],
      sandbox: true,
      topicId: 'topic-1',
      userId: 'user-1',
    });

    expect(result.envVarsByKey).toEqual({
      'deepseek': ['DEEPSEEK_API_KEY'],
      'lobehub-database': ['CLOUD_DATABASE_URL', 'LOBEHUB_DATABASE_URL', 'MARKET_DATABASE_URL'],
    });
    // Only the first call writes into the sandbox; the per-key lookups don't.
    expect(inject.mock.calls.map(([req]) => [req.keys, req.sandbox])).toEqual([
      [['lobehub-database', 'deepseek'], true],
      [['lobehub-database'], false],
      [['deepseek'], false],
    ]);
    expect(callTool).toHaveBeenCalledTimes(1);
    expect(callTool).toHaveBeenCalledWith('runCommand', {
      command: expect.stringContaining('~/.creds/.env.ledger'),
    });
    for (const value of ['sk******ab', 'po******db']) {
      expect(JSON.stringify(callTool.mock.calls)).not.toContain(value);
    }
  });

  it('still returns the injection when merging ~/.creds/env fails', async () => {
    const inject = vi.fn().mockResolvedValue({
      credentials: { env: { DEEPSEEK_API_KEY: 'sk******ab' } },
      notFound: [],
      success: true,
    });
    const callTool = vi.fn().mockRejectedValue(new Error('sandbox down'));
    const service = new ServerCredsService(buildMarketService(inject), {
      sandboxProvider: { callTool },
    });

    const result = await service.injectCreds({
      keys: ['deepseek'],
      sandbox: true,
      topicId: 'topic-1',
      userId: 'user-1',
    });

    expect(result.success).toBe(true);
    expect(result.envVarsByKey).toEqual({ deepseek: ['DEEPSEEK_API_KEY'] });
  });
});
