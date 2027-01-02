import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  const sandboxService = {
    callTool: vi.fn(),
    capabilities: {
      backgroundCommands: true,
      exportFile: true,
      files: true,
      languages: ['python'],
      persistentSession: true,
      shell: true,
      skillScripts: true,
    },
    exportAndUploadFile: vi.fn(),
    kind: 'onlyboxes',
  };

  return {
    buildDeviceLhEnv: vi.fn(),
    checkHash: vi.fn(),
    createSandboxService: vi.fn(function () {
      return sandboxService;
    }),
    executeToolCall: vi.fn(),
    fileService: {
      getFullFileUrl: vi.fn(),
    },
    findAll: vi.fn(),
    findById: vi.fn(),
    findByName: vi.fn(),
    getAgentConfigById: vi.fn(),
    getAgentSkills: vi.fn(),
    getUserSettings: vi.fn(),
    isLhCommand: vi.fn(),
    marketService: {},
    prepareSkillDirectory: vi.fn(),
    preprocessLhCommand: vi.fn(),
    readResource: vi.fn(),
    resolveContentWorkspaceId: vi.fn(),
    resolveRunWorkspaceId: vi.fn(),
    sandboxService,
    signDeviceRunToken: vi.fn(async () => undefined),
  };
});

vi.mock('@lobechat/builtin-skills', () => ({
  builtinSkills: [],
}));

vi.mock('@/database/models/agent', () => ({
  AgentModel: vi.fn(function () {
    return {
      getAgentConfigById: mocks.getAgentConfigById,
    };
  }),
}));

vi.mock('@/database/models/agentSkill', () => ({
  AgentSkillModel: vi.fn(function () {
    return {
      findAll: mocks.findAll,
      findById: mocks.findById,
      findByName: mocks.findByName,
    };
  }),
}));

vi.mock('@/database/models/file', () => ({
  FileModel: vi.fn(function () {
    return {
      checkHash: mocks.checkHash,
    };
  }),
}));

vi.mock('@/database/models/user', () => ({
  UserModel: vi.fn(function () {
    return {
      getUserSettings: mocks.getUserSettings,
    };
  }),
}));

vi.mock('@/helpers/skillFilters', () => ({
  filterBuiltinSkills: vi.fn(function (skills: unknown) {
    return skills;
  }),
}));

vi.mock('@/server/services/agentDocuments', () => ({
  AgentDocumentsService: vi.fn(function () {
    return {
      getAgentSkills: mocks.getAgentSkills,
    };
  }),
}));

vi.mock('@/server/services/file', () => ({
  FileService: vi.fn(function () {
    return mocks.fileService;
  }),
}));

vi.mock('@/server/services/market', () => ({
  MarketService: vi.fn(function () {
    return mocks.marketService;
  }),
}));

vi.mock('@/server/services/sandbox', async () => {
  const actual = await vi.importActual('@/server/services/sandbox');

  return {
    ...(actual as Record<string, unknown>),
    createSandboxService: mocks.createSandboxService,
  };
});

vi.mock('@/server/services/skill/resource', () => ({
  SkillResourceService: vi.fn(function () {
    return {
      readResource: mocks.readResource,
    };
  }),
}));

vi.mock('@/server/services/toolExecution/preprocessLhCommand', () => ({
  buildDeviceLhEnv: mocks.buildDeviceLhEnv,
  isLhCommand: mocks.isLhCommand,
  preprocessLhCommand: mocks.preprocessLhCommand,
  signDeviceRunToken: mocks.signDeviceRunToken,
}));

vi.mock('@/server/services/deviceGateway', () => ({
  deviceGateway: {
    prepareSkillDirectory: mocks.prepareSkillDirectory,
  },
}));

vi.mock('@/server/services/deviceGateway/authorizedToolCall', () => ({
  executeAuthorizedDeviceToolCall: (_serverDB: unknown, ...args: unknown[]) =>
    mocks.executeToolCall(...args),
}));

vi.mock('./resolveWorkspaceScope', () => ({
  resolveContentWorkspaceId: mocks.resolveContentWorkspaceId,
  resolveRunWorkspaceId: mocks.resolveRunWorkspaceId,
}));

const createRuntimeContext = () => ({
  serverDB: {} as never,
  toolManifestMap: {},
  topicId: 'topic-1',
  userId: 'user-1',
});

describe('skillsRuntime lh preprocessing', () => {
  beforeEach(() => {
    vi.clearAllMocks();

    mocks.checkHash.mockResolvedValue({ isExist: true, url: 'skills/user-skill.zip' });
    mocks.fileService.getFullFileUrl.mockResolvedValue('https://files.example.com/user-skill.zip');
    mocks.findAll.mockResolvedValue({ data: [], total: 0 });
    mocks.findById.mockResolvedValue(undefined);
    mocks.getAgentConfigById.mockResolvedValue(undefined);
    mocks.findByName.mockResolvedValue(undefined);
    mocks.getAgentSkills.mockResolvedValue([]);
    mocks.getUserSettings.mockResolvedValue({ market: { accessToken: 'market-token' } });
    mocks.preprocessLhCommand.mockImplementation(async (command: string) => ({
      command,
      isLhCommand: false,
      skipSkillLookup: false,
    }));
    mocks.isLhCommand.mockReturnValue(false);
    mocks.buildDeviceLhEnv.mockReturnValue(undefined);
    mocks.resolveContentWorkspaceId.mockImplementation(
      async (ctx?: { workspaceId?: string }) => ctx?.workspaceId,
    );
    mocks.resolveRunWorkspaceId.mockResolvedValue(undefined);
    mocks.sandboxService.callTool.mockResolvedValue({
      result: {
        exitCode: 0,
        output: 'ok',
        stdout: 'ok',
        success: true,
      },
      success: true,
    });
  });

  // First dynamic `import('./skills')` in the file pays the cold transform cost.
  it('passes workspace scope when preprocessing sandbox lh commands', async () => {
    mocks.preprocessLhCommand.mockResolvedValueOnce({
      command: 'LOBEHUB_WORKSPACE_ID=workspace-1 npx -y @lobehub/cli agent edit agt_123',
      isLhCommand: true,
      skipSkillLookup: true,
    });

    const { skillsRuntime } = await import('./skills');
    const runtime = await skillsRuntime.factory({
      ...createRuntimeContext(),
      workspaceId: 'workspace-1',
    });

    await runtime.runCommand({ command: 'lh agent edit agt_123 -s "new prompt"' });

    expect(mocks.preprocessLhCommand).toHaveBeenCalledWith(
      'lh agent edit agt_123 -s "new prompt"',
      'user-1',
      {
        agentId: undefined,
        operationId: undefined,
        channelPost: true,
        shareVisitorBlocked: false,
        topicId: 'topic-1',
        workspaceId: 'workspace-1',
      },
    );
    expect(mocks.sandboxService.callTool).toHaveBeenCalledWith('runCommand', {
      command: 'LOBEHUB_WORKSPACE_ID=workspace-1 npx -y @lobehub/cli agent edit agt_123',
    });
  }, 20_000);

  it('recovers workspace scope for sandbox lh commands when context lost it', async () => {
    mocks.preprocessLhCommand.mockResolvedValueOnce({
      command: 'LOBEHUB_WORKSPACE_ID=workspace-1 npx -y @lobehub/cli agent edit agt_123',
      isLhCommand: true,
      skipSkillLookup: true,
    });
    mocks.isLhCommand.mockReturnValue(true);
    mocks.resolveContentWorkspaceId.mockResolvedValueOnce('workspace-1');

    const { skillsRuntime } = await import('./skills');
    const runtime = await skillsRuntime.factory({
      agentId: 'agent-1',
      ...createRuntimeContext(),
    });

    await runtime.runCommand({ command: 'lh agent edit agt_123 -s "new prompt"' });

    expect(mocks.resolveContentWorkspaceId).toHaveBeenCalledWith(
      expect.objectContaining({ agentId: 'agent-1' }),
    );
    expect(mocks.preprocessLhCommand).toHaveBeenCalledWith(
      'lh agent edit agt_123 -s "new prompt"',
      'user-1',
      {
        agentId: 'agent-1',
        operationId: undefined,
        channelPost: true,
        shareVisitorBlocked: false,
        topicId: 'topic-1',
        workspaceId: 'workspace-1',
      },
    );
  });

  // The client-side executor (routers/tools/market.ts) has always preprocessed
  // execScript too; on Cloud, where gateway mode routes through this runtime
  // instead, `lh` inside execScript reached the sandbox raw — no CLI, no
  // credentials, no workspace scope.
  it('forwards the run operation id so a sandbox dispatch can be attributed', async () => {
    mocks.preprocessLhCommand.mockResolvedValueOnce({
      command: 'lh agent run -a agt_123',
      isLhCommand: true,
      skipSkillLookup: true,
    });

    const { skillsRuntime } = await import('./skills');
    const runtime = await skillsRuntime.factory({
      agentId: 'agent-1',
      operationId: 'op-abc',
      ...createRuntimeContext(),
      workspaceId: 'workspace-1',
    });

    await runtime.execScript({
      activatedSkills: [],
      command: 'lh agent run -a agt_123',
      description: 'Delegate',
    });

    expect(mocks.preprocessLhCommand).toHaveBeenCalledWith('lh agent run -a agt_123', 'user-1', {
      agentId: 'agent-1',
      operationId: 'op-abc',
      channelPost: true,
      shareVisitorBlocked: false,
      topicId: 'topic-1',
      workspaceId: 'workspace-1',
    });
  });

  it('preprocesses lh commands passed to execScript, not just runCommand', async () => {
    mocks.preprocessLhCommand.mockResolvedValueOnce({
      command:
        'lh() { LOBEHUB_WORKSPACE_ID=\'workspace-1\' npx -y @lobehub/cli "$@"; }\nlh agent edit agt_123 -t x',
      isLhCommand: true,
      skipSkillLookup: true,
    });

    const { skillsRuntime } = await import('./skills');
    const runtime = await skillsRuntime.factory({
      ...createRuntimeContext(),
      workspaceId: 'workspace-1',
    });

    await runtime.execScript({
      activatedSkills: [],
      command: 'lh agent edit agt_123 -t x',
      description: 'Edit myself',
    });

    expect(mocks.preprocessLhCommand).toHaveBeenCalledWith('lh agent edit agt_123 -t x', 'user-1', {
      agentId: undefined,
      operationId: undefined,
      channelPost: true,
      shareVisitorBlocked: false,
      topicId: 'topic-1',
      workspaceId: 'workspace-1',
    });
    expect(mocks.sandboxService.callTool).toHaveBeenCalledWith(
      'execScript',
      expect.objectContaining({
        command:
          'lh() { LOBEHUB_WORKSPACE_ID=\'workspace-1\' npx -y @lobehub/cli "$@"; }\nlh agent edit agt_123 -t x',
      }),
    );
  });

  it('surfaces a preprocessing auth failure from execScript instead of running raw', async () => {
    mocks.preprocessLhCommand.mockResolvedValueOnce({
      command: 'lh agent list',
      error: 'Failed to authenticate for CLI execution',
      isLhCommand: true,
      skipSkillLookup: true,
    });

    const { skillsRuntime } = await import('./skills');
    const runtime = await skillsRuntime.factory(createRuntimeContext());

    const result = await runtime.execScript({
      activatedSkills: [],
      command: 'lh agent list',
      description: 'List agents',
    });

    expect(mocks.sandboxService.callTool).not.toHaveBeenCalled();
    expect(result.state).toMatchObject({ success: false });
  });

  it('scopes device-routed execScript lh commands to the run workspace', async () => {
    mocks.buildDeviceLhEnv.mockReturnValue({ LOBEHUB_WORKSPACE_ID: 'workspace-1' });
    mocks.resolveContentWorkspaceId.mockResolvedValue('workspace-1');
    mocks.executeToolCall.mockResolvedValue({
      state: { exitCode: 0, stdout: 'ok', success: true },
      success: true,
    });

    const { skillsRuntime } = await import('./skills');
    const runtime = await skillsRuntime.factory({
      activeDeviceId: 'device-1',
      agentId: 'agent-1',
      operationId: 'op-1',
      ...createRuntimeContext(),
      workspaceId: 'workspace-1',
    });

    await runtime.execScript({
      activatedSkills: [],
      command: 'lh agent edit agt_123 -t x',
      description: 'Edit myself',
    });

    const [, toolCall] = mocks.executeToolCall.mock.calls.at(-1)!;
    expect(mocks.buildDeviceLhEnv.mock.calls[0][0]).toMatchObject({ operationId: 'op-1' });
    // Auth stays with the device — the caller's token must not travel there.
    expect(JSON.parse(toolCall.arguments).env).not.toHaveProperty('LOBEHUB_JWT');
  });
});
