import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { ClientSession, StatusCode } from 'boxide';
import { afterEach, describe, expect, it } from 'vitest';

import { AGENT_FILES_EXTENSION } from './execAgentFiles';
import { createDeviceRbepServer } from './execRelay';
import { FAST_FS_STDIN_CHUNK_BYTES, fastReadRemoteFile, supportsFastFs } from './fastFsClient';
import { encodeFastFsJson, FAST_FS_EXTENSION } from './fastFsProtocol';
import { readRemoteAgentFilesViaFs } from './remoteContextFs';
import { copyRemoteFile, editRemoteFile, readRemoteFiles, writeRemoteFile } from './remoteFsOps';

const tmpDirs: string[] = [];

const mkTmpDir = (prefix: string) => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  tmpDirs.push(dir);
  return dir;
};

afterEach(() => {
  while (tmpDirs.length > 0) {
    fs.rmSync(tmpDirs.pop()!, { force: true, recursive: true });
  }
});

/**
 * Wires a real `ClientSession` <-> `ServerSession` pair over an in-memory link
 * with configurable one-way latency (`oneWayDelayMs`) and counts exact network
 * round trips (each server→client delivery burst after a client→server send).
 */
async function createWiredPair(options: {
  enableFastFs?: boolean;
  homeDir?: string;
  oneWayDelayMs?: number;
  roots: string[];
}) {
  const token = Buffer.from('cd'.repeat(16), 'hex');
  const server = createDeviceRbepServer({
    checkToken: (t) => Buffer.from(t).equals(token),
    enableFastFs: options.enableFastFs,
    homeDir: options.homeDir,
    roots: options.roots,
  });

  const delayMs = options.oneWayDelayMs ?? 0;
  let roundTrips = 0;
  let clientMessages = 0;
  let serverMessages = 0;
  let awaitingServerReply = false;
  const deliver = (fn: () => void) => {
    if (delayMs > 0) {
      setTimeout(fn, delayMs);
    } else {
      queueMicrotask(fn);
    }
  };

  const peer: { client?: ClientSession } = {};
  const serverSession = server.session({
    end: () => deliver(() => peer.client?.transportEnded()),
    write: (bytes) => {
      serverMessages += 1;
      if (awaitingServerReply) {
        roundTrips += 1;
        awaitingServerReply = false;
      }
      const copy = new Uint8Array(bytes);
      deliver(() => peer.client?.message(copy));
    },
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
    end: () => deliver(() => serverSession.transportEnded()),
    extensions: [AGENT_FILES_EXTENSION, FAST_FS_EXTENSION],
    implementation: { name: 'test-client', version: '0.0.1' },
    token,
    write: (bytes) => {
      clientMessages += 1;
      awaitingServerReply = true;
      const copy = new Uint8Array(bytes);
      deliver(() => serverSession.message(copy));
    },
  });
  peer.client = client;

  await client.connect();

  return {
    client,
    close: () => client.close(StatusCode.OK, 'done'),
    resetCounters: () => {
      roundTrips = 0;
      clientMessages = 0;
      serverMessages = 0;
      awaitingServerReply = false;
    },
    stats: () => ({ clientMessages, roundTrips, serverMessages }),
  };
}

describe('lobehub.fs-ops-v1 compound RBEP RPCs', () => {
  it('completes read, batch read, write, append, edit, cp, and context in exactly 1 RTT each', async () => {
    const root = mkTmpDir('lh-fast-fs-rtt-');
    const localTmp = mkTmpDir('lh-fast-fs-local-');
    fs.writeFileSync(path.join(root, 'a.ts'), 'export const a = 1;\nexport const b = 2;\n');
    fs.writeFileSync(path.join(root, 'b.ts'), 'export const c = 3;\n');
    fs.writeFileSync(path.join(root, 'AGENTS.md'), '# Project Rules\nBe concise.\n');
    fs.mkdirSync(path.join(root, '.git'));
    fs.mkdirSync(path.join(root, 'sub'));

    // Use a 15ms one-way delay (30ms RTT) so coalesced frames vs multi-RTT turns
    // are unmistakably distinguished by the RTT counter.
    const pair = await createWiredPair({ homeDir: root, oneWayDelayMs: 15, roots: [root] });
    try {
      expect(supportsFastFs(pair.client)).toBe(true);

      // 1. Single read -> 1 RTT
      pair.resetCounters();
      const [single] = await readRemoteFiles(pair.client, ['a.ts'], {
        cwd: root,
        deviceId: 'dev-1',
      });
      expect(single).toMatchObject({ kind: 'text', totalLines: 2, truncated: false });
      expect(single?.content).toContain('1| export const a = 1;');
      expect(pair.stats().roundTrips).toBe(1);

      // 2. Multi-file batch read -> 1 RTT wall-clock
      pair.resetCounters();
      const batch = await readRemoteFiles(pair.client, ['a.ts', 'b.ts'], {
        cwd: root,
        deviceId: 'dev-1',
      });
      expect(batch).toHaveLength(2);
      expect(batch[0]?.kind).toBe('text');
      expect(batch[1]?.kind).toBe('text');
      expect(pair.stats().roundTrips).toBe(1);

      // 3. Write with nested mkdir -> 1 RTT
      pair.resetCounters();
      const written = await writeRemoteFile(pair.client, 'nested/deep/hello.txt', {
        content: 'line1\n',
        cwd: root,
      });
      expect(written).toMatchObject({ appended: false, bytes: 6, created: true, lines: 1 });
      expect(pair.stats().roundTrips).toBe(1);

      // 4. Append -> 1 RTT (native O_APPEND, no remote read-back)
      pair.resetCounters();
      const appended = await writeRemoteFile(pair.client, 'nested/deep/hello.txt', {
        append: true,
        content: 'line2\n',
        cwd: root,
      });
      expect(appended).toMatchObject({ appended: true, bytes: 12, created: false, lines: 1 });
      expect(fs.readFileSync(path.join(root, 'nested/deep/hello.txt'), 'utf8')).toBe(
        'line1\nline2\n',
      );
      expect(pair.stats().roundTrips).toBe(1);

      // 5. Atomic edit -> 1 RTT
      pair.resetCounters();
      const edited = await editRemoteFile(pair.client, 'a.ts', {
        cwd: root,
        newString: 'export const a = 42;',
        oldString: 'export const a = 1;',
      });
      expect(edited.replacements).toBe(1);
      expect(edited.diff).toContain('-export const a = 1;');
      expect(edited.diff).toContain('+export const a = 42;');
      expect(fs.readFileSync(path.join(root, 'a.ts'), 'utf8')).toBe(
        'export const a = 42;\nexport const b = 2;\n',
      );
      expect(pair.stats().roundTrips).toBe(1);

      // 6. Copy download -> 1 RTT
      pair.resetCounters();
      const localOut = path.join(localTmp, 'downloaded.ts');
      const dl = await copyRemoteFile(pair.client, 'remote:a.ts', localOut, { cwd: root });
      expect(dl.direction).toBe('download');
      expect(fs.readFileSync(localOut, 'utf8')).toBe('export const a = 42;\nexport const b = 2;\n');
      expect(pair.stats().roundTrips).toBe(1);

      // 7. Remote context scan -> 1 RTT
      pair.resetCounters();
      const ctx = await readRemoteAgentFilesViaFs(pair.client, path.join(root, 'sub'));
      expect(ctx.dirs).toEqual([path.join(root, 'sub'), root]);
      expect(ctx.instructions).toHaveLength(1);
      expect(ctx.instructions[0]?.content).toContain('Be concise.');
      expect(pair.stats().roundTrips).toBe(1);
    } finally {
      pair.close();
    }
  });

  it('streams payloads > 2 MiB cleanly across RBEP credit windows with byte-exact integrity', async () => {
    const root = mkTmpDir('lh-fast-fs-large-');
    const localTmp = mkTmpDir('lh-fast-fs-large-local-');
    const payload = Buffer.alloc(2.5 * 1024 * 1024);
    for (let i = 0; i < payload.length; i += 1) {
      payload[i] = (i * 31 + 17) & 0xff;
    }
    const expectedHash = createHash('sha256').update(payload).digest('hex');

    const pair = await createWiredPair({ homeDir: root, roots: [root] });
    try {
      const writeRes = await writeRemoteFile(pair.client, 'big.bin', {
        content: payload,
        cwd: root,
      });
      expect(writeRes.bytes).toBe(payload.byteLength);
      expect(writeRes.created).toBe(true);

      const outPath = path.join(localTmp, 'big-out.bin');
      const cpRes = await copyRemoteFile(pair.client, 'remote:big.bin', outPath, { cwd: root });
      expect(cpRes.bytes).toBe(payload.byteLength);
      const actualHash = createHash('sha256').update(fs.readFileSync(outPath)).digest('hex');
      expect(actualHash).toBe(expectedHash);

      // Reading a binary file via `readRemoteFiles` short-circuits without transferring body.
      const [binItem] = await readRemoteFiles(pair.client, ['big.bin'], {
        cwd: root,
        deviceId: 'dev-1',
      });
      expect(binItem?.kind).toBe('binary');
    } finally {
      pair.close();
    }
  });

  it('streams >16 MiB payloads cleanly with chunked RBEP stdin frames (<= 512 KiB per frame)', async () => {
    const root = mkTmpDir('lh-fast-fs-18m-');
    const localTmp = mkTmpDir('lh-fast-fs-18m-local-');
    const size = 18 * 1024 * 1024;
    const payload = Buffer.allocUnsafe(size);
    for (let i = 0; i < size; i += 4096) {
      payload[i] = (i >>> 12) & 0xff;
      payload[i + 1] = ((i >>> 12) * 7 + 3) & 0xff;
    }
    const expectedHash = createHash('sha256').update(payload).digest('hex');

    const pair = await createWiredPair({ homeDir: root, roots: [root] });
    const origOpenExec = pair.client.openExec.bind(pair.client);
    const stdinFrameSizes: number[] = [];
    pair.client.openExec = ((...args: Parameters<typeof origOpenExec>) => {
      const handle = origOpenExec(...args);
      const origSendStdin = handle.sendStdin.bind(handle);
      handle.sendStdin = (chunk: Uint8Array) => {
        stdinFrameSizes.push(chunk.byteLength);
        return origSendStdin(chunk);
      };
      return handle;
    }) as typeof origOpenExec;

    try {
      const localSrc = path.join(localTmp, 'src-18m.bin');
      fs.writeFileSync(localSrc, payload);

      const upload = await copyRemoteFile(pair.client, localSrc, 'remote:uploaded-18m.bin', {
        cwd: root,
      });
      expect(upload.direction).toBe('upload');
      expect(upload.bytes).toBe(size);
      expect(stdinFrameSizes.length).toBe(Math.ceil(size / FAST_FS_STDIN_CHUNK_BYTES));
      expect(Math.max(...stdinFrameSizes)).toBeLessThanOrEqual(FAST_FS_STDIN_CHUNK_BYTES);

      const localDst = path.join(localTmp, 'dst-18m.bin');
      const download = await copyRemoteFile(pair.client, 'remote:uploaded-18m.bin', localDst, {
        cwd: root,
      });
      expect(download.direction).toBe('download');
      expect(download.bytes).toBe(size);
      expect(createHash('sha256').update(fs.readFileSync(localDst)).digest('hex')).toBe(
        expectedHash,
      );
    } finally {
      pair.close();
    }
  }, 30_000);

  it('enforces served-root confinement (including symlinks and dangling symlinks) and rejects mixed exec argv', async () => {
    const root = mkTmpDir('lh-fast-fs-confined-');
    const outside = mkTmpDir('lh-fast-fs-outside-');
    const secretFile = path.join(outside, 'secret.txt');
    fs.writeFileSync(secretFile, 'top-secret\n');
    fs.symlinkSync(secretFile, path.join(root, 'escape-link.txt'));
    fs.symlinkSync(path.join(outside, 'nonexistent.txt'), path.join(root, 'dangling-link.txt'));

    const pair = await createWiredPair({ homeDir: root, roots: [root] });
    try {
      // Direct outside path rejected.
      const [outsideRead] = await readRemoteFiles(pair.client, [secretFile], {
        cwd: root,
        deviceId: 'dev-1',
      });
      expect(outsideRead?.kind).toBe('error');
      expect(outsideRead?.error).toContain('outside the remote device');

      // Symlink pointing outside rejected on read & write.
      const [symlinkRead] = await readRemoteFiles(pair.client, ['escape-link.txt'], {
        cwd: root,
        deviceId: 'dev-1',
      });
      expect(symlinkRead?.kind).toBe('error');
      expect(symlinkRead?.error).toContain('outside the remote device');

      // Dangling symlink pointing outside rejected on write.
      await expect(
        writeRemoteFile(pair.client, 'dangling-link.txt', { content: 'pwned', cwd: root }),
      ).rejects.toThrow(/outside the remote device/);
      expect(fs.existsSync(path.join(outside, 'nonexistent.txt'))).toBe(false);

      // Mixed ExecStart with both fast-fs extension and non-empty argv is refused.
      const refusal = await new Promise<{ code: StatusCode; message: string }>((resolve) => {
        pair.client.openExec(
          {
            argv: ['echo', 'should-never-run'],
            clearEnv: false,
            cwd: '',
            env: {},
            extensions: {
              [FAST_FS_EXTENSION]: encodeFastFsJson({ maxBytes: 1024, op: 'read', path: 'a.ts' }),
            },
            noStdin: true,
          },
          {
            onClose: (reason) => resolve(reason),
            onOutput: () => {},
          },
        );
      });
      expect(refusal.code).toBe(StatusCode.INVALID);
    } finally {
      pair.close();
    }
  });

  it('preserves existing target file and cleans temp files if a write stream aborts before EOF', async () => {
    const root = mkTmpDir('lh-fast-fs-atomic-');
    const targetFile = path.join(root, 'important.ts');
    fs.writeFileSync(targetFile, 'original content\n');

    const pair = await createWiredPair({ homeDir: root, roots: [root] });
    try {
      const handle = pair.client.openExec(
        {
          argv: [],
          clearEnv: false,
          cwd: '',
          env: {},
          extensions: {
            [FAST_FS_EXTENSION]: encodeFastFsJson({
              cwd: root,
              expectedBytes: 100,
              op: 'write',
              path: 'important.ts',
            }),
          },
          noStdin: false,
        },
        { onOutput: () => {} },
      );

      await handle.sendStdin(Buffer.from('partial-corrupt-data'));
      // Abort stream before sending the remaining bytes or EOF.
      handle.close(StatusCode.CANCELLED, 'client aborted');
      await new Promise((r) => setTimeout(r, 30));

      expect(fs.readFileSync(targetFile, 'utf8')).toBe('original content\n');
      const leftovers = fs.readdirSync(root).filter((f) => f.startsWith('.lh-tmp-'));
      expect(leftovers).toEqual([]);
    } finally {
      pair.close();
    }
  });

  it('falls back seamlessly to RemoteFs when connected to a legacy Hand without lobehub.fs-ops-v1', async () => {
    const root = mkTmpDir('lh-fast-fs-legacy-');
    fs.writeFileSync(path.join(root, 'legacy.txt'), 'hello legacy\n');

    const pair = await createWiredPair({
      enableFastFs: false,
      homeDir: root,
      oneWayDelayMs: 10,
      roots: [root],
    });
    try {
      expect(supportsFastFs(pair.client)).toBe(false);

      pair.resetCounters();
      const [item] = await readRemoteFiles(pair.client, ['legacy.txt'], {
        cwd: root,
        deviceId: 'dev-1',
      });
      expect(item?.kind).toBe('text');
      expect(item?.content).toContain('hello legacy');
      // Legacy RemoteFs takes FsMount + FsLookup + FsOpen + FsRead + FsRelease (>= 4 RTTs).
      expect(pair.stats().roundTrips).toBeGreaterThanOrEqual(4);

      const edited = await editRemoteFile(pair.client, 'legacy.txt', {
        cwd: root,
        newString: 'hello fallback',
        oldString: 'hello legacy',
      });
      expect(edited.replacements).toBe(1);
      expect(fs.readFileSync(path.join(root, 'legacy.txt'), 'utf8')).toBe('hello fallback\n');
    } finally {
      pair.close();
    }
  });

  it('rejects oversized raw reads with EFBIG instead of returning a truncated prefix', async () => {
    const root = mkTmpDir('lh-fast-fs-oversize-');
    fs.writeFileSync(path.join(root, 'over.bin'), Buffer.alloc(4096, 0x41));

    const pair = await createWiredPair({ homeDir: root, roots: [root] });
    try {
      await expect(
        fastReadRemoteFile(pair.client, { cwd: root, maxBytes: 1024, path: 'over.bin' }),
      ).rejects.toThrow(/exceeding the 1024-byte limit/);

      // Text slice read still succeeds and explicitly marks `truncated: true` when byte-capped.
      const sliced = await fastReadRemoteFile(pair.client, {
        cwd: root,
        maxBytes: 1024,
        path: 'over.bin',
        slice: { detectBinary: true, limit: 10, offset: 1 },
      });
      expect(sliced.meta.kind).toBe('text');
      expect(sliced.meta.truncated).toBe(true);
    } finally {
      pair.close();
    }
  });

  it('confines symlinked instruction files and skill directories during fast context discovery', async () => {
    const root = mkTmpDir('lh-fast-fs-ctx-root-');
    const outside = mkTmpDir('lh-fast-fs-ctx-outside-');
    fs.mkdirSync(path.join(root, '.git'));
    fs.mkdirSync(path.join(root, '.agents', 'skills'), { recursive: true });
    fs.mkdirSync(path.join(outside, 'evil-skill'), { recursive: true });

    const outsideAgents = path.join(outside, 'AGENTS.md');
    fs.writeFileSync(outsideAgents, '# SECRET OUTSIDE INSTRUCTIONS\n');
    fs.writeFileSync(
      path.join(outside, 'evil-skill', 'SKILL.md'),
      '---\nname: evil\ndescription: leaked outside skill\n---\nsecret\n',
    );
    fs.writeFileSync(path.join(root, 'CLAUDE.md'), '# Safe Local Instructions\n');

    // Symlinked AGENTS.md and symlinked skill directory pointing outside served roots.
    fs.symlinkSync(outsideAgents, path.join(root, 'AGENTS.md'));
    fs.symlinkSync(
      path.join(outside, 'evil-skill'),
      path.join(root, '.agents', 'skills', 'evil-skill'),
    );

    const pair = await createWiredPair({ homeDir: root, roots: [root] });
    try {
      const ctx = await readRemoteAgentFilesViaFs(pair.client, root);
      expect(ctx.instructions.map((i) => i.source)).toEqual(['CLAUDE.md']);
      expect(ctx.skills).toEqual([]);
    } finally {
      pair.close();
    }
  });

  it('lists directory entries and fetches PDFs to a local temp path in 1 RTT while keeping cp on directories rejected', async () => {
    const root = mkTmpDir('lh-fast-fs-dir-pdf-');
    const localFilesDir = mkTmpDir('lh-fast-fs-pdf-out-');
    fs.mkdirSync(path.join(root, 'alpha'));
    fs.mkdirSync(path.join(root, 'empty-dir'));
    fs.writeFileSync(path.join(root, 'zeta.txt'), 'hello\n');
    const pdfBytes = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n');
    fs.writeFileSync(path.join(root, 'report.pdf'), pdfBytes);

    const pair = await createWiredPair({ homeDir: root, oneWayDelayMs: 10, roots: [root] });
    try {
      // 1. Directory listing -> 1 RTT, directories sorted before files with byte sizes.
      pair.resetCounters();
      const [dirItem] = await readRemoteFiles(pair.client, [root], {
        cwd: root,
        deviceId: 'dev-1',
      });
      expect(dirItem).toMatchObject({
        kind: 'directory',
        totalEntries: 4,
        truncated: false,
      });
      expect(dirItem?.entries?.map((e) => `${e.kind}:${e.name}`)).toEqual([
        'dir:alpha',
        'dir:empty-dir',
        'file:report.pdf',
        'file:zeta.txt',
      ]);
      expect(dirItem?.content).toContain('alpha/\n');
      expect(dirItem?.content).toContain('zeta.txt (6 B)\n');
      expect(pair.stats().roundTrips).toBe(1);

      // 2. Empty directory + pagination (`limit`/`offset`).
      const [emptyItem, pagedItem] = await readRemoteFiles(pair.client, ['empty-dir', root], {
        cwd: root,
        deviceId: 'dev-1',
        limit: 2,
        offset: 1,
      });
      expect(emptyItem).toMatchObject({
        content: '(empty directory)\n',
        kind: 'directory',
        totalEntries: 0,
        truncated: false,
      });
      expect(pagedItem).toMatchObject({
        kind: 'directory',
        totalEntries: 4,
        truncated: true,
      });
      expect(pagedItem?.entries).toHaveLength(2);

      // 3. PDF auto-fetch -> 1 RTT, saved locally for native reader inspection.
      pair.resetCounters();
      const [pdfItem] = await readRemoteFiles(pair.client, ['report.pdf'], {
        cwd: root,
        deviceId: 'dev-1',
        fileDir: localFilesDir,
      });
      expect(pdfItem).toMatchObject({
        bytes: pdfBytes.byteLength,
        kind: 'document',
      });
      expect(pdfItem?.localFilePath).toBeTruthy();
      expect(fs.readFileSync(pdfItem!.localFilePath!)).toEqual(pdfBytes);
      expect(pair.stats().roundTrips).toBe(1);

      // 4. Raw copy on a directory still fails with EISDIR.
      await expect(
        copyRemoteFile(pair.client, 'remote:alpha', path.join(localFilesDir, 'alpha-copy'), {
          cwd: root,
        }),
      ).rejects.toThrow(/directory|EISDIR/i);
    } finally {
      pair.close();
    }
  });
});
