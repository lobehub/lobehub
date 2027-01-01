import {
  access,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  clearVaultFiles,
  decodeVaultFileWireEntries,
  defaultVaultFilesRootDir,
  deriveVaultFileEnvName,
  isVaultFileWireEntry,
  MAX_VAULT_FILE_BYTES,
  stageVaultFiles,
  sweepStaleVaultFiles,
} from './store';

describe('vaultFiles store', () => {
  let tmpDir: string;
  let rootDir: string;

  beforeEach(async () => {
    tmpDir = await mkdtemp(path.join(os.tmpdir(), 'vault-files-test-'));
    rootDir = path.join(tmpDir, 'vault-files');
  });

  afterEach(async () => {
    await rm(tmpDir, { force: true, recursive: true });
  });

  it('defaults to ~/.lobehub/vault-files', () => {
    expect(defaultVaultFilesRootDir('/Users/tester')).toBe(
      path.join('/Users/tester', '.lobehub', 'vault-files'),
    );
  });

  it('stages files with owner-only permissions and removes them on release', async () => {
    const handle = await stageVaultFiles({
      files: [
        {
          content: '{"private_key":"super-secret"}',
          envName: 'GOOGLE_APPLICATION_CREDENTIALS',
          fileName: 'service-account.json',
          key: 'gcp-sa',
        },
      ],
      rootDir,
      runId: 'op_123',
    });

    expect(handle.files).toHaveLength(1);
    const staged = handle.files[0];
    expect(staged.envName).toBe('GOOGLE_APPLICATION_CREDENTIALS');
    expect(handle.env.GOOGLE_APPLICATION_CREDENTIALS).toBe(staged.path);
    expect(await readFile(staged.path, 'utf8')).toBe('{"private_key":"super-secret"}');

    if (process.platform !== 'win32') {
      expect((await stat(rootDir)).mode & 0o777).toBe(0o700);
      expect((await stat(handle.dir)).mode & 0o777).toBe(0o700);
      expect((await stat(staged.path)).mode & 0o777).toBe(0o600);
    }

    await handle.release();
    // Idempotent second release does not throw.
    await handle.release();
    await expect(access(handle.dir)).rejects.toThrow();
  });

  it('derives a safe VAULT_FILE_* env name when envName is omitted or reserved', () => {
    expect(deriveVaultFileEnvName('gcp-service-account')).toBe('VAULT_FILE_GCP_SERVICE_ACCOUNT');
    expect(deriveVaultFileEnvName('gcp-sa', 'LD_PRELOAD')).toBe('VAULT_FILE_GCP_SA');
    expect(deriveVaultFileEnvName('gcp-sa', 'PATH')).toBe('VAULT_FILE_GCP_SA');
    expect(deriveVaultFileEnvName('gcp-sa', 'GOOGLE_APPLICATION_CREDENTIALS')).toBe(
      'GOOGLE_APPLICATION_CREDENTIALS',
    );
  });

  it('rejects path traversal, invalid segments, oversized files, and rolls back partial staging', async () => {
    await expect(
      stageVaultFiles({
        files: [{ content: 'x', fileName: '../escape.json', key: 'gcp' }],
        rootDir,
        runId: 'op_1',
      }),
    ).rejects.toThrow();

    await expect(
      stageVaultFiles({
        files: [{ content: 'x', fileName: '.lease.json', key: 'gcp' }],
        rootDir,
        runId: 'op_2',
      }),
    ).rejects.toThrow();

    await expect(
      stageVaultFiles({
        files: [{ content: 'x', fileName: 'ok.json', key: '../evil' }],
        rootDir,
        runId: 'op_3',
      }),
    ).rejects.toThrow();

    await expect(
      stageVaultFiles({
        files: [
          { content: 'first-ok', fileName: 'first.json', key: 'first' },
          { content: Buffer.alloc(MAX_VAULT_FILE_BYTES + 1), fileName: 'big.bin', key: 'second' },
        ],
        rootDir,
        runId: 'op_partial',
      }),
    ).rejects.toThrow();

    // Partial staging must have been cleaned up.
    const runsDir = path.join(rootDir, 'runs');
    const leftover = await sweepStaleVaultFiles(rootDir, { isPidAlive: () => true });
    expect(leftover.removed).toBe(0);
    await expect(access(path.join(runsDir))).resolves.toBeUndefined();
  });

  it('refuses symlinks planted at root or runs directory', async () => {
    const outside = path.join(tmpDir, 'outside');
    await mkdir(outside);
    await symlink(outside, rootDir);

    await expect(
      stageVaultFiles({
        files: [{ content: 'secret', fileName: 'cred.pem', key: 'ssh' }],
        rootDir,
        runId: 'op_symlink',
      }),
    ).rejects.toThrow(/symlink/i);
    expect((await lstat(rootDir)).isSymbolicLink()).toBe(true);
  });

  it('sweeps expired and dead-PID run directories while keeping live runs intact', async () => {
    let clock = 1_000_000;
    const live = await stageVaultFiles({
      files: [{ content: 'live-secret', fileName: 'live.pem', key: 'live' }],
      isPidAlive: () => true,
      leaseTtlMs: 60_000,
      now: () => clock,
      pid: 42_001,
      rootDir,
      runId: 'op_live',
    });
    const dead = await stageVaultFiles({
      files: [{ content: 'dead-secret', fileName: 'dead.pem', key: 'dead' }],
      isPidAlive: () => true,
      leaseTtlMs: 60_000,
      now: () => clock,
      pid: 42_002,
      rootDir,
      runId: 'op_dead',
    });
    const expired = await stageVaultFiles({
      files: [{ content: 'old-secret', fileName: 'old.pem', key: 'old' }],
      isPidAlive: () => true,
      leaseTtlMs: 5_000,
      now: () => clock,
      pid: 42_003,
      rootDir,
      runId: 'op_expired',
    });

    // Also plant a stray symlink inside runs/ to ensure sweep drops it cleanly.
    await symlink(tmpDir, path.join(rootDir, 'runs', 'stray-link'));

    clock += 10_000;
    const result = await sweepStaleVaultFiles(rootDir, {
      isPidAlive: (pid) => pid === 42_001 || pid === 42_003,
      now: () => clock,
    });

    expect(result.removed).toBe(3); // dead + expired + stray-link
    await expect(access(live.dir)).resolves.toBeUndefined();
    await expect(access(dead.dir)).rejects.toThrow();
    await expect(access(expired.dir)).rejects.toThrow();

    await clearVaultFiles(rootDir);
    await expect(access(live.dir)).rejects.toThrow();
  });

  it('validates and decodes wire entries strictly', () => {
    const valid = {
      contentBase64: Buffer.from('hello-cert').toString('base64'),
      envName: 'TLS_CERT_FILE',
      fileName: 'cert.pem',
      key: 'tls-cert',
    };
    expect(isVaultFileWireEntry(valid)).toBe(true);
    expect(isVaultFileWireEntry({ ...valid, extra: 'nope' })).toBe(false);
    expect(isVaultFileWireEntry({ ...valid, envName: 'LD_PRELOAD' })).toBe(false);
    expect(isVaultFileWireEntry({ ...valid, fileName: '../etc/passwd' })).toBe(false);

    const decoded = decodeVaultFileWireEntries([valid]);
    expect(decoded[0].content.toString()).toBe('hello-cert');
  });

  it('sweeps corrupt lease directories', async () => {
    const badDir = path.join(rootDir, 'runs', 'corrupt-run');
    await mkdir(badDir, { recursive: true });
    await writeFile(path.join(badDir, '.lease.json'), '{not-json');
    const result = await sweepStaleVaultFiles(rootDir);
    expect(result.removed).toBe(1);
    await expect(access(badDir)).rejects.toThrow();
  });

  it('keeps concurrent staging calls intact while sweeping in parallel', async () => {
    const handles = await Promise.all([
      stageVaultFiles({
        files: [{ content: 'secret-a', fileName: 'a.pem', key: 'key-a' }],
        rootDir,
        runId: 'op_concurrent_a',
      }),
      sweepStaleVaultFiles(rootDir),
      stageVaultFiles({
        files: [{ content: 'secret-b', fileName: 'b.pem', key: 'key-b' }],
        rootDir,
        runId: 'op_concurrent_b',
      }),
      sweepStaleVaultFiles(rootDir),
    ]);

    const stagedA = handles[0];
    const stagedB = handles[2];
    expect(await readFile(stagedA.files[0].path, 'utf8')).toBe('secret-a');
    expect(await readFile(stagedB.files[0].path, 'utf8')).toBe('secret-b');

    await Promise.all([stagedA.release(), stagedB.release()]);
  });
});
