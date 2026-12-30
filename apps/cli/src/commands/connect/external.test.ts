import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { Command } from 'commander';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { log } from '../../utils/logger';
import { registerConnectExternalCommand } from './external';

const { daemon, mockTrpcClient, services, spawnDaemon } = vi.hoisted(() => ({
  daemon: {
    pid: null as number | null,
    status: null as { deviceId?: string; mode?: string } | null,
  },
  mockTrpcClient: {
    agent: { createAgent: { mutate: vi.fn() }, getAgentConfigById: { query: vi.fn() } },
    device: {
      getDeviceActivity: { query: vi.fn() },
      listDevices: { query: vi.fn() },
    },
    user: { getUserState: { query: vi.fn() } },
  },
  services: { list: [] as Array<{ active?: boolean; mainPid?: number }> },
  spawnDaemon: vi.fn(async () => 4242),
}));

vi.mock('../../api/client', () => ({ getTrpcClient: vi.fn(async () => mockTrpcClient) }));
vi.mock('../../api/workspace', () => ({ resolveWorkspaceId: () => undefined }));
vi.mock('../../auth/resolveToken', () => ({
  resolveToken: vi.fn(async () => ({
    serverUrl: 'https://app.test',
    token: 't',
    tokenType: 'jwt',
  })),
}));
vi.mock('../../device/register', () => ({
  registerDevice: vi.fn(),
  resolveDeviceIdentity: (userId?: string) =>
    userId ? { deviceId: `personal-${userId}`, identitySource: 'machine' } : undefined,
}));
vi.mock('../../daemon/manager', () => ({
  appendLog: vi.fn(),
  getRunningDaemonPid: () => daemon.pid,
  readStatus: () => daemon.status,
  spawnDaemon,
}));
vi.mock('../../service/status', () => ({
  getServiceRestartCommand: () => 'systemctl --user restart lobehub-connect',
  readConnectServices: async () => ({ services: services.list }),
}));
vi.mock('../task/url', () => ({
  resolveAppUrlBuilder: async () => (p: string) => `https://app.test${p}`,
}));

const DEVICE = { deviceId: 'personal-u1', hostname: 'mac', online: false, scope: 'personal' };

describe('lh connect external', () => {
  let home: string;
  const originalHome = process.env.LOBEHUB_CLI_HOME;

  beforeEach(() => {
    vi.clearAllMocks();
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'lh-external-'));
    process.env.LOBEHUB_CLI_HOME = path.join(home, '.lobehub');
    daemon.pid = null;
    daemon.status = null;
    services.list = [];
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(process, 'exit').mockImplementation((() => {}) as any);
    vi.spyOn(log, 'error').mockImplementation(() => {});
    vi.spyOn(log, 'info').mockImplementation(() => {});
    mockTrpcClient.user.getUserState.query.mockResolvedValue({ userId: 'u1' });
    mockTrpcClient.device.listDevices.query.mockResolvedValue([DEVICE]);
    mockTrpcClient.device.getDeviceActivity.query.mockResolvedValue({ agents: [] });
    mockTrpcClient.agent.createAgent.mutate.mockResolvedValue({ agentId: 'agt_dot' });
  });

  afterEach(() => {
    if (originalHome === undefined) delete process.env.LOBEHUB_CLI_HOME;
    else process.env.LOBEHUB_CLI_HOME = originalHome;
  });

  const run = (...args: string[]) => {
    const program = new Command();
    program.exitOverride();
    registerConnectExternalCommand(program.command('connect'));
    return program.parseAsync(['node', 'lh', 'connect', 'external', ...args]).catch(() => {});
  };

  const registryFile = (id: string) => path.join(home, '.lobehub', 'external-agents', `${id}.json`);

  it('records the agent here, gives it an agent of its own, and starts an external-only connection', async () => {
    await run('--name', 'Dot', '--exec', 'dot run --query "{prompt}"', '--description', 'Mine');

    expect(JSON.parse(fs.readFileSync(registryFile('dot'), 'utf8'))).toMatchObject({
      args: ['run', '--query', '{prompt}'],
      command: 'dot',
      description: 'Mine',
      reply: 'stdout',
      title: 'Dot',
    });

    const { config } = mockTrpcClient.agent.createAgent.mutate.mock.calls[0]![0];
    expect(config).toMatchObject({
      agencyConfig: {
        boundDeviceId: 'personal-u1',
        executionTarget: 'device',
        heterogeneousProvider: { externalAgentId: 'dot', type: 'external' },
      },
      description: 'Mine',
      title: 'Dot',
    });
    // The server holds no command for this machine to run.
    expect(JSON.stringify(config)).not.toContain('dot run');
    expect(spawnDaemon).toHaveBeenCalledTimes(1);
    expect(spawnDaemon.mock.calls[0]![0]).toContain('--external-only');
  });

  it('updates the registration on a rerun instead of creating another agent', async () => {
    mockTrpcClient.device.getDeviceActivity.query.mockResolvedValue({
      agents: [{ id: 'agt_dot' }],
    });
    mockTrpcClient.agent.getAgentConfigById.query.mockResolvedValue({
      agencyConfig: { heterogeneousProvider: { externalAgentId: 'dot', type: 'external' } },
      userId: 'u1',
    });
    daemon.pid = 100;
    daemon.status = { mode: 'external' };

    await run('--name', 'Dot', '--exec', 'dot chat');

    expect(mockTrpcClient.agent.createAgent.mutate).not.toHaveBeenCalled();
    expect(JSON.parse(fs.readFileSync(registryFile('dot'), 'utf8')).args).toEqual(['chat']);
    expect(spawnDaemon).not.toHaveBeenCalled();
  });

  it('does not count a connection enrolled as another device', async () => {
    const warn = vi.spyOn(log, 'warn').mockImplementation(() => {});
    daemon.pid = 100;
    daemon.status = { deviceId: 'ws-team-device' };

    await run('--name', 'Dot', '--exec', 'dot');

    expect(spawnDaemon).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('stays offline'));
  });

  it('leaves a running connection or service to serve it', async () => {
    services.list = [{ active: true }];
    await run('--name', 'Dot', '--exec', 'dot');

    expect(spawnDaemon).not.toHaveBeenCalled();
  });

  it('registers the device when the login could not', async () => {
    mockTrpcClient.device.listDevices.query.mockResolvedValueOnce([]).mockResolvedValue([DEVICE]);
    const { registerDevice } = await import('../../device/register');

    await run('--name', 'Dot', '--exec', 'dot');

    expect(registerDevice).toHaveBeenCalledWith(expect.objectContaining({ token: 't' }), {
      deviceId: 'personal-u1',
      identitySource: 'machine',
    });
    expect(mockTrpcClient.agent.createAgent.mutate).toHaveBeenCalled();
  });

  it('only records it with --no-create', async () => {
    await run('--name', 'Dot', '--exec', 'dot', '--no-create');

    expect(fs.existsSync(registryFile('dot'))).toBe(true);
    expect(mockTrpcClient.agent.createAgent.mutate).not.toHaveBeenCalled();
    expect(spawnDaemon).not.toHaveBeenCalled();
  });

  it('needs a name and a command', async () => {
    await run('--exec', 'dot');
    expect(log.error).toHaveBeenCalledWith(expect.stringContaining('Name the agent'));

    await run('--name', 'Dot');
    expect(log.error).toHaveBeenCalledWith(expect.stringContaining('how to run one turn'));
    expect(fs.existsSync(registryFile('dot'))).toBe(false);
  });

  it('lists and removes what is recorded here', async () => {
    await run('--name', 'Dot', '--exec', 'dot', '--no-create');

    await run('list', '--json');
    const listed = JSON.parse(vi.mocked(console.log).mock.calls.at(-1)![0]);
    expect(listed).toEqual([{ command: 'dot', id: 'dot', reply: 'stdout', title: 'Dot' }]);

    await run('remove', 'dot');
    expect(fs.existsSync(registryFile('dot'))).toBe(false);
  });
});
