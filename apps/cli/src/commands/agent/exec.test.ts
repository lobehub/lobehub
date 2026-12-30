import { Command } from 'commander';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { log } from '../../utils/logger';
import { registerAgentExecCommand } from './exec';

const {
  mockGetTrpcClient,
  mockMintDeviceExecToken,
  mockMintWorkspaceConnectToken,
  mockResolveCliDeviceGateway,
  mockResolveToken,
  mockResolveWorkspaceRef,
  mockRunRemoteDeviceExec,
  mockTrpcClient,
} = vi.hoisted(() => ({
  mockGetTrpcClient: vi.fn(),
  mockMintDeviceExecToken: vi.fn(),
  mockMintWorkspaceConnectToken: vi.fn(),
  mockResolveCliDeviceGateway: vi.fn(),
  mockResolveToken: vi.fn(),
  mockResolveWorkspaceRef: vi.fn(),
  mockRunRemoteDeviceExec: vi.fn(),
  mockTrpcClient: {
    agent: {
      getAgentConfigById: { query: vi.fn() },
      getBuiltinAgent: { query: vi.fn() },
    },
  },
}));

vi.mock('../../api/client', () => ({ getTrpcClient: mockGetTrpcClient }));
vi.mock('../../api/workspaceRef', () => ({ resolveWorkspaceRef: mockResolveWorkspaceRef }));
vi.mock('../../auth/resolveToken', () => ({ resolveToken: mockResolveToken }));
vi.mock('../../device/execRelay', () => ({ runRemoteDeviceExec: mockRunRemoteDeviceExec }));
vi.mock('../../device/register', () => ({
  mintDeviceExecToken: mockMintDeviceExecToken,
  mintWorkspaceConnectToken: mockMintWorkspaceConnectToken,
}));
vi.mock('../../device/gatewayEndpoint', () => ({
  describeDeviceGatewayFailure: () => ({ detail: 'gateway unavailable', fix: 'pass --gateway' }),
  resolveCliDeviceGateway: mockResolveCliDeviceGateway,
}));

describe('agent exec', () => {
  let exitSpy: ReturnType<typeof vi.spyOn>;
  let errorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.clearAllMocks();
    exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => {}) as any);
    errorSpy = vi.spyOn(log, 'error').mockImplementation(() => {});

    mockGetTrpcClient.mockResolvedValue(mockTrpcClient);
    mockResolveWorkspaceRef.mockResolvedValue(undefined);
    mockResolveToken.mockResolvedValue({
      serverUrl: 'https://app.lobehub.com',
      token: 'tok-test',
    });
    mockResolveCliDeviceGateway.mockResolvedValue({
      endpoint: { source: 'server-config', url: 'https://gw.lobehub.com' },
      ok: true,
    });
    mockMintDeviceExecToken.mockResolvedValue({ token: 'exec-tok' });
    mockMintWorkspaceConnectToken.mockResolvedValue({ token: 'ws-tok', workspaceId: 'ws-123' });
    mockRunRemoteDeviceExec.mockResolvedValue(0);
  });

  afterEach(() => {
    exitSpy.mockRestore();
    errorSpy.mockRestore();
  });

  const run = (...args: string[]) => {
    const program = new Command();
    program.exitOverride();
    registerAgentExecCommand(program.command('agent'));
    return program.parseAsync(['node', 'test', 'agent', 'exec', ...args]);
  };

  it('defaults to claude CLI for a claude-code agent and uses its bound device and working directory', async () => {
    mockTrpcClient.agent.getAgentConfigById.query.mockResolvedValue({
      agencyConfig: {
        boundDeviceId: 'dev-claude',
        heterogeneousProvider: { type: 'claude-code' },
        workingDirByDevice: {
          'dev-claude': { git: { activeWorktree: '/repo/wt-1' }, path: '/repo' },
        },
      },
      id: 'agt_claude',
    });

    await run('agt_claude');

    expect(mockRunRemoteDeviceExec).toHaveBeenCalledWith({
      argv: ['claude'],
      cwd: '/repo/wt-1',
      deviceId: 'dev-claude',
      env: {},
      gatewayUrl: 'https://gw.lobehub.com',
      token: 'tok-test',
      tty: undefined,
      workspaceId: undefined,
    });
    expect(exitSpy).toHaveBeenCalledWith(0);
  });

  it('defaults to codex CLI for a codex agent', async () => {
    mockTrpcClient.agent.getAgentConfigById.query.mockResolvedValue({
      agencyConfig: {
        boundDeviceId: 'dev-codex',
        heterogeneousProvider: { type: 'codex' },
        workingDirByDevice: { 'dev-codex': '/work/codex' },
      },
      id: 'agt_codex',
    });

    await run('agt_codex');

    expect(mockRunRemoteDeviceExec).toHaveBeenCalledWith(
      expect.objectContaining({
        argv: ['codex'],
        cwd: '/work/codex',
        deviceId: 'dev-codex',
      }),
    );
  });

  it('defaults to opencode CLI for an opencode agent', async () => {
    mockTrpcClient.agent.getAgentConfigById.query.mockResolvedValue({
      agencyConfig: {
        boundDeviceId: 'dev-open',
        heterogeneousProvider: { type: 'opencode' },
      },
      id: 'agt_open',
    });

    await run('agt_open');

    expect(mockRunRemoteDeviceExec).toHaveBeenCalledWith(
      expect.objectContaining({
        argv: ['opencode'],
        cwd: undefined,
        deviceId: 'dev-open',
      }),
    );
  });

  it('delegates default shell selection to the remote executor when the agent has no heterogeneous provider', async () => {
    mockTrpcClient.agent.getAgentConfigById.query.mockResolvedValue({
      agencyConfig: { boundDeviceId: 'dev-plain' },
      id: 'agt_plain',
    });

    await run('agt_plain');

    expect(mockRunRemoteDeviceExec).toHaveBeenCalledWith(
      expect.objectContaining({
        argv: [],
        deviceId: 'dev-plain',
      }),
    );
  });

  it('uses explicit command, --cwd, -e, --no-tty, --gateway, and --workspace overrides', async () => {
    mockResolveWorkspaceRef.mockResolvedValue('ws-123');
    mockTrpcClient.agent.getAgentConfigById.query.mockResolvedValue({
      agencyConfig: {
        boundDeviceId: 'dev-1',
        heterogeneousProvider: { type: 'claude-code' },
        workingDirByDevice: { 'dev-1': '/default/dir' },
      },
      id: 'agt_1',
    });
    mockRunRemoteDeviceExec.mockResolvedValue(42);

    await run(
      'agt_1',
      '--cwd',
      '/override/dir',
      '-e',
      'FOO=bar',
      '-e',
      'BAZ=qux=1',
      '--no-tty',
      '--gateway',
      'https://custom.gw',
      '--workspace',
      'acme',
      '--',
      'ls',
      '-la',
    );

    expect(mockGetTrpcClient).toHaveBeenCalledWith('ws-123');
    expect(mockResolveCliDeviceGateway).toHaveBeenCalledWith({
      override: 'https://custom.gw',
      serverUrl: 'https://app.lobehub.com',
    });
    expect(mockRunRemoteDeviceExec).toHaveBeenCalledWith({
      argv: ['ls', '-la'],
      cwd: '/override/dir',
      deviceId: 'dev-1',
      env: { BAZ: 'qux=1', FOO: 'bar' },
      gatewayUrl: 'https://gw.lobehub.com',
      // A workspace exec runs on a token the server bound to the device.
      token: 'exec-tok',
      tty: false,
      workspaceId: 'ws-123',
    });
    expect(exitSpy).toHaveBeenCalledWith(42);
  });

  it('resolves an agent by slug when ID lookup returns null', async () => {
    mockTrpcClient.agent.getAgentConfigById.query
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({
        agencyConfig: { boundDeviceId: 'dev-inbox' },
        id: 'agt_inbox',
      });
    mockTrpcClient.agent.getBuiltinAgent.query.mockResolvedValue({ id: 'agt_inbox' });

    await run('inbox', 'pwd');

    expect(mockTrpcClient.agent.getBuiltinAgent.query).toHaveBeenCalledWith({ slug: 'inbox' });
    expect(mockRunRemoteDeviceExec).toHaveBeenCalledWith(
      expect.objectContaining({
        argv: ['pwd'],
        deviceId: 'dev-inbox',
      }),
    );
  });

  it('fails clearly and exits 1 when the agent has no bound device', async () => {
    mockTrpcClient.agent.getAgentConfigById.query.mockResolvedValue({
      agencyConfig: { heterogeneousProvider: { type: 'claude-code' } },
      id: 'agt_unbound',
    });

    await run('agt_unbound');

    expect(mockRunRemoteDeviceExec).not.toHaveBeenCalled();
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('has no bound device'));
    expect(exitSpy).toHaveBeenCalledWith(1);
  });
});
