// @vitest-environment node
import { MarketAPIError } from '@lobehub/market-sdk';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type * as MarketServiceModule from '@/server/services/market';
import {
  SANDBOX_DRIVE_RETIRED,
  SandboxExecutionBlockedError,
} from '@/server/services/sandbox/errors';

import { marketRouter } from './market';

const mockPreprocessLhCommand = vi.hoisted(() => vi.fn());
const mockSandboxCallTool = vi.hoisted(() => vi.fn());
const mockSandboxExportAndUploadFile = vi.hoisted(() => vi.fn());
const mockCreateSandboxService = vi.hoisted(() =>
  vi.fn(function () {
    return {
      callTool: mockSandboxCallTool,
      exportAndUploadFile: mockSandboxExportAndUploadFile,
    };
  }),
);
// Records what each MarketService was built with, so a test can see whether
// the storage claim rode on the token a sandbox call is signed with.
const mockMarketServiceOptions = vi.hoisted(() => [] as unknown[]);
const mockResolveSandboxSessionConfig = vi.hoisted(() =>
  vi.fn(async () => ({ claim: null, mode: 'ephemeral' as const })),
);
const mockEnsureWorkspaceConnectScope = vi.hoisted(() => vi.fn(async () => false));
const mockGetConnectorToolPermission = vi.hoisted(() => vi.fn(async (): Promise<any> => null));
const mockAgentExistsById = vi.hoisted(() => vi.fn(async () => false));
const mockMarketSDK = vi.hoisted(() => ({
  connect: {
    authorize: vi.fn(),
    getStatus: vi.fn(),
    refresh: vi.fn(),
    request: vi.fn(),
    revoke: vi.fn(),
  },
  skills: {
    callTool: vi.fn(),
    listLiveTools: vi.fn(),
    listTools: vi.fn(),
  },
}));

vi.mock('@/business/server/workspaceConnectScope', () => ({
  ensureWorkspaceConnectScope: mockEnsureWorkspaceConnectScope,
}));

vi.mock('@/database/models/agent', () => ({
  AgentModel: vi.fn(function () {
    return { existsById: mockAgentExistsById };
  }),
}));

vi.mock('@/libs/mcp/connectorPermissionCheck', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getConnectorToolPermission: mockGetConnectorToolPermission,
}));

vi.mock('@/libs/trpc/lambda/middleware', () => ({
  marketUserInfo: vi.fn(function (opts: any) {
    return opts.next({ ctx: opts.ctx });
  }),
  serverDatabase: vi.fn(function (opts: any) {
    return opts.next({ ctx: opts.ctx });
  }),
  telemetry: vi.fn(function (opts: any) {
    return opts.next({ ctx: opts.ctx });
  }),
}));

vi.mock('@/libs/trpc/lambda/middleware/marketSDK', () => ({
  marketSDK: vi.fn(function (opts: any) {
    return opts.next({
      ctx: {
        ...opts.ctx,
        marketSDK: mockMarketSDK,
      },
    });
  }),
  requireMarketAuth: vi.fn(function (opts: any) {
    return opts.next({ ctx: opts.ctx });
  }),
}));

vi.mock('@/server/services/file', () => ({
  FileService: vi.fn(function () {
    return {};
  }),
}));

vi.mock('@/server/services/market', async (importOriginal) => {
  const actual = await importOriginal<typeof MarketServiceModule>();
  return {
    ...actual,
    MarketService: vi.fn(function (options: unknown) {
      mockMarketServiceOptions.push(options);
      return new actual.MarketService(options as never);
    }),
  };
});

vi.mock('@/server/services/sandbox', () => ({
  createSandboxService: mockCreateSandboxService,
  resolveSandboxSessionConfig: mockResolveSandboxSessionConfig,
}));

// The open-source role gate is a no-op; this stand-in refuses a caller marked
// as a viewer, so a test can see which procedures are behind the gate.
vi.mock('@/business/server/trpc-middlewares/workspaceAuth', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { TRPCError } = await import('@trpc/server');
  const { trpc } = await import('@/libs/trpc/lambda/init');
  return {
    ...actual,
    requireWorkspaceRoleWhenScoped: (minRole: string) =>
      trpc.middleware(async (opts) => {
        const rank = ['viewer', 'member', 'admin', 'owner'];
        const role = (opts.ctx as { testRole?: string }).testRole;
        if (role && rank.indexOf(role) < rank.indexOf(minRole)) {
          throw new TRPCError({ code: 'FORBIDDEN' });
        }
        return opts.next();
      }),
  };
});

const mockEphemeralActivity = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock('@/server/services/redis', () => ({
  redisService: { ephemeralSandbox: mockEphemeralActivity },
}));

vi.mock('@/server/services/toolExecution/preprocessLhCommand', () => ({
  preprocessLhCommand: mockPreprocessLhCommand,
}));

vi.mock('debug', () => ({
  default: vi.fn(function () {
    return vi.fn();
  }),
}));

describe('tools marketRouter', () => {
  beforeEach(() => {
    mockMarketSDK.connect.request.mockReset().mockResolvedValue({ connections: [] });
  });

  beforeEach(() => {
    vi.clearAllMocks();
    mockMarketServiceOptions.length = 0;
  });

  // A workspace connection lives on the workspace's Market organization, which
  // older workspaces may not have yet: when Market refuses, mirror and retry once.
  it('should mirror the workspace and retry once when Market refuses to authorize', async () => {
    mockEnsureWorkspaceConnectScope.mockResolvedValueOnce(true);
    mockMarketSDK.connect.authorize
      .mockRejectedValueOnce(
        new MarketAPIError(403, 'Forbidden', { error: { code: 'WORKSPACE_UNAVAILABLE' } }),
      )
      .mockResolvedValueOnce({
        authorize_url: 'https://market.example.com/start',
        code: 'code',
        expires_in: 300,
      });
    const caller = marketRouter.createCaller({
      serverDB: {},
      userId: 'user-1',
      workspaceId: 'workspace-1',
    } as any);

    const result = await caller.connectGetAuthorizeUrl({ provider: 'github' });

    expect(result.authorizeUrl).toBe('https://market.example.com/start');
    expect(mockEnsureWorkspaceConnectScope).toHaveBeenCalledWith({
      userId: 'user-1',
      workspaceId: 'workspace-1',
    });
    expect(mockMarketSDK.connect.authorize).toHaveBeenCalledTimes(2);
  });

  it('should authorize with one request when Market accepts, without mirroring', async () => {
    mockMarketSDK.connect.authorize.mockResolvedValue({
      authorize_url: 'https://market.example.com/start',
      code: 'code',
      expires_in: 300,
    });
    const caller = marketRouter.createCaller({
      serverDB: {},
      userId: 'user-1',
      workspaceId: 'workspace-1',
    } as any);

    await caller.connectGetAuthorizeUrl({ provider: 'github' });

    expect(mockEnsureWorkspaceConnectScope).not.toHaveBeenCalled();
    expect(mockMarketSDK.connect.authorize).toHaveBeenCalledTimes(1);
  });

  it('should not retry when nothing could be mirrored (a member, or the personal space)', async () => {
    mockEnsureWorkspaceConnectScope.mockResolvedValueOnce(false);
    mockMarketSDK.connect.authorize.mockRejectedValue(
      new MarketAPIError(403, 'Forbidden', { error: { code: 'WORKSPACE_ADMIN_REQUIRED' } }),
    );
    const caller = marketRouter.createCaller({
      serverDB: {},
      userId: 'user-1',
      workspaceId: 'workspace-1',
    } as any);

    await expect(caller.connectGetAuthorizeUrl({ provider: 'github' })).rejects.toThrow();
    expect(mockMarketSDK.connect.authorize).toHaveBeenCalledTimes(1);

    const personal = marketRouter.createCaller({ serverDB: {}, userId: 'user-1' } as any);
    await expect(personal.connectGetAuthorizeUrl({ provider: 'github' })).rejects.toThrow();
    expect(mockEnsureWorkspaceConnectScope).toHaveBeenCalledTimes(1);
  });

  it('should pass workspace scope when preprocessing sandbox lh commands', async () => {
    const caller = marketRouter.createCaller({
      serverDB: {},
      userId: 'user-1',
      workspaceId: 'workspace-1',
    } as any);
    mockPreprocessLhCommand.mockResolvedValue({
      command:
        'lh() { LOBEHUB_WORKSPACE_ID=\'workspace-1\' npx -y @lobehub/cli "$@"; }\nlh agent view agt_1',
      isLhCommand: true,
      skipSkillLookup: true,
    });
    mockSandboxCallTool.mockResolvedValue({ result: { ok: true }, success: true });

    await caller.execInSandbox({
      params: { command: 'lh agent view agt_1' },
      toolName: 'runCommand',
      topicId: 'topic-1',
    });

    expect(mockPreprocessLhCommand).toHaveBeenCalledWith('lh agent view agt_1', 'user-1', {
      workspaceId: 'workspace-1',
    });
    expect(mockSandboxCallTool).toHaveBeenCalledWith('runCommand', {
      command:
        'lh() { LOBEHUB_WORKSPACE_ID=\'workspace-1\' npx -y @lobehub/cli "$@"; }\nlh agent view agt_1',
    });
  });

  it('should skip lh credential preprocessing for passive view-intent preview commands', async () => {
    const caller = marketRouter.createCaller({
      serverDB: {},
      userId: 'user-1',
      workspaceId: 'workspace-1',
    } as any);
    mockSandboxCallTool.mockResolvedValue({ result: { stdout: 'aGk=' }, success: true });

    await caller.execInSandbox({
      intent: 'view',
      params: { command: 'base64 /workspace/lh/image.png' },
      toolName: 'runCommand',
      topicId: 'topic-1',
    });

    expect(mockPreprocessLhCommand).not.toHaveBeenCalled();
    expect(mockSandboxCallTool).toHaveBeenCalledWith('runCommand', {
      command: 'base64 /workspace/lh/image.png',
    });
  });

  // Regression: this route opened the sandbox session with no mode, no
  // directory and no claim, so a conversation whose topic had chosen a
  // persistent instance still ran in the disposable `/workspace` — the
  // composer said one thing and `pwd` another. The client-side executor
  // reaches the sandbox through here, so the feature was absent for every run
  // that is not dispatched server-side.
  it('opens the session with the persistence the topic resolved', async () => {
    const caller = marketRouter.createCaller({
      serverDB: {},
      userId: 'caller-user',
      workspaceId: 'ws-1',
    } as any);
    mockResolveSandboxSessionConfig.mockResolvedValueOnce({
      claim: { key: 'ws-org-ws-1', quotaBytes: 1024 },
      cwd: 'lobehub-dev',
      environment: 'env-1',
      mode: 'persistent',
    } as never);
    mockSandboxCallTool.mockResolvedValue({ result: { ok: true }, success: true });

    await caller.execInSandbox({
      params: { command: 'pwd' },
      toolName: 'runCommand',
      topicId: 'topic-1',
    });

    expect(mockResolveSandboxSessionConfig).toHaveBeenCalledWith(
      expect.objectContaining({ topicId: 'topic-1', userId: 'caller-user', workspaceId: 'ws-1' }),
    );
    expect(mockCreateSandboxService).toHaveBeenCalledWith(
      expect.objectContaining({
        sandboxCwd: 'lobehub-dev',
        sandboxInstanceId: 'env-1',
        sandboxMode: 'persistent',
      }),
    );
  });

  // Regression: the same route, and the same reason as above. The environment's
  // definition is what exports its variables, runs its maintenance command and
  // cuts its network — all of it inert for a conversation that reaches the
  // sandbox through here, which is every run not dispatched server-side.
  it('opens the session with the definition the instance was built from', async () => {
    const caller = marketRouter.createCaller({
      serverDB: {},
      userId: 'caller-user',
      workspaceId: 'ws-1',
    } as any);
    const specification = {
      env: { NODE_ENV: 'production' },
      internetAccess: false,
      maintenanceCommand: 'git pull --ff-only',
    };
    mockResolveSandboxSessionConfig.mockResolvedValueOnce({
      claim: { key: 'ws-org-ws-1', quotaBytes: 1024 },
      cwd: 'lobehub-dev',
      environment: 'env-1',
      mode: 'persistent',
      specification,
    } as never);
    mockSandboxCallTool.mockResolvedValue({ result: { ok: true }, success: true });

    await caller.execInSandbox({
      params: { command: 'env' },
      toolName: 'runCommand',
      topicId: 'topic-1',
    });

    expect(mockCreateSandboxService).toHaveBeenCalledWith(
      expect.objectContaining({ sandboxSpecification: specification }),
    );
  });

  // Regression (T-14039): the export route opened its session with only
  // `topicId` and `userId` — no mode, no directory, no claim — while
  // `execInSandbox` opened the topic's persistent one. The execution plane
  // routed the export to the ephemeral runtime, so a file a command wrote under
  // `/mnt/workspace/ws-user_*` was "not found" in `/workspace`, `/root` and
  // `/tmp`, whatever path the model passed, and copies made there did not help.
  it('exports from the session the conversation commands run in', async () => {
    const caller = marketRouter.createCaller({
      serverDB: {},
      userId: 'caller-user',
      workspaceId: 'ws-1',
    } as any);
    const claim = { drive: 'personal', key: 'ws-user_caller-user', quotaBytes: 1024 };
    const specification = { env: { NODE_ENV: 'production' } };
    mockResolveSandboxSessionConfig.mockResolvedValueOnce({
      claim,
      cwd: 'reports',
      environment: 'env-1',
      mode: 'drive',
      specification,
      workingDir: '/home/user/reports',
    } as never);
    mockSandboxExportAndUploadFile.mockResolvedValue({
      fileId: 'file-1',
      filename: 'report.pdf',
      success: true,
      url: '/f/file-1',
    });

    const result = await caller.exportAndUploadFile({
      filename: 'report.pdf',
      path: '/mnt/workspace/ws-user_caller-user/reports/report.pdf',
      topicId: 'topic-1',
    });

    expect(result).toMatchObject({ fileId: 'file-1', success: true });
    expect(mockResolveSandboxSessionConfig).toHaveBeenCalledWith(
      expect.objectContaining({
        isShareVisitorRun: false,
        topicId: 'topic-1',
        userId: 'caller-user',
        workspaceId: 'ws-1',
      }),
    );
    expect(mockCreateSandboxService).toHaveBeenCalledWith(
      expect.objectContaining({
        sandboxCwd: 'reports',
        sandboxInstanceId: 'env-1',
        sandboxMode: 'drive',
        sandboxSpecification: specification,
        sandboxWorkingDir: '/home/user/reports',
        topicId: 'topic-1',
        userId: 'caller-user',
      }),
    );
    // The entitlement is read off the token, so it has to be on the one the
    // export is signed with, not only on the request.
    expect(mockMarketServiceOptions).toContainEqual(
      expect.objectContaining({
        userInfo: expect.objectContaining({ sandboxStorage: claim, userId: 'caller-user' }),
      }),
    );
    expect(mockSandboxExportAndUploadFile).toHaveBeenCalledWith(
      '/mnt/workspace/ws-user_caller-user/reports/report.pdf',
      'report.pdf',
    );
  });

  // The two routes the client-side executor uses must agree on the session:
  // a call that names another placement for the same topic runs elsewhere, and
  // can tear down the live session on the way.
  it('opens the same session for an export as for a command', async () => {
    const caller = marketRouter.createCaller({
      serverDB: {},
      userId: 'caller-user',
      workspaceId: 'ws-1',
    } as any);
    const sessionConfig = {
      claim: { key: 'ws-org-ws-1', quotaBytes: 1024 },
      cwd: 'lobehub-dev',
      environment: 'env-1',
      mode: 'persistent',
      workingDir: '/home/user/lobehub-dev',
    };
    mockResolveSandboxSessionConfig
      .mockResolvedValueOnce(sessionConfig as never)
      .mockResolvedValueOnce(sessionConfig as never);
    mockSandboxCallTool.mockResolvedValue({ result: { ok: true }, success: true });
    mockSandboxExportAndUploadFile.mockResolvedValue({ filename: 'out.csv', success: true });

    await caller.execInSandbox({
      params: { command: 'python make_csv.py' },
      toolName: 'runCommand',
      topicId: 'topic-1',
    });
    await caller.exportAndUploadFile({ filename: 'out.csv', path: 'out.csv', topicId: 'topic-1' });

    const [commandSession, exportSession] = mockCreateSandboxService.mock.calls.map(
      ([options]: any[]) => {
        const { marketService: _marketService, ...rest } = options;
        return rest;
      },
    );
    expect(exportSession).toEqual(commandSession);
  });

  it('keeps an ephemeral topic on the caller market service when no claim resolves', async () => {
    const caller = marketRouter.createCaller({
      serverDB: {},
      userId: 'caller-user',
      workspaceId: null,
    } as any);
    mockSandboxExportAndUploadFile.mockResolvedValue({ filename: 'a.txt', success: true });

    await caller.exportAndUploadFile({ filename: 'a.txt', path: 'a.txt', topicId: 'topic-1' });

    expect(mockCreateSandboxService).toHaveBeenCalledWith(
      expect.objectContaining({ sandboxMode: 'ephemeral', topicId: 'topic-1' }),
    );
    expect(mockMarketServiceOptions).not.toContainEqual(
      expect.objectContaining({
        userInfo: expect.objectContaining({ sandboxStorage: expect.anything() }),
      }),
    );
  });

  // Regression: `input.userId` used to override `ctx.userId`, so any
  // authenticated caller could make the server mint another user's JWT into a
  // sandbox command they control (and read their skills/files).
  it('should ignore a client-supplied userId and always use the authenticated ctx.userId', async () => {
    const caller = marketRouter.createCaller({
      serverDB: {},
      userId: 'caller-user',
      workspaceId: null,
    } as any);
    mockPreprocessLhCommand.mockResolvedValue({
      command: 'lh agent view agt_1',
      isLhCommand: true,
      skipSkillLookup: true,
    });
    mockSandboxCallTool.mockResolvedValue({ result: { ok: true }, success: true });

    await caller.execInSandbox({
      params: { command: 'lh agent view agt_1' },
      toolName: 'runCommand',
      topicId: 'topic-1',
      userId: 'someone-else',
    });

    expect(mockPreprocessLhCommand).toHaveBeenCalledWith('lh agent view agt_1', 'caller-user', {
      workspaceId: undefined,
    });
    expect(mockCreateSandboxService).toHaveBeenCalledWith(
      expect.objectContaining({ topicId: 'topic-1', userId: 'caller-user' }),
    );
  });

  it('should fall back to static tools when live discovery fails', async () => {
    const caller = marketRouter.createCaller({ userId: 'user-1' } as any);
    mockMarketSDK.skills.listLiveTools.mockRejectedValue(new Error('Live discovery failed'));
    mockMarketSDK.skills.listTools.mockResolvedValue({
      tools: [
        {
          description: 'Run a PostHog query',
          inputSchema: { properties: { query: { type: 'string' } }, type: 'object' },
          name: 'query',
        },
      ],
    });

    await expect(caller.connectListTools({ provider: 'posthog' })).resolves.toEqual({
      provider: 'posthog',
      tools: [
        {
          description: 'Run a PostHog query',
          inputSchema: { properties: { query: { type: 'string' } }, type: 'object' },
          name: 'query',
        },
      ],
    });

    expect(mockMarketSDK.skills.listLiveTools).toHaveBeenCalledWith('posthog');
    expect(mockMarketSDK.skills.listTools).toHaveBeenCalledWith('posthog');
  });

  it('should preserve failed tool call error payloads', async () => {
    const caller = marketRouter.createCaller({ userId: 'user-1' } as any);
    mockMarketSDK.skills.callTool.mockResolvedValue({
      data: null,
      error: { code: 'POSTHOG_QUERY_FAILED', message: 'Query failed' },
      success: false,
    });

    await expect(
      caller.connectCallTool({
        args: { query: 'select * from events' },
        provider: 'posthog',
        toolName: 'query',
      }),
    ).resolves.toEqual({
      data: null,
      error: { code: 'POSTHOG_QUERY_FAILED', message: 'Query failed' },
      success: false,
    });

    expect(mockMarketSDK.skills.callTool).toHaveBeenCalledWith('posthog', {
      args: { query: 'select * from events' },
      tool: 'query',
      topicId: undefined,
    });
  });

  // Regression: the SDK carries the machine code in `error.code` and the message is human
  // text, so matching the message always fell through to INTERNAL_SERVER_ERROR.
  it.each(['NOT_CONNECTED', 'TOKEN_EXPIRED'])(
    'should map a Market %s error to PRECONDITION_FAILED instead of UNAUTHORIZED',
    async (code) => {
      const caller = marketRouter.createCaller({ userId: 'user-1' } as any);
      mockMarketSDK.skills.callTool.mockRejectedValue(
        new MarketAPIError(401, 'Unauthorized', { error: { code, message: 'No connection' } }),
      );

      await expect(
        caller.connectCallTool({ provider: 'linear', toolName: 'createIssue' }),
      ).rejects.toMatchObject({
        cause: { data: { code } },
        code: 'PRECONDITION_FAILED',
      });
    },
  );

  it('should keep other connectCallTool failures as INTERNAL_SERVER_ERROR', async () => {
    const caller = marketRouter.createCaller({ userId: 'user-1' } as any);
    mockMarketSDK.skills.callTool.mockRejectedValueOnce(
      new MarketAPIError(500, 'Server Error', { error: { code: 'UPSTREAM_FAILED', message: 'x' } }),
    );
    await expect(
      caller.connectCallTool({ provider: 'linear', toolName: 'createIssue' }),
    ).rejects.toMatchObject({ code: 'INTERNAL_SERVER_ERROR' });

    // A message that merely mentions the code is not a connection error.
    mockMarketSDK.skills.callTool.mockRejectedValueOnce(new Error('NOT_CONNECTED'));
    await expect(
      caller.connectCallTool({ provider: 'linear', toolName: 'createIssue' }),
    ).rejects.toMatchObject({ code: 'INTERNAL_SERVER_ERROR' });
  });

  describe('LobeHub Skill connections', () => {
    const viewer = () =>
      marketRouter.createCaller({
        serverDB: {},
        testRole: 'viewer',
        userId: 'user-1',
        workspaceId: 'workspace-1',
      } as any);

    it('does not run a tool the user turned off in the connector settings', async () => {
      mockGetConnectorToolPermission.mockResolvedValueOnce('disabled');
      const caller = marketRouter.createCaller({
        serverDB: {},
        userId: 'user-1',
        workspaceId: 'workspace-1',
      } as any);

      const result = await caller.connectCallTool({ provider: 'linear', toolName: 'deleteIssue' });

      expect(mockGetConnectorToolPermission).toHaveBeenCalledWith(
        {},
        'user-1',
        'linear',
        'deleteIssue',
        'workspace-1',
        { agentId: undefined, topicId: undefined },
      );
      expect(mockMarketSDK.skills.callTool).not.toHaveBeenCalled();
      expect(result.success).toBe(true);
      expect(result.data).toContain('"deleteIssue" has been disabled');
    });

    // A private or mounted agent can carry its own connector row for the
    // provider; the check reads that row, as tool discovery does.
    it("checks the calling agent's own connector settings in its topic", async () => {
      mockAgentExistsById.mockResolvedValueOnce(true);
      mockGetConnectorToolPermission.mockResolvedValueOnce('disabled');
      const caller = marketRouter.createCaller({
        serverDB: {},
        userId: 'user-1',
        workspaceId: 'workspace-1',
      } as any);

      const result = await caller.connectCallTool({
        agentId: 'agent-1',
        provider: 'linear',
        toolName: 'deleteIssue',
        topicId: 'topic-1',
      });

      expect(mockAgentExistsById).toHaveBeenCalledWith('agent-1');
      expect(mockGetConnectorToolPermission).toHaveBeenCalledWith(
        {},
        'user-1',
        'linear',
        'deleteIssue',
        'workspace-1',
        { agentId: 'agent-1', topicId: 'topic-1' },
      );
      expect(mockMarketSDK.skills.callTool).not.toHaveBeenCalled();
      expect(result.data).toContain('"deleteIssue" has been disabled');
    });

    it('ignores an agent the caller cannot see', async () => {
      mockAgentExistsById.mockResolvedValueOnce(false);
      mockMarketSDK.skills.callTool.mockResolvedValueOnce({ data: 'ok', success: true });
      const caller = marketRouter.createCaller({ serverDB: {}, userId: 'user-1' } as any);

      await caller.connectCallTool({
        agentId: 'agent-hidden',
        provider: 'linear',
        toolName: 'createIssue',
        topicId: 'topic-1',
      });

      expect(mockGetConnectorToolPermission).toHaveBeenCalledWith(
        {},
        'user-1',
        'linear',
        'createIssue',
        undefined,
        { agentId: undefined, topicId: undefined },
      );
    });

    it('runs a tool whose connector setting allows it', async () => {
      mockGetConnectorToolPermission.mockResolvedValueOnce('auto');
      mockMarketSDK.skills.callTool.mockResolvedValueOnce({ data: 'ok', success: true });
      const caller = marketRouter.createCaller({ serverDB: {}, userId: 'user-1' } as any);

      await expect(
        caller.connectCallTool({ provider: 'linear', toolName: 'createIssue' }),
      ).resolves.toMatchObject({ data: 'ok', success: true });
      expect(mockGetConnectorToolPermission).toHaveBeenCalledWith(
        {},
        'user-1',
        'linear',
        'createIssue',
        undefined,
        { agentId: undefined, topicId: undefined },
      );
    });

    it('refuses a read-only workspace viewer calling a tool or changing a connection', async () => {
      await expect(
        viewer().connectCallTool({ provider: 'linear', toolName: 'createIssue' }),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
      await expect(viewer().connectRevoke({ provider: 'linear' })).rejects.toMatchObject({
        code: 'FORBIDDEN',
      });
      await expect(viewer().connectRefresh({ provider: 'linear' })).rejects.toMatchObject({
        code: 'FORBIDDEN',
      });
      await expect(viewer().connectGetAuthorizeUrl({ provider: 'linear' })).rejects.toMatchObject({
        code: 'FORBIDDEN',
      });

      expect(mockMarketSDK.skills.callTool).not.toHaveBeenCalled();
      expect(mockMarketSDK.connect.revoke).not.toHaveBeenCalled();
      expect(mockMarketSDK.connect.refresh).not.toHaveBeenCalled();
      expect(mockMarketSDK.connect.authorize).not.toHaveBeenCalled();
    });

    // A workspace connection serves every member: only admins authorize or revoke it.
    it('keeps authorizing and revoking a workspace connection to admins', async () => {
      const as = (testRole: string) =>
        marketRouter.createCaller({
          serverDB: {},
          testRole,
          userId: 'user-1',
          workspaceId: 'workspace-1',
        } as any);

      await expect(as('member').connectRevoke({ provider: 'linear' })).rejects.toMatchObject({
        code: 'FORBIDDEN',
      });
      await expect(
        as('member').connectGetAuthorizeUrl({ provider: 'linear' }),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
      expect(mockMarketSDK.connect.revoke).not.toHaveBeenCalled();
      expect(mockMarketSDK.connect.authorize).not.toHaveBeenCalled();

      mockMarketSDK.connect.revoke.mockResolvedValueOnce(undefined);
      await expect(as('admin').connectRevoke({ provider: 'linear' })).resolves.toEqual({
        success: true,
      });

      // a member still runs the workspace's tools and renews its token
      mockMarketSDK.skills.callTool.mockResolvedValueOnce({ data: 'ok', success: true });
      await expect(
        as('member').connectCallTool({ provider: 'linear', toolName: 'createIssue' }),
      ).resolves.toMatchObject({ success: true });
      mockMarketSDK.connect.refresh.mockResolvedValueOnce({ connection: {}, refreshed: true });
      await expect(as('member').connectRefresh({ provider: 'linear' })).resolves.toMatchObject({
        refreshed: true,
      });
    });

    it('still lets a viewer read a connection status', async () => {
      mockMarketSDK.connect.getStatus.mockResolvedValueOnce({ connected: true, connection: {} });

      await expect(viewer().connectGetStatus({ provider: 'linear' })).resolves.toMatchObject({
        connected: true,
      });
    });
  });

  describe('several accounts of a provider', () => {
    const caller = (ctx: Record<string, unknown> = {}) =>
      marketRouter.createCaller({ userId: 'user_test', ...ctx } as never);
    const answer = (multipleConnections?: boolean) =>
      mockMarketSDK.connect.request.mockImplementation(async (url: string) =>
        url === '/connect/providers'
          ? { providers: [{ id: 'github', multipleConnections }] }
          : {
              connections: [
                { id: 7, isDefault: true, providerId: 'github', providerUsername: 'a' },
                { id: 12, isDefault: false, providerId: 'github', providerUsername: 'b' },
              ],
            },
      );

    beforeEach(() => {
      mockMarketSDK.connect.authorize.mockReset();
      answer(true);
    });

    it('lists one connection with every account', async () => {
      const { connections } = await caller().connectListConnections();
      expect(connections).toHaveLength(1);
      expect(connections[0]).toMatchObject({
        accounts: [
          { id: 'lnk_market_7', name: 'a' },
          { id: 'lnk_market_12', name: 'b' },
        ],
        id: 7,
      });
    });

    it('adds an account', async () => {
      mockMarketSDK.connect.authorize.mockResolvedValue({
        authorization_id: 'auth',
        authorize_url: 'https://market',
      });
      await expect(caller().connectAuthorizeAccount({ provider: 'github' })).resolves.toEqual({
        authorizationId: 'auth',
        authorizeUrl: 'https://market',
      });
    });

    it.each([undefined, false])(
      'never starts a sign-in on a Market that would replace the account (%s)',
      async (flag) => {
        answer(flag);
        for (const accountId of [undefined, 'lnk_market_7'])
          await expect(
            caller().connectAuthorizeAccount({ accountId, provider: 'github' }),
          ).rejects.toMatchObject({
            cause: { data: { code: 'MULTIPLE_CONNECTIONS_NOT_SUPPORTED' } },
            code: 'PRECONDITION_FAILED',
          });
        expect(mockMarketSDK.connect.authorize).not.toHaveBeenCalled();
      },
    );

    it('says why Market refused', async () => {
      mockMarketSDK.connect.authorize.mockRejectedValue(
        new MarketAPIError(409, 'Conflict', { error: { code: 'CONNECTION_BORROWED' } } as never),
      );
      await expect(caller().connectAuthorizeAccount({ provider: 'github' })).rejects.toMatchObject({
        cause: { data: { code: 'CONNECTION_BORROWED' } },
      });
    });

    it('removes one account, also when it is gone already', async () => {
      const remove = () =>
        caller().connectRevokeAccount({ accountId: 'lnk_market_12', provider: 'github' });
      await expect(remove()).resolves.toEqual({ success: true });
      expect(mockMarketSDK.connect.request).toHaveBeenCalledWith('/connect/github/connections/12', {
        method: 'DELETE',
      });
      mockMarketSDK.connect.request.mockRejectedValueOnce(
        new MarketAPIError(404, 'Not Found', { error: { code: 'CONNECTION_NOT_FOUND' } } as never),
      );
      await expect(remove()).resolves.toEqual({ success: true });
      mockMarketSDK.connect.request.mockRejectedValueOnce(new MarketAPIError(404, 'Not Found'));
      await expect(remove()).rejects.toMatchObject({ code: 'INTERNAL_SERVER_ERROR' });
      expect(mockMarketSDK.connect.revoke).not.toHaveBeenCalled();
    });

    it('leaves managing accounts to workspace admins', async () => {
      const member = caller({ testRole: 'member' });
      await expect(member.connectAuthorizeAccount({ provider: 'github' })).rejects.toMatchObject({
        code: 'FORBIDDEN',
      });
      await expect(
        member.connectRevokeAccount({ accountId: 'lnk_market_7', provider: 'github' }),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    });

    it('tells the model to select an account instead of running on one', async () => {
      mockMarketSDK.skills.callTool.mockClear();
      await expect(
        caller().connectCallTool({ provider: 'github', toolName: 'run' }),
      ).resolves.toMatchObject({
        error: { code: 'ACCOUNT_SELECTION_REQUIRED' },
        success: false,
      });
      expect(mockMarketSDK.skills.callTool).not.toHaveBeenCalled();
    });
  });

  describe('listEphemeralSandboxFiles', () => {
    const caller = () =>
      marketRouter.createCaller({ serverDB: {}, userId: 'user-1', workspaceId: null } as any);

    it("lists the topic's own session as a viewer", async () => {
      mockEphemeralActivity.read.mockResolvedValue({ activeAt: Date.now() });
      mockSandboxCallTool.mockResolvedValue({
        result: { stdout: '__LOBE_SANDBOX_ROOT__\t/workspace\nf\tnotes.md\n' },
        success: true,
      });

      await expect(caller().listEphemeralSandboxFiles({ topicId: 'topic-1' })).resolves.toEqual({
        entries: [{ isDirectory: false, name: 'notes.md', path: 'notes.md' }],
        root: '/workspace',
        status: 'ready',
        truncated: false,
      });
      expect(mockCreateSandboxService).toHaveBeenCalledWith(
        expect.objectContaining({ activity: 'viewer', topicId: 'topic-1', userId: 'user-1' }),
      );
    });

    it('asks for a Market sign-in when the listing hits an expired token', async () => {
      mockEphemeralActivity.read.mockResolvedValue({ activeAt: Date.now() });
      mockSandboxCallTool.mockResolvedValue({
        error: { message: 'token expired', name: 'token_expired' },
        result: null,
        success: false,
      });

      await expect(
        caller().listEphemeralSandboxFiles({ topicId: 'topic-1' }),
      ).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    });

    it('refuses a read-only workspace viewer, like the other sandbox calls', async () => {
      const viewer = marketRouter.createCaller({
        serverDB: {},
        testRole: 'viewer',
        userId: 'user-1',
        workspaceId: 'workspace-1',
      } as any);

      await expect(viewer.listEphemeralSandboxFiles({ topicId: 'topic-1' })).rejects.toMatchObject({
        code: 'FORBIDDEN',
      });
      expect(mockSandboxCallTool).not.toHaveBeenCalled();
    });

    it('refuses a conversation that keeps its files on the drive', async () => {
      mockResolveSandboxSessionConfig.mockResolvedValueOnce({
        claim: null,
        cwd: 'reports',
        mode: 'drive',
      } as never);

      await expect(
        caller().listEphemeralSandboxFiles({ topicId: 'topic-1' }),
      ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
      expect(mockSandboxCallTool).not.toHaveBeenCalled();
    });

    it('answers a topic on a retired drive with a 4xx, not a 500', async () => {
      const blocked = new SandboxExecutionBlockedError('This sandbox drive is no longer writable.');
      mockResolveSandboxSessionConfig.mockRejectedValueOnce(blocked);

      await expect(
        caller().listEphemeralSandboxFiles({ topicId: 'topic-1' }),
      ).rejects.toMatchObject({
        cause: blocked,
        code: 'PRECONDITION_FAILED',
        message: 'This sandbox drive is no longer writable.',
      });
      expect(blocked.data).toEqual({ code: SANDBOX_DRIVE_RETIRED });
      expect(mockCreateSandboxService).not.toHaveBeenCalled();
      expect(mockSandboxCallTool).not.toHaveBeenCalled();
    });

    it('keeps an unexpected placement failure a 500', async () => {
      mockResolveSandboxSessionConfig.mockRejectedValueOnce(new Error('database unavailable'));

      await expect(
        caller().listEphemeralSandboxFiles({ topicId: 'topic-1' }),
      ).rejects.toMatchObject({ code: 'INTERNAL_SERVER_ERROR' });
    });
  });
});
