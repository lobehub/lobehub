import { Command } from 'commander';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  detectAgentCommand,
  listAgentModels,
  registerHeteroInspectCommand,
  scanAgents,
} from './inspect';

const {
  detectDshCommandMock,
  detectHeterogeneousCliCommandMock,
  invalidateLoginShellPathCacheMock,
  listHeterogeneousAgentModelsMock,
  resolveExternalAgentCommandMock,
  scanHeterogeneousAgentsOnHostMock,
} = vi.hoisted(() => ({
  detectDshCommandMock: vi.fn(),
  detectHeterogeneousCliCommandMock: vi.fn(),
  invalidateLoginShellPathCacheMock: vi.fn(),
  listHeterogeneousAgentModelsMock: vi.fn(),
  resolveExternalAgentCommandMock: vi.fn(),
  scanHeterogeneousAgentsOnHostMock: vi.fn(),
}));

vi.mock('@lobechat/heterogeneous-agents/resolveCliCommand', () => ({
  detectHeterogeneousCliCommand: detectHeterogeneousCliCommandMock,
  invalidateLoginShellPathCache: invalidateLoginShellPathCacheMock,
}));

vi.mock('@lobechat/heterogeneous-agents/scanHost', () => ({
  resolveExternalAgentCommand: resolveExternalAgentCommandMock,
  scanHeterogeneousAgentsOnHost: scanHeterogeneousAgentsOnHostMock,
}));

vi.mock('@lobechat/heterogeneous-agents/spawn', () => ({
  DSH_COMMAND: 'dsh',
  detectDshCommand: detectDshCommandMock,
}));

vi.mock('@lobechat/heterogeneous-agents/models', () => ({
  listHeterogeneousAgentModels: listHeterogeneousAgentModelsMock,
}));

describe('lh hetero inspect commands (detect / scan / models)', () => {
  const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    logSpy.mockClear();
  });

  describe('detectAgentCommand', () => {
    it('detects a local CLI agent using its default command when --command is omitted', async () => {
      detectHeterogeneousCliCommandMock.mockResolvedValue({
        available: true,
        path: 'C:\\Program Files\\WindowsApps\\OpenAI.Codex_26.1209\\app\\resources\\codex.exe',
        version: '0.177.4',
      });

      const status = await detectAgentCommand({ agentType: 'codex' });

      expect(detectHeterogeneousCliCommandMock).toHaveBeenCalledWith(
        'codex',
        'codex',
        undefined,
        {},
      );
      expect(status).toEqual({
        available: true,
        path: 'C:\\Program Files\\WindowsApps\\OpenAI.Codex_26.1209\\app\\resources\\codex.exe',
        version: '0.177.4',
      });
    });

    it('forwards custom --command and --passive-wsl', async () => {
      detectHeterogeneousCliCommandMock.mockResolvedValue({ available: true, path: '/opt/codex' });

      await detectAgentCommand({
        agentType: 'codex',
        command: '/opt/codex',
        passiveWsl: true,
      });

      expect(detectHeterogeneousCliCommandMock).toHaveBeenCalledWith(
        'codex',
        '/opt/codex',
        undefined,
        { wslScope: 'running' },
      );
    });

    it('routes deepseek-harness to detectDshCommand', async () => {
      detectDshCommandMock.mockResolvedValue({
        available: true,
        path: '/usr/local/bin/dsh',
        version: '0.5.0',
      });

      const status = await detectAgentCommand({ agentType: 'deepseek-harness', passiveWsl: true });

      expect(detectDshCommandMock).toHaveBeenCalledWith('dsh', undefined, { wslScope: 'running' });
      expect(status.available).toBe(true);
    });

    it('routes external agent presets (openclaw / hermes) to resolveExternalAgentCommand', async () => {
      resolveExternalAgentCommandMock.mockResolvedValue({
        available: true,
        path: '/opt/openclaw',
        version: '1.2.0',
      });

      const status = await detectAgentCommand({ agentType: 'openclaw' });

      expect(resolveExternalAgentCommandMock).toHaveBeenCalledWith('openclaw', {});
      expect(status.version).toBe('1.2.0');
    });

    it('rejects custom external agent type and unknown types', async () => {
      await expect(detectAgentCommand({ agentType: 'external' })).rejects.toThrow(
        'An external agent has no command of its own to detect',
      );
      await expect(detectAgentCommand({ agentType: 'not-a-real-agent' })).rejects.toThrow(
        'Unknown heterogeneous agent type',
      );
    });
  });

  describe('scanAgents', () => {
    it('delegates to scanHeterogeneousAgentsOnHost when no filters or --details are passed', async () => {
      scanHeterogeneousAgentsOnHostMock.mockResolvedValue({
        codex: { available: true, version: '0.177.4' },
      });

      const result = await scanAgents();

      expect(scanHeterogeneousAgentsOnHostMock).toHaveBeenCalledOnce();
      expect(result).toEqual({
        agents: { codex: { available: true, version: '0.177.4' } },
      });
    });

    it('returns full CliCommandStatus entries in one pass when --details and --types are set', async () => {
      detectHeterogeneousCliCommandMock.mockImplementation(async (type: string) =>
        type === 'codex'
          ? { available: true, path: '/bin/codex', resolvedPathEnv: '/bin', version: '0.177.4' }
          : { available: false, error: 'timed out' },
      );

      const result = await scanAgents({
        details: true,
        passiveWsl: true,
        types: ['codex', 'claude-code'],
      });

      expect(invalidateLoginShellPathCacheMock).toHaveBeenCalledOnce();
      expect(result).toEqual({
        agents: {
          'claude-code': { available: false, error: 'timed out' },
          'codex': {
            available: true,
            path: '/bin/codex',
            resolvedPathEnv: '/bin',
            version: '0.177.4',
          },
        },
      });
    });
  });

  describe('listAgentModels', () => {
    it('delegates to listHeterogeneousAgentModels with type, command, args, cwd, and env', async () => {
      listHeterogeneousAgentModelsMock.mockResolvedValue({
        models: [{ id: 'gpt-5.4', modelId: 'gpt-5.4', providerId: 'codex' }],
        status: 'success',
        updatedAt: 123,
      });

      const catalog = await listAgentModels({
        agentType: 'codex',
        args: ['--profile', 'work'],
        command: '/bin/codex',
        cwd: '/tmp/project',
      });

      expect(listHeterogeneousAgentModelsMock).toHaveBeenCalledWith(
        expect.objectContaining({
          args: ['--profile', 'work'],
          command: '/bin/codex',
          cwd: '/tmp/project',
          env: process.env,
          type: 'codex',
        }),
      );
      expect(catalog.status).toBe('success');
      if (catalog.status === 'success') expect(catalog.models).toHaveLength(1);
    });
  });

  describe('CLI JSON output', () => {
    it('prints machine-readable JSON for `hetero detect --json`, `scan --json`, and `models --json`', async () => {
      detectHeterogeneousCliCommandMock.mockResolvedValue({
        available: true,
        path: '/usr/local/bin/codex',
        version: '0.177.4',
      });
      scanHeterogeneousAgentsOnHostMock.mockResolvedValue({
        codex: { available: true, version: '0.177.4' },
      });
      listHeterogeneousAgentModelsMock.mockResolvedValue({
        models: [],
        status: 'success',
        updatedAt: 456,
      });

      const program = new Command();
      registerHeteroInspectCommand(program);

      await program.parseAsync(['node', 'lh', 'hetero', 'detect', '--type', 'codex', '--json']);
      expect(JSON.parse(logSpy.mock.calls[0]![0])).toEqual({
        available: true,
        path: '/usr/local/bin/codex',
        version: '0.177.4',
      });

      logSpy.mockClear();
      await program.parseAsync(['node', 'lh', 'hetero', 'scan', '--json']);
      expect(JSON.parse(logSpy.mock.calls[0]![0])).toEqual({
        agents: { codex: { available: true, version: '0.177.4' } },
      });

      logSpy.mockClear();
      await program.parseAsync(['node', 'lh', 'hetero', 'models', '--type', 'codex', '--json']);
      expect(JSON.parse(logSpy.mock.calls[0]![0])).toEqual({
        models: [],
        status: 'success',
        updatedAt: 456,
      });
    });
  });
});
