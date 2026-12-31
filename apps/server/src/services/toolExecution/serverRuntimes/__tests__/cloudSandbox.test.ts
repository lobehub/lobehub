import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  // A class instance, like the real `createSandboxService` returns — a spread
  // wrapper would silently drop these prototype methods.
  class FakeSandboxService {
    callTool = vi.fn();
    exportAndUploadFile = vi.fn();
  }

  return {
    createSandboxService: vi.fn(),
    resolveSandboxSessionConfig: vi.fn(),
    FakeSandboxService,
    MarketService: vi.fn(function () {
      return {};
    }),
    preprocessLhCommand: vi.fn(),
    sandboxService: new FakeSandboxService(),
  };
});

vi.mock('@/server/services/file', () => ({
  FileService: vi.fn(function () {
    return {};
  }),
}));

vi.mock('@/server/services/market', () => ({
  MarketService: mocks.MarketService,
}));

vi.mock('@/server/services/sandbox', () => ({
  createSandboxService: mocks.createSandboxService,
  resolveSandboxSessionConfig: mocks.resolveSandboxSessionConfig,
}));

vi.mock('@/server/services/toolExecution/preprocessLhCommand', () => ({
  // Mirrors the real split: the shim predicate matches any mention, the refusal
  // predicate only an `lh` in command position.
  isDirectLhInvocation: (command: string) => command.startsWith('lh'),
  isLhCommand: (command: string) => /\blh\b/.test(command),
  preprocessLhCommand: mocks.preprocessLhCommand,
  SHARE_VISITOR_LH_BLOCKED_MESSAGE: 'The LobeHub CLI is unavailable in shared conversations.',
}));

const buildContext = (overrides: Record<string, unknown> = {}) =>
  ({
    serverDB: {} as never,
    toolManifestMap: {},
    topicId: 'topic-1',
    userId: 'user-1',
    ...overrides,
  }) as never;

describe('cloudSandboxRuntime', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.createSandboxService.mockReturnValue(mocks.sandboxService);
    mocks.resolveSandboxSessionConfig.mockResolvedValue({ claim: null, mode: 'ephemeral' });
    mocks.sandboxService.callTool.mockResolvedValue({
      result: { exitCode: 0, output: 'ok', stdout: 'ok', success: true },
      success: true,
    });
    mocks.preprocessLhCommand.mockImplementation(async (command: string) => ({
      command,
      isLhCommand: false,
      skipSkillLookup: false,
    }));
  });

  // The cloud-sandbox tool exposes its own `runCommand` alongside the skills
  // tool's, and nothing in either manifest tells the model they resolve `lh`
  // differently — so an `lh` command landing here used to hit a sandbox with no
  // CLI, no credentials and no workspace scope.
  it('preprocesses lh commands with the run workspace scope', async () => {
    mocks.preprocessLhCommand.mockResolvedValueOnce({
      command:
        'lh() { LOBEHUB_WORKSPACE_ID=\'ws-42\' npx -y @lobehub/cli "$@"; }\nlh agent edit agt_1 -t x',
      isLhCommand: true,
      skipSkillLookup: true,
    });

    const { cloudSandboxRuntime } = await import('../cloudSandbox');
    const runtime = await cloudSandboxRuntime.factory(
      // The run's own ids travel too, so `lh agent run` and `lh task comment`
      // can attribute actions to the executing agent and topic.
      buildContext({ agentId: 'agt-1', operationId: 'op-x', workspaceId: 'ws-42' }),
    );

    await runtime.runCommand({ command: 'lh agent edit agt_1 -t x', description: 'edit self' });

    expect(mocks.preprocessLhCommand).toHaveBeenCalledWith('lh agent edit agt_1 -t x', 'user-1', {
      agentId: 'agt-1',
      operationId: 'op-x',
      channelPost: true,
      shareVisitorBlocked: false,
      topicId: 'topic-1',
      workspaceId: 'ws-42',
    });
    expect(mocks.sandboxService.callTool).toHaveBeenCalledWith(
      'runCommand',
      expect.objectContaining({
        command:
          'lh() { LOBEHUB_WORKSPACE_ID=\'ws-42\' npx -y @lobehub/cli "$@"; }\nlh agent edit agt_1 -t x',
      }),
    );
  });

  // `injectCredsToSandbox` (the `creds` runtime) threads `workspaceId` into its
  // MarketService, which routes workspace requests to an `org-<id>` sandbox
  // session on the market backend. If this runtime's MarketService omits
  // `workspaceId`, its shell calls resolve to the personal session instead —
  // a different sandbox than the one credentials were just injected into.
  it('scopes its MarketService to the request workspace', async () => {
    const { cloudSandboxRuntime } = await import('../cloudSandbox');
    await cloudSandboxRuntime.factory(buildContext({ workspaceId: 'ws-42' }));

    expect(mocks.MarketService).toHaveBeenCalledWith(
      expect.objectContaining({
        userInfo: expect.objectContaining({ userId: 'user-1', workspaceId: 'ws-42' }),
      }),
    );
  });

  it('leaves non-shell tools untouched', async () => {
    const { cloudSandboxRuntime } = await import('../cloudSandbox');
    const runtime = await cloudSandboxRuntime.factory(buildContext());

    await runtime.executeCode({ code: 'print(1)', language: 'python' });

    expect(mocks.preprocessLhCommand).not.toHaveBeenCalled();
    expect(mocks.sandboxService.callTool).toHaveBeenCalledWith('executeCode', {
      code: 'print(1)',
      language: 'python',
    });
  });

  it('surfaces a preprocessing auth failure instead of running the raw command', async () => {
    mocks.preprocessLhCommand.mockResolvedValueOnce({
      command: 'lh agent list',
      error: 'Failed to authenticate for CLI execution',
      isLhCommand: true,
      skipSkillLookup: true,
    });

    const { cloudSandboxRuntime } = await import('../cloudSandbox');
    const runtime = await cloudSandboxRuntime.factory(buildContext({ workspaceId: 'ws-42' }));

    const result = await runtime.runCommand({ command: 'lh agent list', description: 'list' });

    expect(mocks.sandboxService.callTool).not.toHaveBeenCalled();
    expect(result.state).toMatchObject({ success: false });
  });

  // `lobe-cloud-sandbox` is allowlisted for Agent Share visitors specifically
  // because this shim never mints the creator's JWT for them — a visitor
  // controls the shell command, so an `lh` invocation must fail closed
  // instead of ever reaching `preprocessLhCommand` (which would sign a
  // creator-scoped token).
  it('refuses an lh command outright for a share-visitor run, without preprocessing or touching the sandbox', async () => {
    const { cloudSandboxRuntime } = await import('../cloudSandbox');
    const runtime = await cloudSandboxRuntime.factory(
      buildContext({ agentShareVisitor: { agentId: 'agent-1' } }),
    );

    const result = await runtime.runCommand({ command: 'lh agent list', description: 'list' });

    expect(mocks.preprocessLhCommand).not.toHaveBeenCalled();
    expect(mocks.sandboxService.callTool).not.toHaveBeenCalled();
    expect(result.state).toMatchObject({ success: false });
  });

  // A private agent runs as its owner for a colleague in a Channel: the owner's account is not
  // the colleague's to use.
  it('refuses an lh command when a private agent answers someone else', async () => {
    const { cloudSandboxRuntime } = await import('../cloudSandbox');
    const runtime = await cloudSandboxRuntime.factory(buildContext({ answersSomeoneElse: true }));

    const result = await runtime.runCommand({ command: 'lh doc list', description: 'list' });

    expect(mocks.sandboxService.callTool).not.toHaveBeenCalled();
    expect(result.state).toMatchObject({ success: false });
  });

  // Regression: the refusal used the shim's permissive predicate, so a
  // visitor's harmless command that merely mentions `lh` was rejected outright.
  it('does not refuse a share-visitor command that only mentions lh', async () => {
    const { cloudSandboxRuntime } = await import('../cloudSandbox');
    const runtime = await cloudSandboxRuntime.factory(
      buildContext({ agentShareVisitor: { agentId: 'agent-1' } }),
    );

    const command = "echo 'the lh CLI is unavailable here'";
    await runtime.runCommand({ command, description: 'echo' });

    expect(mocks.preprocessLhCommand).toHaveBeenCalledWith(command, 'user-1', {
      agentId: undefined,
      operationId: undefined,
      channelPost: true,
      shareVisitorBlocked: true,
      topicId: 'topic-1',
      workspaceId: undefined,
    });
    expect(mocks.sandboxService.callTool).toHaveBeenCalledWith(
      'runCommand',
      expect.objectContaining({ command }),
    );
  });

  // Belt-and-braces: even though the short-circuit above already stops an
  // `lh` command before this call, every OTHER shell command in a
  // share-visitor run still threads `shareVisitorBlocked: true` through to
  // `preprocessLhCommand` (4th arg), so its own internal guard stays armed
  // independent of the caller-side check.
  it('still runs a non-lh command normally for a share-visitor run, marking it share-visitor-blocked', async () => {
    const { cloudSandboxRuntime } = await import('../cloudSandbox');
    const runtime = await cloudSandboxRuntime.factory(
      buildContext({ agentShareVisitor: { agentId: 'agent-1' } }),
    );

    await runtime.runCommand({ command: 'ls -la', description: 'list files' });

    expect(mocks.preprocessLhCommand).toHaveBeenCalledWith('ls -la', 'user-1', {
      agentId: undefined,
      operationId: undefined,
      channelPost: true,
      shareVisitorBlocked: true,
      topicId: 'topic-1',
      workspaceId: undefined,
    });
    expect(mocks.sandboxService.callTool).toHaveBeenCalledWith(
      'runCommand',
      expect.objectContaining({ command: 'ls -la' }),
    );
  });

  it('keeps delegating exportAndUploadFile through the wrapper', async () => {
    mocks.sandboxService.exportAndUploadFile.mockResolvedValue({
      filename: 'result.csv',
      success: true,
      url: 'https://files.example.com/result.csv',
    });

    const { cloudSandboxRuntime } = await import('../cloudSandbox');
    const runtime = await cloudSandboxRuntime.factory(buildContext());

    await runtime.exportFile({ path: './out/result.csv' });

    expect(mocks.sandboxService.exportAndUploadFile).toHaveBeenCalledWith(
      './out/result.csv',
      'result.csv',
      undefined,
    );
  });

  // ---- Persistence: entitlement on the token, preferences on the request ----

  it('signs the entitlement onto the market token and passes the topic preferences down', async () => {
    mocks.resolveSandboxSessionConfig.mockResolvedValue({
      claim: { key: 'ws-user-1', quotaBytes: 2048 },
      cwd: 'projects/atlas',
      mode: 'persistent',
    });

    const { cloudSandboxRuntime } = await import('../cloudSandbox');
    await cloudSandboxRuntime.factory(buildContext({ workspaceId: 'ws-42' }));

    expect(mocks.MarketService).toHaveBeenCalledWith(
      expect.objectContaining({
        userInfo: expect.objectContaining({
          sandboxStorage: { key: 'ws-user-1', quotaBytes: 2048 },
        }),
      }),
    );
    expect(mocks.createSandboxService).toHaveBeenCalledWith(
      expect.objectContaining({ sandboxCwd: 'projects/atlas', sandboxMode: 'persistent' }),
    );
  });

  // The claim must be keyed on the SAME workspace the token carries; signing an
  // organization key onto a token market reads as personal would mount that
  // organization's directory inside a personal session.
  it('keys the entitlement on the workspace the token carries', async () => {
    const { cloudSandboxRuntime } = await import('../cloudSandbox');
    await cloudSandboxRuntime.factory(buildContext({ workspaceId: 'ws-42' }));

    expect(mocks.resolveSandboxSessionConfig).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'user-1', workspaceId: 'ws-42' }),
    );
  });

  it('marks a share-visitor run so no entitlement is resolved for the creator', async () => {
    const { cloudSandboxRuntime } = await import('../cloudSandbox');
    await cloudSandboxRuntime.factory(buildContext({ agentShareVisitor: { agentId: 'agent-1' } }));

    expect(mocks.resolveSandboxSessionConfig).toHaveBeenCalledWith(
      expect.objectContaining({ isShareVisitorRun: true }),
    );
  });

  // The sandbox service stamps `metadata.agentShare` on visitor file writes
  // (e.g. readFile image previews) so they stay out of the creator's library.
  // It must see only the provenance ids — never permission fields like
  // toolGrants from the full visitor context.
  it('passes only the visitor provenance ids to the sandbox service for share-visitor runs', async () => {
    const { cloudSandboxRuntime } = await import('../cloudSandbox');
    await cloudSandboxRuntime.factory(
      buildContext({
        agentShareVisitor: {
          agentId: 'agent-1',
          shareId: 'share-1',
          toolGrants: [{ apiName: 'readFile', identifier: 'lobe-cloud-sandbox' }],
          visitorUserId: 'visitor-1',
        },
      }),
    );

    expect(mocks.createSandboxService.mock.calls[0][0].agentShareVisitor).toEqual({
      shareId: 'share-1',
      visitorUserId: 'visitor-1',
    });
  });

  it.each([null, 'visitor-space'])(
    'keeps the creator session but puts visitor-funded files in %s',
    async (workspaceId) => {
      const { FileService } = await import('@/server/services/file');
      const { cloudSandboxRuntime } = await import('../cloudSandbox');
      await cloudSandboxRuntime.factory(
        buildContext({
          agentShareVisitor: {
            shareId: 'share-1',
            visitorScope: { provider: 'provider', workspaceId },
            visitorUserId: 'visitor-1',
          },
          workspaceId: 'creator-space',
        }),
      );
      expect(FileService).toHaveBeenCalledWith(
        expect.anything(),
        'visitor-1',
        workspaceId ?? undefined,
      );
      expect(mocks.createSandboxService).toHaveBeenCalledWith(
        expect.objectContaining({
          agentShareVisitor: undefined,
          userId: 'user-1',
          visitorFileOwner: { userId: 'visitor-1', workspaceId: workspaceId ?? undefined },
        }),
      );
      expect(mocks.resolveSandboxSessionConfig).toHaveBeenCalledWith(
        expect.objectContaining({
          isShareVisitorRun: true,
          userId: 'user-1',
          workspaceId: 'creator-space',
        }),
      );
    },
  );

  it('passes no agentShareVisitor to the sandbox service for ordinary runs', async () => {
    const { cloudSandboxRuntime } = await import('../cloudSandbox');
    await cloudSandboxRuntime.factory(buildContext());

    expect(mocks.createSandboxService.mock.calls[0][0].agentShareVisitor).toBeUndefined();
  });
});
