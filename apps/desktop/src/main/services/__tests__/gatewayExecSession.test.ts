import { EventEmitter } from 'node:events';
import os from 'node:os';
import { PassThrough } from 'node:stream';

import { describe, expect, it, vi } from 'vitest';

import { serveExecSession } from '../gatewayExecSession';

vi.mock('@/modules/cliEmbedding', () => ({
  resolveAppPtyModule: () => undefined,
  resolveCliScript: () => '/app/cli/dist/index.js',
}));
vi.mock('electron', () => ({ app: { getAppPath: () => '/nonexistent-app' } }));
vi.mock('@/utils/logger', () => ({
  createLogger: () => ({ error: vi.fn(), info: vi.fn(), warn: vi.fn() }),
}));

const request = {
  deviceToken: 'device-token',
  relayPath: '/api/exec/relay/s1',
  sessionId: 's1',
  sessionToken: 'abcd',
  type: 'exec_session_open' as const,
};

describe('serveExecSession', () => {
  it('hands the frame to the embedded `lh device exec-serve` on stdin', async () => {
    const stdin = new PassThrough();
    const child = Object.assign(new EventEmitter(), { stderr: new PassThrough(), stdin });
    const spawn = vi.fn().mockReturnValue(child);

    const written = new Promise<string>((resolve) => {
      let data = '';
      stdin.on('data', (chunk) => (data += chunk));
      stdin.on('end', () => resolve(data));
    });

    serveExecSession('https://gateway.example', request, {
      execPath: '/app/LobeHub',
      ptyModulePath: '/app/node_modules/@lydell/node-pty/lib/index.js',
      spawn: spawn as never,
    });

    const [execPath, args, options] = spawn.mock.calls[0]!;
    expect(execPath).toBe('/app/LobeHub');
    expect(args).toEqual(['/app/cli/dist/index.js', 'device', 'exec-serve']);
    expect(options.cwd).toBe(os.homedir());
    expect(options.env.ELECTRON_RUN_AS_NODE).toBe('1');
    // Tokens stay off the command line.
    expect(args.join(' ')).not.toContain('device-token');
    expect(JSON.parse(await written)).toEqual({
      gatewayUrl: 'https://gateway.example',
      ptyModulePath: '/app/node_modules/@lydell/node-pty/lib/index.js',
      request,
    });
  });

  it('forwards serverUrl and accessToken on stdin when getServerAuth is provided', async () => {
    const stdin = new PassThrough();
    const child = Object.assign(new EventEmitter(), { stderr: new PassThrough(), stdin });
    const spawn = vi.fn().mockReturnValue(child);

    const written = new Promise<string>((resolve) => {
      let data = '';
      stdin.on('data', (chunk) => (data += chunk));
      stdin.on('end', () => resolve(data));
    });

    serveExecSession('https://gateway.example', request, {
      execPath: '/app/LobeHub',
      getServerAuth: async () => ({
        serverUrl: 'https://app.lobehub.com',
        token: 'user-oidc-token',
      }),
      spawn: spawn as never,
    });

    expect(JSON.parse(await written)).toEqual({
      accessToken: 'user-oidc-token',
      gatewayUrl: 'https://gateway.example',
      request,
      serverUrl: 'https://app.lobehub.com',
    });
  });

  it('never throws when the CLI cannot start', () => {
    const spawn = vi.fn(() => {
      throw new Error('ENOENT');
    });
    expect(() =>
      serveExecSession('https://gateway.example', request, { spawn: spawn as never }),
    ).not.toThrow();
  });
});
