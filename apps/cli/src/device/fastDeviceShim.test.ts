import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import { ClientSession, createRootResolver, ExecutorServer } from 'boxide';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket, { WebSocketServer } from 'ws';

import { execTokenCacheKeyFor, gatewayCacheKeyFor } from './cachedTarget';
import { AGENT_FILES_EXTENSION } from './execAgentFiles';
import { ensureFastDeviceShim } from './fastDeviceShim';
import { prewarmPoolSession, RbepPoolHost, setPoolCache } from './rbepPool';

const execFileAsync = promisify(execFile);

const runShim = async (shimPath: string, args: string[], env: NodeJS.ProcessEnv) => {
  const { stdout } = await execFileAsync(process.execPath, [shimPath, ...args], {
    encoding: 'utf8',
    env,
  });
  return stdout;
};

describe('fastDeviceShim', () => {
  const tempDirs: string[] = [];
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()!();
    }
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { force: true, recursive: true });
    }
  });

  it('falls back transparently to the real CLI entry for non-device commands and cache misses', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fast-shim-fallback-'));
    tempDirs.push(tmp);
    const cliHome = path.join(tmp, 'cli-home');
    const fakeCli = path.join(tmp, 'fake-cli.mjs');
    fs.writeFileSync(
      fakeCli,
      `process.stdout.write('FALLBACK:' + process.argv.slice(2).join(' ') + '\\n');\n`,
    );

    const info = ensureFastDeviceShim({
      cliEntry: fakeCli,
      execPath: process.execPath,
      home: cliHome,
      platform: 'linux',
    });
    expect(info).toBeDefined();

    const env = {
      ...process.env,
      LOBEHUB_CLI_HOME: path.relative(os.homedir(), cliHome),
      LOBEHUB_JWT: 'fake-jwt',
      LOBEHUB_SERVER: 'https://api.lobehub.com',
    };

    // 1. Non-device command delegates to real CLI.
    const out1 = await runShim(info!.shimPath, ['whoami', '--json'], env);
    expect(out1.trim()).toBe('FALLBACK:whoami --json');

    // 2. Device command when no pool host is running delegates to real CLI.
    const out2 = await runShim(info!.shimPath, ['device', 'read', 'a.txt'], env);
    expect(out2.trim()).toBe('FALLBACK:device read a.txt');
  });

  it('executes device read/write/edit/cp/exec end-to-end against a real prewarmed RbepPoolHost without invoking fallback', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fast-shim-warm-'));
    tempDirs.push(tmp);
    const cliHome = path.join(tmp, 'cli-home');
    const remoteRoot = fs.realpathSync(fs.mkdtempSync(path.join(tmp, 'remote-root-')));
    fs.mkdirSync(path.join(cliHome, 'device-sessions'), { recursive: true });
    fs.writeFileSync(path.join(remoteRoot, 'hello.txt'), 'hello world\n');

    // Fallback CLI fails loudly if accidentally invoked on the warm hot path.
    const fakeCli = path.join(tmp, 'fake-cli.mjs');
    fs.writeFileSync(
      fakeCli,
      `process.stderr.write('UNEXPECTED_FALLBACK\\n'); process.exit(99);\n`,
    );

    const expectedToken = Buffer.from('ab'.repeat(16), 'hex');
    const execServer = new ExecutorServer({
      checkToken: (token) => Buffer.from(token).equals(expectedToken),
      exec: { termGraceMs: 500 },
      extensions: [AGENT_FILES_EXTENSION],
      fs: { resolveRoot: createRootResolver([remoteRoot]), resumeMs: 5000 },
      implementation: { name: 'test-device', version: '0.0.1' },
    });
    const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    await new Promise<void>((resolve) => wss.once('listening', resolve));
    const port = (wss.address() as { port: number }).port;
    const serverSockets = new Set<WebSocket>();
    wss.on('connection', (serverWs) => {
      serverSockets.add(serverWs);
      const session = execServer.session({
        end: () => {
          if (serverWs.readyState === WebSocket.OPEN) serverWs.close(1000);
        },
        write: (bytes) => {
          if (serverWs.readyState === WebSocket.OPEN) serverWs.send(bytes, { binary: true });
        },
      });
      serverWs.on('message', (data) => {
        const buf = Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer);
        session.message(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength));
      });
      serverWs.on('close', () => {
        serverSockets.delete(serverWs);
        session.transportEnded();
      });
    });
    cleanups.push(async () => {
      for (const s of serverSockets) s.terminate();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
    });

    let sessionOpens = 0;
    const openSession = async () => {
      sessionOpens += 1;
      const ws = new WebSocket(`ws://127.0.0.1:${port}`);
      ws.binaryType = 'nodebuffer';
      await new Promise<void>((resolve, reject) => {
        ws.once('open', () => resolve());
        ws.once('error', reject);
      });
      const client = new ClientSession({
        capabilities: [
          'exec',
          'exec.pty',
          'exec.pgroup',
          'exec.signals.posix',
          'fs',
          'fs.write',
          'fs.resume',
        ],
        end: () => {
          if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
            ws.close(1000);
          }
        },
        extensions: [AGENT_FILES_EXTENSION],
        implementation: { name: 'test-client', version: '0.0.1' },
        token: expectedToken,
        write: (bytes) => {
          if (ws.readyState === WebSocket.OPEN) ws.send(bytes, { binary: true });
        },
      });
      ws.on('message', (data) => {
        const buf = Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer);
        client.message(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength));
      });
      ws.on('close', () => client.transportEnded());
      await client.connect();
      return { client, ws };
    };

    const host = new RbepPoolHost({
      home: cliHome,
      keepaliveMs: 0,
      openSession,
      version: '0.1.69-test',
    });
    expect(await host.start()).toBe(true);
    cleanups.push(() => host.stop());

    const auth = { serverUrl: 'https://api.lobehub.com', token: 'user-jwt' };
    await setPoolCache(
      [
        { key: gatewayCacheKeyFor(auth.serverUrl), ttlMs: 60_000, value: 'https://gw.test' },
        {
          key: execTokenCacheKeyFor({ auth, deviceId: 'dev-1', workspaceId: 'ws_1' }),
          ttlMs: 60_000,
          value: 'cached-exec-token',
        },
      ],
      { home: cliHome },
    );

    // Prewarm opens the single RBEP session before the first CLI invocation.
    const warmed = await prewarmPoolSession({
      deviceId: 'dev-1',
      gatewayUrl: 'https://gw.test',
      poolOptions: { home: cliHome },
      token: 'cached-exec-token',
      workspaceId: 'ws_1',
    });
    expect(warmed).toBe(true);
    expect(sessionOpens).toBe(1);

    fs.writeFileSync(
      path.join(cliHome, 'device-sessions', 'tpc_fast.json'),
      JSON.stringify({
        cwd: remoteRoot,
        deviceId: 'dev-1',
        updatedAt: new Date().toISOString(),
        workspaceId: 'ws_1',
      }),
    );

    const info = ensureFastDeviceShim({
      cliEntry: fakeCli,
      execPath: process.execPath,
      home: cliHome,
      platform: 'linux',
    });
    expect(info).toBeDefined();

    const env = {
      ...process.env,
      LOBEHUB_CLI_HOME: path.relative(os.homedir(), cliHome),
      LOBEHUB_JWT: auth.token,
      LOBEHUB_SERVER: auth.serverUrl,
      LOBEHUB_TOPIC_ID: 'tpc_fast',
    };

    // 1. Fast read
    const readOut = await runShim(info!.shimPath, ['device', 'read', 'hello.txt'], env);
    expect(readOut).toContain('hello world');

    // 2. Fast write
    const writeOut = await runShim(
      info!.shimPath,
      ['device', 'write', 'new.txt', '--content', 'abc\n'],
      env,
    );
    expect(writeOut).toContain('Created');
    expect(fs.readFileSync(path.join(remoteRoot, 'new.txt'), 'utf8')).toBe('abc\n');

    // 3. Fast edit
    const editOut = await runShim(
      info!.shimPath,
      ['device', 'edit', 'new.txt', '--old', 'abc', '--new', 'xyz'],
      env,
    );
    expect(editOut).toContain('-abc');
    expect(editOut).toContain('+xyz');
    expect(fs.readFileSync(path.join(remoteRoot, 'new.txt'), 'utf8')).toBe('xyz\n');

    // 4. Fast cp
    const localDst = path.join(tmp, 'copied.txt');
    const cpOut = await runShim(info!.shimPath, ['device', 'cp', 'remote:new.txt', localDst], env);
    expect(cpOut).toContain('Copied');
    expect(fs.readFileSync(localDst, 'utf8')).toBe('xyz\n');

    // 5. Fast exec with shell auto-wrapping
    const execOut = await runShim(
      info!.shimPath,
      ['device', 'exec', '--no-agent-files', '--', 'echo hi && echo ok'],
      env,
    );
    expect(execOut.trim()).toBe('hi\nok');

    // All 5 real RBEP commands reused the single prewarmed session without invoking fallback!
    expect(sessionOpens).toBe(1);
  });
});
