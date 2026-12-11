import { beforeEach, describe, expect, it, vi } from 'vitest';

import { MarketService } from '@/server/services/market';

import { type ToolExecutionContext } from '../../types';
import { credsRuntime, ServerCredsService } from '../creds';

const { getMember, issueInputRequest, resolveSandboxSessionConfig } = vi.hoisted(() => ({
  getMember: vi.fn(),
  issueInputRequest: vi.fn(),
  resolveSandboxSessionConfig: vi.fn(),
}));

vi.mock('@/server/services/credsInputRequest', () => ({
  CredsInputRequestService: { issue: issueInputRequest },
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

  describe('requestCredsInputLink', () => {
    const linkArgs = {
      fieldNames: ['FEISHU_APP_SECRET'],
      key: 'feishu-app',
      name: 'Feishu App Secret',
      type: 'kv-env' as const,
    };

    beforeEach(() => {
      vi.mocked(MarketService).mockImplementation(function () {
        return { market: { creds: {} } } as any;
      });
      issueInputRequest.mockResolvedValue({ expiresAt: Date.now() + 3_600_000, token: 'tok' });
    });

    it('files the request under the run user, agent and workspace scope', async () => {
      const runtime = await credsRuntime.factory({
        agentId: 'agent-1',
        serverDB,
        toolManifestMap: {},
        topicId: 'topic-1',
        userId: 'user-1',
        workspaceId: 'workspace-1',
      });

      const result = await (runtime as any).requestCredsInputLink(linkArgs);

      expect(issueInputRequest).toHaveBeenCalledWith(linkArgs, {
        agentId: 'agent-1',
        userId: 'user-1',
        workspaceId: 'workspace-1',
      });
      expect(result.success).toBe(true);
      expect(result.content).toContain('/creds-request?token=tok');
    });

    it('files a personal request outside a workspace', async () => {
      const runtime = await credsRuntime.factory({
        toolManifestMap: {},
        topicId: 'topic-1',
        userId: 'user-1',
      });

      await (runtime as any).requestCredsInputLink(linkArgs);

      expect(issueInputRequest).toHaveBeenCalledWith(linkArgs, {
        agentId: undefined,
        userId: 'user-1',
        workspaceId: null,
      });
    });

    it('refuses a share visitor, whose link would write into the creator credentials', async () => {
      const runtime = await credsRuntime.factory({
        agentShareVisitor: { agentId: 'agent-1' } as any,
        serverDB,
        toolManifestMap: {},
        topicId: 'topic-1',
        userId: 'user-1',
      });

      const result = await (runtime as any).requestCredsInputLink(linkArgs);

      expect(result.success).toBe(false);
      expect(issueInputRequest).not.toHaveBeenCalled();
    });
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
