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
    signDeviceRunToken: vi.fn(async () => undefined),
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
    isLhCommand: vi.fn(),
    getAgentConfigById: vi.fn(),
    getAgentSkills: vi.fn(),
    getUserSettings: vi.fn(),
    marketService: {},
    prepareSkillDirectory: vi.fn(),
    preprocessLhCommand: vi.fn(),
    readResource: vi.fn(),
    resolveContentWorkspaceId: vi.fn(),
    resolveFeishuCliAuth: vi.fn(),
    resolveRunWorkspaceId: vi.fn(),
    sandboxService,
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

vi.mock('@/server/services/connector/feishuCli', () => ({
  resolveFeishuCliAuth: mocks.resolveFeishuCliAuth,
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

vi.mock('../resolveWorkspaceScope', () => ({
  resolveContentWorkspaceId: mocks.resolveContentWorkspaceId,
  resolveRunWorkspaceId: mocks.resolveRunWorkspaceId,
}));

const createRuntimeContext = () => ({
  agentId: 'agent-1',
  serverDB: {} as never,
  toolManifestMap: {},
  topicId: 'topic-1',
  userId: 'user-1',
  workspaceId: 'ws-1',
});

/**
 * `lark-cli` in the `builtin-skills` sandbox shell: commands get the user's
 * Feishu connector credentials like `lobe-cloud-sandbox` ones do
 * (`preprocessLarkCliCommand`), since the `lark-cli` skill runs through both.
 */
describe('skillsRuntime lark-cli', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.findAll.mockResolvedValue({ data: [], total: 0 });
    mocks.getAgentConfigById.mockResolvedValue(undefined);
    mocks.getAgentSkills.mockResolvedValue([]);
    mocks.getUserSettings.mockResolvedValue({ market: { accessToken: 'market-token' } });
    mocks.preprocessLhCommand.mockImplementation(async (command: string) => ({
      command,
      isLhCommand: false,
      skipSkillLookup: false,
    }));
    mocks.isLhCommand.mockReturnValue(false);
    mocks.resolveContentWorkspaceId.mockImplementation(
      async (ctx?: { workspaceId?: string }) => ctx?.workspaceId,
    );
    mocks.resolveRunWorkspaceId.mockResolvedValue(undefined);
    mocks.resolveFeishuCliAuth.mockResolvedValue(undefined);
    mocks.sandboxService.callTool.mockResolvedValue({
      result: { exitCode: 0, output: 'ok', stdout: 'ok', success: true },
      success: true,
    });
  });

  it.each(['runCommand', 'execScript'] as const)(
    'runs lark-cli in %s with the user’s Feishu connector credentials',
    async (api) => {
      mocks.resolveFeishuCliAuth.mockResolvedValue({
        accessToken: 'u-token',
        appId: 'cli_app',
        brand: 'feishu',
      });

      const { skillsRuntime } = await import('../skills');
      const runtime = await skillsRuntime.factory(createRuntimeContext());

      const command = 'lark-cli base +table-list --base-token bas_1';
      await (api === 'runCommand'
        ? runtime.runCommand({ command })
        : runtime.execScript({ activatedSkills: [], command, description: 'List tables' }));

      // Resolved for this run: its workspace's shared Feishu, or a private agent's own.
      expect(mocks.resolveFeishuCliAuth).toHaveBeenCalledWith(expect.anything(), 'user-1', {
        agentId: 'agent-1',
        topicId: 'topic-1',
        workspaceId: 'ws-1',
      });
      const sent = mocks.sandboxService.callTool.mock.calls.at(-1)?.[1]?.command as string;
      expect(sent).toContain("LARKSUITE_CLI_USER_ACCESS_TOKEN='u-token'");
      expect(sent).toContain('LARKSUITE_CLI_STRICT_MODE=user');
      expect(sent).toContain(command);
    },
    20_000,
  );

  it('leaves other commands alone without reading the connector', async () => {
    const { skillsRuntime } = await import('../skills');
    const runtime = await skillsRuntime.factory(createRuntimeContext());

    await runtime.runCommand({ command: 'python3 analyze.py' });

    expect(mocks.resolveFeishuCliAuth).not.toHaveBeenCalled();
    expect(mocks.sandboxService.callTool).toHaveBeenCalledWith('runCommand', {
      command: 'python3 analyze.py',
    });
  });

  it('refuses lark-cli with a reconnect hint when the Feishu authorization is unusable', async () => {
    mocks.resolveFeishuCliAuth.mockResolvedValue(null);

    const { skillsRuntime } = await import('../skills');
    const runtime = await skillsRuntime.factory(createRuntimeContext());

    const result = await runtime.execScript({
      activatedSkills: [],
      command: 'lark-cli docs +fetch --doc https://x.feishu.cn/docx/abc',
      description: 'Read a doc',
    });

    expect(mocks.sandboxService.callTool).not.toHaveBeenCalled();
    expect(result.state).toMatchObject({ success: false });
    expect(JSON.stringify(result)).toContain('reconnect Feishu');
  });
});
