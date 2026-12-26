import { Command } from 'commander';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { registerDeviceGrantCommands } from './deviceGrant';

const { client } = vi.hoisted(() => ({
  client: {
    device: {
      grantDeviceExec: { mutate: vi.fn() },
      listDeviceExecGrants: { query: vi.fn() },
      revokeDeviceExec: { mutate: vi.fn() },
    },
  },
}));

vi.mock('../api/client', () => ({ getTrpcClient: async () => client }));
vi.mock('../api/workspaceRef', () => ({ resolveWorkspaceRef: async (w: string) => w }));
vi.mock('../utils/logger', () => ({ log: { debug: vi.fn(), error: vi.fn() } }));

const run = async (...args: string[]) => {
  const program = new Command().exitOverride();
  registerDeviceGrantCommands(program.command('device'));
  await program.parseAsync(['node', 'lh', 'device', ...args]);
};

describe('lh device grant / revoke / grants', () => {
  beforeEach(() => vi.clearAllMocks());

  it('grants with an expiry computed from --expires-in', async () => {
    client.device.grantDeviceExec.mutate.mockResolvedValue({ id: 'g1' });
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const before = Date.now();
    await run('grant', 'dev-1', 'user-2', '--workspace', 'ws', '--expires-in', '2');
    const arg = client.device.grantDeviceExec.mutate.mock.calls[0][0];
    expect(arg).toMatchObject({ deviceId: 'dev-1', granteeId: 'user-2' });
    expect(arg.expiresAt.getTime() - before).toBeGreaterThanOrEqual(2 * 3_600_000 - 1000);
  });

  it('grants without expiry by default', async () => {
    client.device.grantDeviceExec.mutate.mockResolvedValue({ id: 'g1' });
    vi.spyOn(console, 'log').mockImplementation(() => {});
    await run('grant', 'dev-1', 'user-2', '--workspace', 'ws');
    expect(client.device.grantDeviceExec.mutate.mock.calls[0][0].expiresAt).toBeUndefined();
  });

  it('passes --note through and shows it in the list', async () => {
    client.device.grantDeviceExec.mutate.mockResolvedValue({ id: 'g1' });
    const out = vi.spyOn(console, 'log').mockImplementation(() => {});
    await run('grant', 'dev-1', 'user-2', '--workspace', 'ws', '--note', 'deploy staging');
    expect(client.device.grantDeviceExec.mutate.mock.calls[0][0].note).toBe('deploy staging');
    client.device.listDeviceExecGrants.query.mockResolvedValue([
      { expiresAt: null, grantedBy: 'owner', granteeId: 'user-2', note: 'deploy staging' },
    ]);
    await run('grants', 'dev-1', '--workspace', 'ws');
    expect(out).toHaveBeenCalledWith('user-2  no expiry  granted by owner  — deploy staging');
  });

  it('labels a pending request instead of listing it as a grant', async () => {
    const out = vi.spyOn(console, 'log').mockImplementation(() => {});
    client.device.listDeviceExecGrants.query.mockResolvedValue([
      { expiresAt: null, grantedBy: 'owner', granteeId: 'user-2', note: null, status: 'approved' },
      {
        expiresAt: null,
        grantedBy: null,
        granteeId: 'user-3',
        note: null,
        requestedCommand: 'ls -la',
        status: 'pending',
      },
    ]);
    await run('grants', 'dev-1', '--workspace', 'ws');
    const lines = out.mock.calls.map(([line]) => String(line));
    expect(lines[0]).toBe('user-2  no expiry  granted by owner');
    expect(lines[1]).toContain('user-3');
    expect(lines[1]).toContain('pending approval');
    expect(lines[1]).toContain('asked to run: ls -la');
    expect(lines[1]).not.toContain('granted by');
  });

  it('requires a workspace', async () => {
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    await expect(run('grant', 'dev-1', 'user-2')).rejects.toThrow();
  });

  it('revokes and lists', async () => {
    const out = vi.spyOn(console, 'log').mockImplementation(() => {});
    client.device.revokeDeviceExec.mutate.mockResolvedValue({ revoked: true });
    await run('revoke', 'dev-1', 'user-2', '--workspace', 'ws');
    expect(client.device.revokeDeviceExec.mutate).toHaveBeenCalledWith({
      deviceId: 'dev-1',
      granteeId: 'user-2',
    });
    client.device.listDeviceExecGrants.query.mockResolvedValue([]);
    await run('grants', 'dev-1', '--workspace', 'ws');
    expect(out).toHaveBeenCalledWith('No active exec grants.');
  });
});
