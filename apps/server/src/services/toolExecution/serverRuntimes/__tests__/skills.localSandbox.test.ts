import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ToolExecutionContext } from '../../types';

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

const EXTRACTED_DIR = '/home/user/.lobehub/skills/extracted/zip-hash-1';
const WORKING_DIR = '/home/user/LobeHub/sandbox/agent-1';

const runOnDevice = async (context: {
  agentId?: string;
  agentShareVisitor?: ToolExecutionContext['agentShareVisitor'];
  localSandbox?: boolean;
  localSandboxNetwork?: boolean;
  model?: string;
  operationId?: string;
  provider?: string;
  workingDirectory?: string;
}) => {
  const { skillsRuntime } = await import('../skills');
  const runtime = await skillsRuntime.factory({
    activeDeviceId: 'device-1',
    serverDB: {} as never,
    toolManifestMap: {},
    topicId: 'topic-1',
    userId: 'user-1',
    workingDirectory: WORKING_DIR,
    ...context,
  });

  return runtime.execScript({
    activatedSkills: [{ id: 'user-skill-id', name: 'user-skill' }],
    command: 'echo hi > /etc/owned',
    // A model-supplied fence switch or root must be ignored.
    ...({ cwd: '/', sandbox: false } as object),
    description: 'Write outside the skill directory',
  });
};

const dispatchedArgs = () =>
  JSON.parse(mocks.executeToolCall.mock.calls[0][1].arguments) as Record<string, unknown>;

describe('skillsRuntime execScript Local Sandbox fence (device path)', () => {
  beforeEach(() => {
    vi.clearAllMocks();

    mocks.checkHash.mockResolvedValue({ isExist: true, url: 'skills/user-skill.zip' });
    mocks.fileService.getFullFileUrl.mockResolvedValue('https://files.example.com/user-skill.zip');
    mocks.findAll.mockResolvedValue({ data: [], total: 0 });
    mocks.findById.mockResolvedValue(undefined);
    mocks.getAgentConfigById.mockResolvedValue(undefined);
    mocks.findByName.mockImplementation(async (name: string) =>
      name === 'user-skill'
        ? { id: 'user-skill-id', name: 'user-skill', zipFileHash: 'zip-hash-1' }
        : undefined,
    );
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
    mocks.prepareSkillDirectory.mockResolvedValue({ extractedDir: EXTRACTED_DIR, success: true });
    mocks.executeToolCall.mockResolvedValue({
      content: 'ok',
      state: { exitCode: 0, stdout: 'ok', success: true },
      success: true,
    });
  });

  it('runs from the extracted skill directory but fences to the working directory', async () => {
    // The extracted directory is the device's shared skill cache: fencing to it
    // would let a fenced run plant code that a later unfenced run executes.
    await runOnDevice({ localSandbox: true, localSandboxNetwork: true });

    expect(dispatchedArgs()).toEqual({
      command: 'echo hi > /etc/owned',
      cwd: EXTRACTED_DIR,
      sandbox: true,
      sandboxNetwork: true,
      sandboxRoot: WORKING_DIR,
    });
  }, 30_000);

  it('refuses a fenced run with no working directory instead of fencing the skill cache', async () => {
    const result = await runOnDevice({ localSandbox: true, workingDirectory: undefined });

    expect(result.success).toBe(false);
    expect(result.content).toContain('requires a working directory');
    expect(mocks.executeToolCall).not.toHaveBeenCalled();
  });

  it('keeps the registry network closed unless the run allowed it', async () => {
    await runOnDevice({ localSandbox: true });

    expect(dispatchedArgs()).toMatchObject({ sandbox: true, sandboxNetwork: false });
  });

  it('reports the device sandbox refusal instead of a silent success', async () => {
    mocks.executeToolCall.mockResolvedValue({
      content: '',
      state: {
        exitCode: 1,
        stderr: 'bash: /etc/owned: Operation not permitted',
        success: false,
      },
      success: true,
    });

    const result = await runOnDevice({ localSandbox: true });

    expect(result.success).toBe(false);
    expect(result.content).toContain('Operation not permitted');
  });

  it('pins sandbox off for a local run that did not opt in', async () => {
    await runOnDevice({ localSandbox: false });

    expect(dispatchedArgs()).toEqual({
      command: 'echo hi > /etc/owned',
      cwd: EXTRACTED_DIR,
      sandbox: false,
    });
  });

  it('leaves the dispatch untouched when the run carries no sandbox decision', async () => {
    await runOnDevice({});

    expect(dispatchedArgs()).toEqual({ command: 'echo hi > /etc/owned', cwd: EXTRACTED_DIR });
  });

  // A share visitor's skill is unpacked and run behind their fence, or not at all.
  describe('for a share visitor behind a fence', () => {
    const agentShareVisitor = {
      agentId: 'agent-1',
      shareId: 'share-1',
      skillGrants: ['user-skill'],
      visitorFence: { deviceId: 'device-1', sharedPaths: ['/data'] },
      visitorUserId: 'visitor',
    };

    beforeEach(() => {
      mocks.findByName.mockResolvedValue({
        id: 'user-skill-id',
        identifier: 'user-skill',
        name: 'user-skill',
        zipFileHash: 'zip-hash-1',
      });
    });

    it('prepares the skill behind the fence and hands the visitor to the dispatch', async () => {
      await runOnDevice({ agentShareVisitor, localSandbox: true, workingDirectory: undefined });

      expect(mocks.prepareSkillDirectory).toHaveBeenCalledWith(
        expect.objectContaining({
          fence: { agentId: 'agent-1', sharedPaths: ['/data'], visitorUserId: 'visitor' },
        }),
      );
      expect(mocks.executeToolCall.mock.calls[0][0]).toMatchObject({ visitor: agentShareVisitor });
    });

    it('stops on a client without the fence instead of moving to the cloud sandbox', async () => {
      mocks.prepareSkillDirectory.mockResolvedValue({
        error: 'Unknown device RPC method: runVisitorFencedRpc',
        success: false,
      });
      const result = await runOnDevice({ agentShareVisitor });

      expect(result.content).toContain('must be updated');
      expect(mocks.executeToolCall).not.toHaveBeenCalled();
      expect(mocks.createSandboxService).not.toHaveBeenCalled();
    });

    it('runs nothing on a device the fence is not for', async () => {
      const result = await runOnDevice({
        agentShareVisitor: {
          ...agentShareVisitor,
          visitorFence: { deviceId: 'device-2', sharedPaths: [] },
        },
      });

      expect(result.success).toBe(false);
      expect(mocks.prepareSkillDirectory).not.toHaveBeenCalled();
      expect(mocks.executeToolCall).not.toHaveBeenCalled();
    });
  });

  // Like a local-system runCommand, a skill script learns which conversation,
  // agent, device and model started it (LOBEHUB_TOPIC_ID and friends).
  it('hands the run identity to the device command env', async () => {
    mocks.buildDeviceLhEnv.mockReturnValue({ LOBEHUB_TOPIC_ID: 'topic-1' });

    await runOnDevice({
      agentId: 'agent-1',
      model: 'claude-sonnet-5-5',
      operationId: 'op-1',
      provider: 'anthropic',
    });

    expect(mocks.buildDeviceLhEnv).toHaveBeenCalledWith({
      agentId: 'agent-1',
      deviceId: 'device-1',
      model: 'claude-sonnet-5-5',
      operationId: 'op-1',
      provider: 'anthropic',
      topicId: 'topic-1',
      workspaceId: undefined,
    });
    expect(dispatchedArgs().env).toEqual({ LOBEHUB_TOPIC_ID: 'topic-1' });
  });
});

describe('skillsRuntime cloud sandbox commands', () => {
  const createRuntime = async (context: { activeDeviceId?: string } = {}) => {
    const { skillsRuntime } = await import('../skills');
    return skillsRuntime.factory({
      serverDB: {} as never,
      toolManifestMap: {},
      topicId: 'topic-1',
      userId: 'user-1',
      ...context,
    });
  };

  beforeEach(() => {
    vi.clearAllMocks();

    mocks.getAgentSkills.mockResolvedValue([]);
    mocks.getUserSettings.mockResolvedValue({ market: { accessToken: 'market-token' } });
    mocks.resolveContentWorkspaceId.mockResolvedValue(undefined);
    mocks.resolveRunWorkspaceId.mockResolvedValue(undefined);
    mocks.preprocessLhCommand.mockImplementation(async (command: string) => ({
      command,
      isLhCommand: false,
      skipSkillLookup: false,
    }));
  });

  it('reads a still-running sandbox command by its shell id', async () => {
    mocks.sandboxService.callTool.mockResolvedValueOnce({
      result: { exitCode: 2, running: false, stderr: 'late failure', stdout: 'late output' },
      success: true,
    });
    const runtime = await createRuntime();

    const result = await runtime.getCommandOutput({ shell_id: 'cmd-1' });

    expect(mocks.sandboxService.callTool).toHaveBeenCalledWith('getCommandOutput', {
      commandId: 'cmd-1',
    });
    expect(result.success).toBe(false);
    expect(result.content).toContain('exit code 2');
    expect(result.content).toContain('late output');
    expect(result.state).toMatchObject({ executionEnv: 'sandbox', exitCode: 2 });
  });

  it('keeps the shell id while a polled command is still running', async () => {
    mocks.sandboxService.callTool.mockResolvedValueOnce({
      result: { output: 'step 1', running: true, success: true },
      success: true,
    });
    const runtime = await createRuntime();

    const result = await runtime.getCommandOutput({ shell_id: 'cmd-1' });

    expect(result.success).toBe(true);
    expect(result.state).toMatchObject({ exitCode: undefined, shellId: 'cmd-1' });
  });

  it('refuses the sandbox getCommandOutput while a device is routed', async () => {
    const runtime = await createRuntime({ activeDeviceId: 'device-1' });

    const result = await runtime.getCommandOutput({ shell_id: 'cmd-1' });

    expect(result.success).toBe(false);
    expect(result.content).toContain('lobe-local-system getCommandOutput');
    expect(mocks.createSandboxService).not.toHaveBeenCalled();
  });

  it.each([
    [180_000, 180_000],
    [3_600_000, 600_000],
    [10, 1000],
  ])('waits on a sandbox runCommand for %d ms as %d ms', async (timeout, wait) => {
    mocks.sandboxService.callTool.mockResolvedValueOnce({
      result: { exitCode: 0, stdout: 'ok' },
      success: true,
    });
    const runtime = await createRuntime();

    await runtime.runCommand({ command: 'pip install six', timeout });

    expect(mocks.sandboxService.callTool).toHaveBeenCalledWith('runCommand', {
      command: 'pip install six',
      timeout: wait,
    });
  });

  it('leaves the sandbox wait to the provider when the model sets none', async () => {
    mocks.sandboxService.callTool.mockResolvedValueOnce({
      result: { exitCode: 0, stdout: 'ok' },
      success: true,
    });
    const runtime = await createRuntime();

    await runtime.runCommand({ command: 'ls' });

    expect(mocks.sandboxService.callTool).toHaveBeenCalledWith('runCommand', { command: 'ls' });
  });
});
