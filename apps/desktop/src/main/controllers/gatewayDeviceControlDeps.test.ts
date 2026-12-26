import { mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { executeDeviceRpc } from '@lobechat/device-control';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { App } from '@/core/App';

import { createDesktopDeviceControlDeps } from './gatewayDeviceControlDeps';

const { home } = vi.hoisted(() => ({ home: { dir: '' } }));

vi.mock('electron', () => ({
  app: {
    getPath: vi.fn((name: string) => (name === 'home' ? home.dir : `/mock/${name}`)),
    getVersion: vi.fn(() => '1.0.0'),
  },
}));
vi.mock('@/modules/terminal/remote', () => ({ getRemoteTerminalDeps: () => ({}) }));
vi.mock('@/modules/updater/configs', () => ({ updaterConfig: { enableAppUpdate: false } }));
vi.mock('@/modules/updater/remoteUpdate', () => ({ createRemoteAppUpdateDeps: () => ({}) }));
vi.mock('@/services/deviceSecretSrv', () => ({ default: class DeviceSecretSrv {} }));
vi.mock('@/services/gatewayConnectionSrv', () => ({ default: class {} }));
vi.mock('./HeterogeneousAgentCtr', () => ({ default: class {} }));
vi.mock('./LocalFileCtr', () => ({ default: class {} }));
vi.mock('./McpCtr', () => ({ default: class {} }));
vi.mock('@/utils/logger', () => ({
  createLogger: () => ({ debug: vi.fn(), error: vi.fn(), info: vi.fn(), warn: vi.fn() }),
}));

const TOKEN = 'sk-ant-oat01-installed-token';

const fakeApp = {
  getController: () => ({ getSkillDirectoryDeps: () => ({}) }),
  getService: () => ({}),
} as unknown as App;

const credentialDir = () => path.join(home.dir, '.lobehub', 'agent-credentials', 'claude-code');

it('exports the original CSV bytes only with a desktop-approved project root', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'desktop-export-'));
  try {
    home.dir = dir;
    const approvedRoot = await realpath(dir);
    const hasApprovedWorkspaceRoot = vi.fn().mockReturnValue(false);
    const deps = createDesktopDeviceControlDeps({
      ...fakeApp,
      localFileProtocolManager: { hasApprovedWorkspaceRoot },
    } as unknown as App);
    const cwd = await mkdtemp(path.join(dir, 'nested-'));
    const params = { approvedRoot, path: path.join(cwd, 'report.csv'), workingDirectory: cwd };
    const bytes = Buffer.from([0xff, 0xfe, 65, 0]);
    await writeFile(params.path, bytes);
    await expect(executeDeviceRpc('readFileForExport', params, deps)).rejects.toThrow(
      'outside the approved workspace',
    );
    hasApprovedWorkspaceRoot.mockImplementation((p) => p === approvedRoot);
    expect(await executeDeviceRpc('readFileForExport', params, deps)).toMatchObject({
      base64: bytes.toString('base64'),
    });
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
});

describe('desktop agent credential RPC handlers', () => {
  beforeEach(async () => {
    home.dir = await mkdtemp(path.join(os.tmpdir(), 'lh-desktop-cred-'));
  });

  afterEach(async () => {
    await rm(home.dir, { force: true, recursive: true });
  });

  it('installs into the store shared with lh connect, under the Electron home', async () => {
    const deps = createDesktopDeviceControlDeps(fakeApp);

    const result = await executeDeviceRpc(
      'installAgentCredential',
      {
        provider: 'claude-code',
        secret: { expiresAt: '2099-01-01T00:00:00Z', token: TOKEN, type: 'claude-oauth-token' },
      },
      deps,
    );

    expect(result).toEqual({ installed: true, provider: 'claude-code' });
    const stored = JSON.parse(
      await readFile(path.join(credentialDir(), 'credential.json'), 'utf8'),
    );
    expect(stored.token).toBe(TOKEN);
    if (process.platform !== 'win32') {
      expect((await stat(path.join(credentialDir(), 'credential.json'))).mode & 0o777).toBe(0o600);
    }
  });

  it('reports a missing credential without calling the provider', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const deps = createDesktopDeviceControlDeps(fakeApp);

    const result = await executeDeviceRpc('checkAgentCredential', { provider: 'codex' }, deps);

    expect(result).toMatchObject({ installed: false, ok: false });
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it('removes the secret and reports nothing left on a second call', async () => {
    const deps = createDesktopDeviceControlDeps(fakeApp);
    await executeDeviceRpc(
      'installAgentCredential',
      {
        provider: 'claude-code',
        secret: { expiresAt: '2099-01-01T00:00:00Z', token: TOKEN, type: 'claude-oauth-token' },
      },
      deps,
    );

    expect(
      await executeDeviceRpc('removeAgentCredential', { provider: 'claude-code' }, deps),
    ).toEqual({ removed: true });
    expect(
      await executeDeviceRpc('removeAgentCredential', { provider: 'claude-code' }, deps),
    ).toEqual({ removed: false });
  });

  it('installs and removes an Antigravity credential under the Electron home', async () => {
    const deps = createDesktopDeviceControlDeps(fakeApp);
    const tokenJson = JSON.stringify({
      id_token_email: 'user@example.com',
      token: { access_token: 'ya29.desktop-access', refresh_token: '1//desktop-refresh' },
    });

    const installResult = await executeDeviceRpc(
      'installAgentCredential',
      { provider: 'antigravity', secret: { tokenJson, type: 'antigravity-oauth-token' } },
      deps,
    );
    expect(installResult).toEqual({ installed: true, provider: 'antigravity' });

    const tokenFile = path.join(home.dir, '.gemini', 'antigravity-cli', 'antigravity-oauth-token');
    expect(await readFile(tokenFile, 'utf8')).toBe(tokenJson);

    expect(
      await executeDeviceRpc('removeAgentCredential', { provider: 'antigravity' }, deps),
    ).toEqual({ removed: true });
    await expect(readFile(tokenFile, 'utf8')).rejects.toThrow();
  });

  it('refuses invalid params without echoing the secret', async () => {
    const deps = createDesktopDeviceControlDeps(fakeApp);

    const error = await executeDeviceRpc(
      'installAgentCredential',
      { provider: 'codex', secret: { token: TOKEN, type: 'claude-oauth-token' } },
      deps,
    ).catch((e: Error) => e);

    expect((error as Error).message).toContain('Agent credential error');
    expect((error as Error).message).not.toContain(TOKEN);
  });
});

describe('desktop device secret RPC handlers', () => {
  it('serves the one-time secret RPCs from the device secret service', async () => {
    const broker = {
      cancel: vi.fn(() => true),
      create: vi.fn(async () => ({ id: 'req_1' })),
      deliver: vi.fn(async () => ({ expiresAt: 1, handle: 'secret://h', usage: 'type:terminal' })),
      pair: vi.fn(async () => ({ paired: true })),
      type: vi.fn(async () => ({ message: 'Typed', ok: true })),
    };
    const DeviceSecretSrv = (await import('@/services/deviceSecretSrv')).default;
    const deps = createDesktopDeviceControlDeps({
      ...fakeApp,
      getService: (service: unknown) =>
        service === DeviceSecretSrv ? { gatewayDeps: () => broker } : {},
    } as unknown as App);

    const create = { label: 'sudo', runId: 'op_1', target: 'terminal', terminalId: 'build' };
    await expect(executeDeviceRpc('createDeviceSecretRequest', create, deps)).resolves.toEqual({
      id: 'req_1',
    });
    expect(broker.create).toHaveBeenCalledWith(create);
    await executeDeviceRpc('typeDeviceSecret', { handle: 'secret://h', runId: 'op_1' }, deps);
    expect(broker.type).toHaveBeenCalledWith({ handle: 'secret://h', runId: 'op_1' });
    await expect(
      executeDeviceRpc('cancelDeviceSecretRequest', { requestId: 'req_1' }, deps),
    ).resolves.toBe(true);
  });
});
