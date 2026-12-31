import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import { ClientSession } from 'boxide';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket, { WebSocketServer } from 'ws';

import { execTokenCacheKeyFor, gatewayCacheKeyFor } from './cachedTarget';
import { AGENT_FILES_EXTENSION } from './execAgentFiles';
import { createDeviceRbepServer } from './execRelay';
import { ensureFastDeviceShim } from './fastDeviceShim';
import { FAST_FS_EXTENSION } from './fastFsProtocol';
import { prewarmPoolSession, RbepPoolHost, setPoolCache } from './rbepPool';

const execFileAsync = promisify(execFile);

const runShim = async (shimPath: string, args: string[], env: NodeJS.ProcessEnv) => {
  const { stdout } = await execFileAsync(process.execPath, [shimPath, ...args], {
    encoding: 'utf8',
    env,
  });
  return stdout;
};

const runShimResult = (
  shimPath: string,
  args: string[],
  env: NodeJS.ProcessEnv,
): Promise<{ code: number | null; stderr: string; stdout: string }> =>
  new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [shimPath, ...args], {
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });
    child.once('error', reject);
    child.once('close', (code) => resolve({ code, stderr, stdout }));
  });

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
    const execServer = createDeviceRbepServer({
      checkToken: (token) => Buffer.from(token).equals(expectedToken),
      enableFastFs: true,
      homeDir: remoteRoot,
      roots: [remoteRoot],
      termGraceMs: 500,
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
        extensions: [AGENT_FILES_EXTENSION, FAST_FS_EXTENSION],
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

    // 1. Fast read (file, directory, and PDF)
    const readOut = await runShim(info!.shimPath, ['device', 'read', 'hello.txt'], env);
    expect(readOut).toContain('hello world');

    fs.mkdirSync(path.join(remoteRoot, 'docs'));
    const pdfPayload = Buffer.from('%PDF-1.4\n%%EOF\n');
    fs.writeFileSync(path.join(remoteRoot, 'docs', 'guide.pdf'), pdfPayload);
    const dirOut = await runShim(info!.shimPath, ['device', 'read', 'docs'], env);
    expect(dirOut).toContain('guide.pdf');

    const pdfOut = await runShim(info!.shimPath, ['device', 'read', 'docs/guide.pdf'], env);
    expect(pdfOut).toMatch(
      /Document fetched from remote device \(\d+ bytes\): .*guide-[a-f0-9]+\.pdf/,
    );
    const fetchedPdfPath = pdfOut.trim().split(': ').at(-1)!;
    expect(fs.readFileSync(fetchedPdfPath)).toEqual(pdfPayload);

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

    // 6. Concurrent batch read across 18 distinct directories must complete in parallel.
    const manyPaths: string[] = [];
    for (let i = 0; i < 18; i += 1) {
      const subDir = path.join(remoteRoot, `dir-${i}`);
      fs.mkdirSync(subDir, { recursive: true });
      const filePath = path.join(subDir, `file-${i}.txt`);
      fs.writeFileSync(filePath, `payload-${i}\n`);
      manyPaths.push(filePath);
    }
    const manyOut = await runShim(info!.shimPath, ['device', 'read', ...manyPaths], env);
    for (let i = 0; i < 18; i += 1) {
      expect(manyOut).toContain(`payload-${i}`);
    }

    // 7. Large (>256 KiB) `device write --from <file>` uses contentFilePath fast path.
    const largeLocal = path.join(tmp, 'large-upload.txt');
    const largeText = 'Z'.repeat(300 * 1024) + '\n';
    fs.writeFileSync(largeLocal, largeText);
    const largeWriteOut = await runShim(
      info!.shimPath,
      ['device', 'write', 'large-remote.txt', '--from', largeLocal],
      env,
    );
    expect(largeWriteOut).toContain('Created');
    expect(fs.readFileSync(path.join(remoteRoot, 'large-remote.txt'), 'utf8')).toBe(largeText);

    // 8. Fast exec enforces explicit --timeout and env/agent default timeouts without falling back
    const explicitTimeout = await runShimResult(
      info!.shimPath,
      [
        'device',
        'exec',
        '--no-agent-files',
        '--timeout',
        '0.15',
        '--',
        process.execPath,
        '-e',
        'setInterval(() => {}, 1000)',
      ],
      env,
    );
    expect(explicitTimeout.code).toBe(124);
    expect(explicitTimeout.stderr).toContain('timed out after');
    expect(explicitTimeout.stdout).not.toContain('FALLBACK');

    const envTimeout = await runShimResult(
      info!.shimPath,
      [
        'device',
        'exec',
        '--no-agent-files',
        '--',
        process.execPath,
        '-e',
        'setInterval(() => {}, 1000)',
      ],
      {
        ...env,
        LOBEHUB_DEVICE_EXEC_TIMEOUT_SEC: '0.15',
        LOBEHUB_OPERATION_ID: 'op_fast_shim_test',
      },
    );
    expect(envTimeout.code).toBe(124);
    expect(envTimeout.stderr).toContain('timed out after');
    expect(envTimeout.stdout).not.toContain('FALLBACK');

    // Explicit --timeout 0 disables env/agent timeout and completes cleanly on the warm pool
    const disabledTimeout = await runShimResult(
      info!.shimPath,
      [
        'device',
        'exec',
        '--no-agent-files',
        '--timeout',
        '0',
        '--',
        process.execPath,
        '-e',
        'setTimeout(() => process.stdout.write("done-no-timeout"), 250)',
      ],
      {
        ...env,
        LOBEHUB_DEVICE_EXEC_TIMEOUT_SEC: '0.1',
        LOBEHUB_OPERATION_ID: 'op_fast_shim_test',
      },
    );
    expect(disabledTimeout.code).toBe(0);
    expect(disabledTimeout.stdout).toBe('done-no-timeout');

    // Pool session remained healthy across all timeout runs without reconnecting!
    expect(sessionOpens).toBe(1);

    // Invalid --timeout delegates to the full CLI for validation error formatting
    const invalidTimeout = await runShimResult(
      info!.shimPath,
      ['device', 'exec', '--timeout', '-1', '--', 'echo', 'hi'],
      env,
    );
    expect(invalidTimeout.code).not.toBe(0);
    expect(invalidTimeout.stderr).toContain('UNEXPECTED_FALLBACK');

    // A command that gets the run's saved credentials needs a ticket, which the full CLI asks for.
    const withCredentials = (device: string) =>
      runShimResult(info!.shimPath, ['device', 'exec', '--', 'echo', 'hi'], {
        ...env,
        LOBEHUB_HAND_CREDENTIAL_DEVICE: device,
      });
    expect((await withCredentials('another-device')).stdout).toBe('hi\n');
    const handDevice = JSON.parse(
      fs.readFileSync(
        path.join(
          cliHome,
          'device-sessions',
          fs.readdirSync(path.join(cliHome, 'device-sessions'))[0],
        ),
        'utf8',
      ),
    ).deviceId;
    expect((await withCredentials(handDevice)).stderr).toContain('UNEXPECTED_FALLBACK');
  });

  it('replays consumed stdin to fallback CLI when pool fails after reading stdin, and falls back for legacy pool hosts lacking rendered-agent-files', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fast-shim-stdin-'));
    tempDirs.push(tmp);
    const cliHome = path.join(tmp, 'cli-home');
    fs.mkdirSync(path.join(cliHome, 'device-sessions'), { recursive: true });

    const fakeCli = path.join(tmp, 'fake-cli.mjs');
    fs.writeFileSync(
      fakeCli,
      `const chunks = [];
for await (const c of process.stdin) chunks.push(c);
process.stdout.write('FALLBACK_ARGS=' + process.argv.slice(2).join(' ') + '|STDIN=' + Buffer.concat(chunks).toString('utf8'));
`,
    );

    // Fake legacy pool host (no capabilities field) that answers cache_get, then returns `stopping` on fs_write.
    const sockPath = path.join(tmp, 'legacy-pool.sock');
    const poolToken = 'legacy-tok';
    const gwKey = gatewayCacheKeyFor('https://api.lobehub.com');
    const server = net.createServer((socket) => {
      socket.setEncoding('utf8');
      let buf = '';
      socket.on('data', (chunk) => {
        buf += chunk;
        const nl = buf.indexOf('\n');
        if (nl === -1) return;
        const req = JSON.parse(buf.slice(0, nl));
        if (req.op === 'cache_get') {
          socket.end(JSON.stringify({ ok: true, result: { [gwKey]: 'https://gw.test' } }) + '\n');
        } else {
          socket.end(JSON.stringify({ code: 'stopping', error: 'stopping', ok: false }) + '\n');
        }
      });
    });
    await new Promise<void>((resolve) => server.listen(sockPath, resolve));
    cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())));

    // Legacy rbep-pool.json without `capabilities`
    fs.writeFileSync(
      path.join(cliHome, 'rbep-pool.json'),
      JSON.stringify({ endpoint: sockPath, pid: process.pid, token: poolToken, version: '0.1.0' }),
    );
    fs.writeFileSync(
      path.join(cliHome, 'device-sessions', 'tpc_legacy.json'),
      JSON.stringify({ deviceId: 'dev-1', updatedAt: new Date().toISOString() }),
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
      LOBEHUB_JWT: 'personal-jwt',
      LOBEHUB_SERVER: 'https://api.lobehub.com',
      LOBEHUB_TOPIC_ID: 'tpc_legacy',
    };

    // 1. Piped `device write` replays consumed stdin intact to fallback when pool returns `stopping`.
    const writeFallbackOut = await new Promise<string>((resolve, reject) => {
      const child = spawn(process.execPath, [info!.shimPath, 'device', 'write', 'target.txt'], {
        env,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      let out = '';
      child.stdout.on('data', (d) => {
        out += d.toString();
      });
      child.on('error', reject);
      child.on('close', (code) => {
        if (code === 0) resolve(out);
        else reject(new Error(`exit ${code}`));
      });
      child.stdin.end('PRESERVE ME');
    });
    expect(writeFallbackOut).toBe('FALLBACK_ARGS=device write target.txt|STDIN=PRESERVE ME');

    // 2. Legacy pool host without `rendered-agent-files` capability delegates `device exec` (when agent files enabled) to fallback CLI.
    const execFallbackOut = await new Promise<string>((resolve, reject) => {
      const child = spawn(process.execPath, [info!.shimPath, 'device', 'exec', '--', 'hostname'], {
        env,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      let out = '';
      child.stdout.on('data', (d) => {
        out += d.toString();
      });
      child.on('error', reject);
      child.on('close', (code) => {
        if (code === 0) resolve(out);
        else reject(new Error(`exit ${code}`));
      });
      child.stdin.end();
    });
    expect(execFallbackOut).toBe('FALLBACK_ARGS=device exec -- hostname|STDIN=');
  });
});
