import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import { ClientSession, createRootResolver, ExecutorServer } from 'boxide';
import { SignJWT } from 'jose';
import { afterEach, describe, expect, it, vi } from 'vitest';
import WebSocket, { WebSocketServer } from 'ws';

import { AGENT_FILES_EXTENSION } from '../execAgentFiles';
import { createDeviceRbepServer } from '../execRelay';
import { FAST_FS_EXTENSION } from '../fastFsProtocol';
import { RUN_CREDENTIALS_EXTENSION } from '../handCredentials';
import {
  buildPoolKey,
  getPoolStatus,
  isRbepPoolEnabled,
  pooledCopyRemoteFile,
  pooledEditRemoteFile,
  pooledReadRemoteFiles,
  pooledRemoteDeviceContext,
  pooledRunRemoteDeviceExec,
  pooledWriteRemoteFile,
  RbepPoolHost,
  requestPool,
  stopPoolHost,
} from './index';

const tmpDirs: string[] = [];
const cleanups: Array<() => Promise<void> | void> = [];

const mkTmpDir = (prefix: string) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
};

afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()!();
  }
  while (tmpDirs.length > 0) {
    fs.rmSync(tmpDirs.pop()!, { force: true, recursive: true });
  }
});

/**
 * Starts a local WebSocket server backed by a real `ExecutorServer` rooted at
 * `remoteRoot`, returning an `openSession` factory + open call counter + active
 * server-side sockets (so tests can simulate abrupt upstream disconnects).
 */
async function createTestRbepBackend(
  remoteRoot: string,
  options: {
    enableFastFs?: boolean;
    redeemCredentials?: (ticket: string) => Promise<Record<string, string> | undefined>;
  } = {},
) {
  const enableFastFs = options.enableFastFs ?? false;
  const sessionToken = 'ab'.repeat(16);
  const expectedToken = Buffer.from(sessionToken, 'hex');
  const serverSockets = new Set<WebSocket>();
  let openCount = 0;

  const execServer = enableFastFs
    ? createDeviceRbepServer({
        checkToken: (token) => Buffer.from(token).equals(expectedToken),
        enableFastFs: true,
        homeDir: remoteRoot,
        redeemCredentials: options.redeemCredentials,
        roots: [remoteRoot],
        termGraceMs: 500,
      })
    : new ExecutorServer({
        checkToken: (token) => Buffer.from(token).equals(expectedToken),
        exec: { termGraceMs: 500 },
        extensions: [AGENT_FILES_EXTENSION],
        fs: { resolveRoot: createRootResolver([remoteRoot]), resumeMs: 5000 },
        implementation: { name: 'test-device', version: '0.0.1' },
      });

  const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await new Promise<void>((resolve) => wss.once('listening', resolve));
  const port = (wss.address() as { port: number }).port;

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

  const openSession = async () => {
    openCount += 1;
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
      extensions: [AGENT_FILES_EXTENSION, FAST_FS_EXTENSION, RUN_CREDENTIALS_EXTENSION],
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
    ws.on('error', () => client.transportEnded());
    await client.connect();
    return { client, ws };
  };

  return {
    dropAllUpstream: () => {
      for (const s of Array.from(serverSockets)) s.terminate();
    },
    getOpenCount: () => openCount,
    openSession,
  };
}

const mintTestJwt = (sub: string, expSecondsFromNow = 300) =>
  new SignJWT({ sub })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime(Math.floor(Date.now() / 1000) + expSecondsFromNow)
    .sign(new TextEncoder().encode('test-secret'));

describe('buildPoolKey & isRbepPoolEnabled', () => {
  it('isolates different principals, devices, and workspaces while reusing rotated JWTs for the same sub', async () => {
    const jwtA1 = await mintTestJwt('user-a', 300);
    const jwtA2 = await mintTestJwt('user-a', 600);
    const jwtB = await mintTestJwt('user-b', 300);

    const k1 = buildPoolKey({
      deviceId: 'dev-1',
      gatewayUrl: 'https://gw.test',
      token: jwtA1,
      workspaceId: 'ws-1',
    });
    const k2 = buildPoolKey({
      deviceId: 'dev-1',
      gatewayUrl: 'https://gw.test',
      token: jwtA2,
      workspaceId: 'ws-1',
    });
    const kOtherUser = buildPoolKey({
      deviceId: 'dev-1',
      gatewayUrl: 'https://gw.test',
      token: jwtB,
      workspaceId: 'ws-1',
    });
    const kOtherDevice = buildPoolKey({
      deviceId: 'dev-2',
      gatewayUrl: 'https://gw.test',
      token: jwtA1,
      workspaceId: 'ws-1',
    });
    const kPersonal = buildPoolKey({
      deviceId: 'dev-1',
      gatewayUrl: 'https://gw.test',
      token: jwtA1,
    });

    expect(k1.key).toBe(k2.key);
    expect(k1.key).not.toBe(kOtherUser.key);
    expect(k1.key).not.toBe(kOtherDevice.key);
    expect(k1.key).not.toBe(kPersonal.key);
  });

  it('respects LOBEHUB_DEVICE_POOL opt-out flags', () => {
    expect(isRbepPoolEnabled({})).toBe(true);
    expect(isRbepPoolEnabled({ LOBEHUB_DEVICE_POOL: '1' })).toBe(true);
    expect(isRbepPoolEnabled({ LOBEHUB_DEVICE_POOL: '0' })).toBe(false);
    expect(isRbepPoolEnabled({ LOBEHUB_DEVICE_POOL: 'false' })).toBe(false);
    expect(isRbepPoolEnabled({ LOBEHUB_DEVICE_POOL: 'off' })).toBe(false);
  });
});

describe('RbepPoolHost end-to-end', () => {
  it('reuses one warm RBEP session across read, edit, write, cp, and exec', async () => {
    const home = mkTmpDir('lh-pool-home-');
    const remoteRoot = mkTmpDir('lh-pool-remote-');
    const localDir = mkTmpDir('lh-pool-local-');
    fs.writeFileSync(path.join(remoteRoot, 'hello.txt'), 'alpha\nbeta\n', 'utf8');

    const backend = await createTestRbepBackend(remoteRoot);
    const host = new RbepPoolHost({
      home,
      idleExitMs: 60_000,
      keepaliveMs: 0,
      openSession: backend.openSession,
      sessionIdleMs: 60_000,
      version: '0.0.1-test',
    });
    expect(await host.start()).toBe(true);
    cleanups.push(() => host.stop());

    const ctx = {
      cwd: remoteRoot,
      deviceId: 'dev-mac',
      gatewayUrl: 'https://gw.test',
      poolOptions: { home },
      token: 'opaque-personal-token',
    };

    // 1. Read
    const readRes = await pooledReadRemoteFiles(ctx, ['hello.txt']);
    expect(readRes).toHaveLength(1);
    expect(readRes[0]?.kind).toBe('text');
    expect(readRes[0]?.content).toContain('alpha');

    // 2. Edit (reuses same session)
    const editRes = await pooledEditRemoteFile(ctx, 'hello.txt', {
      newString: 'BETA',
      oldString: 'beta',
    });
    expect(editRes.diff).toContain('-beta');
    expect(editRes.diff).toContain('+BETA');

    // 3. Write (reuses same session)
    const writeRes = await pooledWriteRemoteFile(ctx, 'nested/new.txt', {
      content: 'created via pool\n',
    });
    expect(writeRes.created).toBe(true);
    expect(fs.readFileSync(path.join(remoteRoot, 'nested/new.txt'), 'utf8')).toBe(
      'created via pool\n',
    );

    // 4. Copy remote -> local (reuses same session)
    const localOut = path.join(localDir, 'pulled.txt');
    const cpRes = await pooledCopyRemoteFile(ctx, 'remote:nested/new.txt', localOut);
    expect(cpRes.bytes).toBeGreaterThan(0);
    expect(fs.readFileSync(localOut, 'utf8')).toBe('created via pool\n');

    // 5. Exec on the exact same warm session
    const chunks: string[] = [];
    const writeSpy = vi.spyOn(process.stdout, 'write').mockImplementation(((
      chunk: string | Uint8Array,
    ) => {
      chunks.push(Buffer.from(chunk).toString('utf8'));
      return true;
    }) as never);
    try {
      const code = await pooledRunRemoteDeviceExec({
        argv: [process.execPath, '-e', 'process.stdout.write("pooled-exec-ok")'],
        cwd: remoteRoot,
        deviceId: ctx.deviceId,
        gatewayUrl: ctx.gatewayUrl,
        poolOptions: { home },
        token: ctx.token,
        tty: false,
      });
      expect(code).toBe(0);
      expect(chunks.join('')).toBe('pooled-exec-ok');
    } finally {
      writeSpy.mockRestore();
    }

    // All 5 operations shared ONE single RBEP handshake!
    expect(backend.getOpenCount()).toBe(1);

    // 6. Timeout terminates a hung remote command with exit 124 while keeping the pooled session healthy
    const stderrChunks: string[] = [];
    const errSpy = vi.spyOn(process.stderr, 'write').mockImplementation(((
      chunk: string | Uint8Array,
    ) => {
      stderrChunks.push(Buffer.from(chunk).toString('utf8'));
      return true;
    }) as never);
    try {
      const timedOutCode = await pooledRunRemoteDeviceExec({
        agentFiles: false,
        argv: [process.execPath, '-e', 'setInterval(() => {}, 1000)'],
        cwd: remoteRoot,
        deviceId: ctx.deviceId,
        gatewayUrl: ctx.gatewayUrl,
        poolOptions: { home },
        timeoutMs: 150,
        token: ctx.token,
        tty: false,
      });
      expect(timedOutCode).toBe(124);
      expect(stderrChunks.join('')).toContain('timed out after');
    } finally {
      errSpy.mockRestore();
    }

    // Pooled session is still reusable without reconnecting!
    const followUp = await pooledReadRemoteFiles(ctx, ['nested/new.txt']);
    expect(followUp[0]?.content).toContain('created via pool');
    expect(backend.getOpenCount()).toBe(1);

    const status = await getPoolStatus({ home });
    expect(status?.sessions).toHaveLength(1);
    expect(status?.sessions[0]?.deviceId).toBe('dev-mac');
    expect(status?.sessions[0]?.activeOps).toBe(0);
  });

  it('gives the saved credentials to the one command that carries a ticket, on the warm session', async () => {
    const home = mkTmpDir('lh-pool-home-');
    const remoteRoot = mkTmpDir('lh-pool-remote-');
    const tickets: string[] = [];
    const backend = await createTestRbepBackend(remoteRoot, {
      enableFastFs: true,
      redeemCredentials: async (ticket) => {
        tickets.push(ticket);
        return { HAND_ONLY_KEY: 'synthetic-value' };
      },
    });
    const host = new RbepPoolHost({
      home,
      idleExitMs: 60_000,
      keepaliveMs: 0,
      openSession: backend.openSession,
      sessionIdleMs: 60_000,
      version: '0.0.1-test',
    });
    expect(await host.start()).toBe(true);
    cleanups.push(() => host.stop());

    const run = async (credentialTicket?: string) => {
      const chunks: Buffer[] = [];
      const writeSpy = vi.spyOn(process.stdout, 'write').mockImplementation(((
        chunk: string | Uint8Array,
      ) => {
        chunks.push(Buffer.from(chunk));
        return true;
      }) as never);
      try {
        const code = await pooledRunRemoteDeviceExec({
          argv: [
            process.execPath,
            '-e',
            'process.stdout.write(String((process.env.HAND_ONLY_KEY ?? "").length))',
          ],
          credentialTicket,
          cwd: remoteRoot,
          deviceId: 'dev-cloud',
          gatewayUrl: 'https://gw.test',
          poolOptions: { home },
          token: 'opaque-personal-token',
          tty: false,
        });
        expect(code).toBe(0);
        return Buffer.concat(chunks).toString('utf8');
      } finally {
        writeSpy.mockRestore();
      }
    };

    expect(await run('ticket-1')).toBe(String('synthetic-value'.length));
    expect(await run()).toBe('0');
    expect(tickets).toEqual(['ticket-1']);
    expect(backend.getOpenCount()).toBe(1);
  });

  it('coalesces concurrent cold requests into one handshake', async () => {
    const home = mkTmpDir('lh-pool-coalesce-');
    const remoteRoot = mkTmpDir('lh-pool-remote-');
    fs.writeFileSync(path.join(remoteRoot, 'a.txt'), 'a\n', 'utf8');
    fs.writeFileSync(path.join(remoteRoot, 'b.txt'), 'b\n', 'utf8');
    fs.writeFileSync(path.join(remoteRoot, 'c.txt'), 'c\n', 'utf8');

    const backend = await createTestRbepBackend(remoteRoot);
    const host = new RbepPoolHost({
      home,
      idleExitMs: 60_000,
      keepaliveMs: 0,
      openSession: async () => {
        await delay(40);
        return backend.openSession();
      },
      sessionIdleMs: 60_000,
      version: '0.0.1-test',
    });
    expect(await host.start()).toBe(true);
    cleanups.push(() => host.stop());

    const ctx = {
      cwd: remoteRoot,
      deviceId: 'dev-coalesce',
      gatewayUrl: 'https://gw.test',
      poolOptions: { home },
      token: 'tok-1',
    };

    const [r1, r2, r3] = await Promise.all([
      pooledReadRemoteFiles(ctx, ['a.txt']),
      pooledReadRemoteFiles(ctx, ['b.txt']),
      pooledReadRemoteFiles(ctx, ['c.txt']),
    ]);

    expect(r1[0]?.content).toContain('a');
    expect(r2[0]?.content).toContain('b');
    expect(r3[0]?.content).toContain('c');
    expect(backend.getOpenCount()).toBe(1);
  });

  it('transparently reconnects when an idle upstream session drops', async () => {
    const home = mkTmpDir('lh-pool-stale-');
    const remoteRoot = mkTmpDir('lh-pool-remote-');
    fs.writeFileSync(path.join(remoteRoot, 'file.txt'), 'still here\n', 'utf8');

    const backend = await createTestRbepBackend(remoteRoot);
    const host = new RbepPoolHost({
      home,
      idleExitMs: 60_000,
      keepaliveMs: 0,
      openSession: backend.openSession,
      sessionIdleMs: 60_000,
      version: '0.0.1-test',
    });
    expect(await host.start()).toBe(true);
    cleanups.push(() => host.stop());

    const ctx = {
      cwd: remoteRoot,
      deviceId: 'dev-drop',
      gatewayUrl: 'https://gw.test',
      poolOptions: { home },
      token: 'tok-drop',
    };

    await pooledReadRemoteFiles(ctx, ['file.txt']);
    expect(backend.getOpenCount()).toBe(1);

    // Abruptly terminate the upstream WebSocket while idle.
    backend.dropAllUpstream();
    await delay(50);

    // Next call transparently reconnects and succeeds.
    const res = await pooledReadRemoteFiles(ctx, ['file.txt']);
    expect(res[0]?.content).toContain('still here');
    expect(backend.getOpenCount()).toBe(2);
  });

  it('evicts idle sessions and shuts down cleanly on stopPoolHost', async () => {
    const home = mkTmpDir('lh-pool-idle-');
    const remoteRoot = mkTmpDir('lh-pool-remote-');
    fs.writeFileSync(path.join(remoteRoot, 'x.txt'), 'x\n', 'utf8');

    const backend = await createTestRbepBackend(remoteRoot);
    let idled = false;
    const host = new RbepPoolHost({
      home,
      idleExitMs: 80,
      keepaliveMs: 0,
      onIdle: () => {
        idled = true;
      },
      openSession: backend.openSession,
      sessionIdleMs: 80,
      version: '0.0.1-test',
    });
    expect(await host.start()).toBe(true);
    cleanups.push(() => host.stop());

    const ctx = {
      cwd: remoteRoot,
      deviceId: 'dev-idle',
      gatewayUrl: 'https://gw.test',
      poolOptions: { home },
      token: 'tok-idle',
    };

    await pooledReadRemoteFiles(ctx, ['x.txt']);
    expect(host.sessions.size).toBe(1);

    // Wait for session idle eviction + host idle exit.
    await delay(260);
    expect(host.sessions.size).toBe(0);
    expect(idled).toBe(true);
    expect(await getPoolStatus({ home })).toBeNull();
  });

  it('supports explicit stopPoolHost and rejects unauthorized tokens', async () => {
    const home = mkTmpDir('lh-pool-stop-');
    const host = new RbepPoolHost({
      home,
      idleExitMs: 60_000,
      keepaliveMs: 0,
      version: '0.0.1-test',
    });
    expect(await host.start()).toBe(true);
    cleanups.push(() => host.stop());

    expect(await requestPool({ op: 'ping' }, { home })).toMatchObject({ ok: true });
    expect(await stopPoolHost({ home })).toBe(true);
    await delay(50);
    expect(await getPoolStatus({ home })).toBeNull();
  });

  it('consolidates ro/rw mounts into one writable mount on legacy Hands so read -> edit incurs 1 FsMount', async () => {
    const home = mkTmpDir('lh-pool-mount-consolidation-');
    const remoteRoot = mkTmpDir('lh-pool-mount-remote-');
    fs.writeFileSync(path.join(remoteRoot, 'sample.ts'), 'const v = 1;\n', 'utf8');

    const backend = await createTestRbepBackend(remoteRoot, { enableFastFs: false });
    let openFsCalls = 0;
    const host = new RbepPoolHost({
      home,
      idleExitMs: 60_000,
      keepaliveMs: 0,
      openSession: async () => {
        const opened = await backend.openSession();
        const origOpenFs = opened.client.openFs.bind(opened.client);
        opened.client.openFs = ((...args: Parameters<typeof origOpenFs>) => {
          openFsCalls += 1;
          return origOpenFs(...args);
        }) as typeof opened.client.openFs;
        return opened;
      },
      sessionIdleMs: 60_000,
      version: '0.0.1-test',
    });
    expect(await host.start()).toBe(true);
    cleanups.push(() => host.stop());

    const ctx = {
      cwd: remoteRoot,
      deviceId: 'dev-legacy',
      gatewayUrl: 'https://gw.test',
      poolOptions: { home },
      token: 'tok-mount',
    };

    // Read opens a single writable mount (`rw\0<remoteRoot>`) when `fs.write` is supported.
    const [readItem] = await pooledReadRemoteFiles(ctx, ['sample.ts']);
    expect(readItem?.content).toContain('const v = 1;');
    expect(openFsCalls).toBe(1);

    // Subsequent edit in the same directory reuses the exact same mount without a second FsMount!
    const editRes = await pooledEditRemoteFile(ctx, 'sample.ts', {
      newString: 'const v = 2;',
      oldString: 'const v = 1;',
    });
    expect(editRes.replacements).toBe(1);
    expect(openFsCalls).toBe(1);
  });

  it('supports 1-RTT fast-fs read/write/edit/context and contentFilePath uploads through RbepPoolHost', async () => {
    const home = mkTmpDir('lh-pool-fastfs-');
    const remoteRoot = fs.realpathSync(mkTmpDir('lh-pool-fastfs-remote-'));
    const localTmp = mkTmpDir('lh-pool-fastfs-local-');
    fs.mkdirSync(path.join(remoteRoot, '.git'));
    fs.writeFileSync(path.join(remoteRoot, 'AGENTS.md'), '# Fast Context\n');
    fs.writeFileSync(path.join(remoteRoot, 'app.ts'), 'const x = 1;\n');

    const backend = await createTestRbepBackend(remoteRoot, { enableFastFs: true });
    const host = new RbepPoolHost({
      home,
      idleExitMs: 60_000,
      keepaliveMs: 0,
      openSession: backend.openSession,
      sessionIdleMs: 60_000,
      version: '0.0.1-test',
    });
    expect(await host.start()).toBe(true);
    cleanups.push(() => host.stop());

    const ctx = {
      cwd: remoteRoot,
      deviceId: 'dev-fast',
      gatewayUrl: 'https://gw.test',
      poolOptions: { home },
      token: 'tok-fast',
    };

    const ctxRes = await pooledRemoteDeviceContext({
      deviceId: ctx.deviceId,
      gatewayUrl: ctx.gatewayUrl,
      path: remoteRoot,
      poolOptions: { home },
      token: ctx.token,
    });
    expect(ctxRes.instructions[0]?.content).toContain('Fast Context');

    // Large (>256 KiB) write via contentFilePath bypasses JSON+base64 over the pool socket.
    const bigFile = path.join(localTmp, 'big.txt');
    const bigContent = 'A'.repeat(400 * 1024);
    fs.writeFileSync(bigFile, bigContent);
    const writeRes = await requestPool<{ bytes: number; created: boolean }>(
      {
        contentFilePath: bigFile,
        cwd: remoteRoot,
        op: 'fs_write',
        path: 'big-remote.txt',
        target: {
          deviceId: ctx.deviceId,
          gatewayUrl: ctx.gatewayUrl,
          token: ctx.token,
        },
      },
      { home },
    );
    expect(writeRes).toMatchObject({ bytes: 400 * 1024, created: true });
    expect(fs.readFileSync(path.join(remoteRoot, 'big-remote.txt'), 'utf8')).toBe(bigContent);
    expect(backend.getOpenCount()).toBe(1);
  });
});
