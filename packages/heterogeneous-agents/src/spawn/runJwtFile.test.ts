import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  createRunJwtFile,
  createRunJwtFileSync,
  LOBEHUB_JWT_FILE_ENV,
  prepareRunJwtEnv,
  prepareRunJwtEnvSync,
  refreshRunJwtFiles,
  RUN_JWT_DIR_PREFIX,
} from './runJwtFile';

describe('runJwtFile', () => {
  it('writes the token to a private 0600 file in a 0700 directory and removes it on cleanup', async () => {
    const jwtFile = await createRunJwtFile('header.payload.sig');
    const dir = path.dirname(jwtFile.path);

    try {
      expect(path.basename(dir).startsWith(RUN_JWT_DIR_PREFIX)).toBe(true);
      expect(await readFile(jwtFile.path, 'utf8')).toBe('header.payload.sig');
      if (process.platform !== 'win32') {
        expect((await stat(jwtFile.path)).mode & 0o777).toBe(0o600);
        expect((await stat(dir)).mode & 0o777).toBe(0o700);
      }
    } finally {
      await jwtFile.cleanup();
    }

    await expect(stat(dir)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(jwtFile.cleanup()).resolves.toBeUndefined();
  });

  it('supports synchronous creation for startup paths that cannot await before registering controls', async () => {
    const jwtFile = createRunJwtFileSync('sync-token');
    const dir = path.dirname(jwtFile.path);

    try {
      expect(await readFile(jwtFile.path, 'utf8')).toBe('sync-token');
      if (process.platform !== 'win32') {
        expect((await stat(jwtFile.path)).mode & 0o777).toBe(0o600);
      }
      await refreshRunJwtFiles('sync-renewed');
      expect(await readFile(jwtFile.path, 'utf8')).toBe('sync-renewed');
    } finally {
      await jwtFile.cleanup();
    }

    await expect(stat(dir)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('serializes overlapping refreshes across multiple live files and handles concurrent cleanup', async () => {
    const first = await createRunJwtFile('initial-1');
    const second = createRunJwtFileSync('initial-2');
    const racing = await createRunJwtFile('initial-3');

    try {
      const r1 = refreshRunJwtFiles('token-v1');
      const r2 = refreshRunJwtFiles('token-v2');
      const cleanupRacing = racing.cleanup();
      const r3 = refreshRunJwtFiles('token-v3');
      await Promise.all([r1, r2, r3, cleanupRacing]);

      expect(await readFile(first.path, 'utf8')).toBe('token-v3');
      expect(await readFile(second.path, 'utf8')).toBe('token-v3');
      if (process.platform !== 'win32') {
        expect((await stat(first.path)).mode & 0o777).toBe(0o600);
        expect((await stat(second.path)).mode & 0o777).toBe(0o600);
      }
      await expect(stat(path.dirname(racing.path))).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      await Promise.all([first.cleanup(), second.cleanup(), racing.cleanup()]);
    }
  });

  it('registers at most one process exit listener across many concurrent files and removes it when empty', async () => {
    const before = process.listenerCount('exit');
    const handles = await Promise.all(
      Array.from({ length: 15 }, (_, index) => createRunJwtFile(`token-${index}`)),
    );
    try {
      expect(process.listenerCount('exit')).toBe(before + 1);
    } finally {
      await Promise.all(handles.map((handle) => handle.cleanup()));
    }
    expect(process.listenerCount('exit')).toBe(before);
  });

  it('awaits directory removal across concurrent cleanup calls', async () => {
    const jwtFile = await createRunJwtFile('concurrent-cleanup');
    const dir = path.dirname(jwtFile.path);

    const firstCleanup = jwtFile.cleanup();
    const secondCleanup = jwtFile.cleanup();
    expect(secondCleanup).toBe(firstCleanup);
    await secondCleanup;

    await expect(stat(dir)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  describe('prepareRunJwtEnv', () => {
    it('creates a per-run JWT file when LOBEHUB_JWT is set and no file path is provided', async () => {
      const prepared = await prepareRunJwtEnv({ LOBEHUB_JWT: 'op-token', PATH: '/usr/bin' });
      try {
        expect(prepared.jwtFile).toBeDefined();
        expect(prepared.jwtFilePath).toBe(prepared.jwtFile!.path);
        expect(prepared.env[LOBEHUB_JWT_FILE_ENV]).toBe(prepared.jwtFile!.path);
        expect(await readFile(prepared.jwtFilePath!, 'utf8')).toBe('op-token');
      } finally {
        await prepared.jwtFile?.cleanup();
      }
    });

    it('preserves a caller-supplied LOBEHUB_JWT_FILE without creating a temporary file', async () => {
      const env = { LOBEHUB_JWT: 'op-token', LOBEHUB_JWT_FILE: '/desktop/signin-jwt' };
      const prepared = await prepareRunJwtEnv(env, { LOBEHUB_JWT_FILE: '/desktop/signin-jwt' });
      expect(prepared.jwtFile).toBeUndefined();
      expect(prepared.jwtFilePath).toBe('/desktop/signin-jwt');
      expect(prepared.env[LOBEHUB_JWT_FILE_ENV]).toBe('/desktop/signin-jwt');
    });

    it('replaces an inherited LOBEHUB_JWT_FILE when the caller injects a fresh LOBEHUB_JWT', async () => {
      const prepared = await prepareRunJwtEnv(
        { LOBEHUB_JWT: 'fresh-op-token', LOBEHUB_JWT_FILE: '/ancestor/jwt' },
        { LOBEHUB_JWT: 'fresh-op-token' },
      );
      try {
        expect(prepared.jwtFile).toBeDefined();
        expect(prepared.jwtFilePath).not.toBe('/ancestor/jwt');
        expect(prepared.env[LOBEHUB_JWT_FILE_ENV]).toBe(prepared.jwtFilePath);
        expect(await readFile(prepared.jwtFilePath!, 'utf8')).toBe('fresh-op-token');
      } finally {
        await prepared.jwtFile?.cleanup();
      }
    });

    it('respects explicit opt-outs via empty LOBEHUB_JWT or empty LOBEHUB_JWT_FILE', async () => {
      const emptyJwt = await prepareRunJwtEnv({ LOBEHUB_JWT: '' });
      expect(emptyJwt.jwtFile).toBeUndefined();
      expect(emptyJwt.jwtFilePath).toBeUndefined();

      const emptyExplicitFile = await prepareRunJwtEnv(
        { LOBEHUB_JWT: 'op-token', LOBEHUB_JWT_FILE: '' },
        { LOBEHUB_JWT_FILE: '' },
      );
      expect(emptyExplicitFile.jwtFile).toBeUndefined();
      expect(emptyExplicitFile.jwtFilePath).toBeUndefined();

      const emptyMergedFile = prepareRunJwtEnvSync({
        LOBEHUB_JWT: 'op-token',
        LOBEHUB_JWT_FILE: '',
      });
      expect(emptyMergedFile.jwtFile).toBeUndefined();
      expect(emptyMergedFile.jwtFilePath).toBeUndefined();
    });

    it('skips file creation when LOBEHUB_JWT is missing or blank', async () => {
      const missing = await prepareRunJwtEnv({ PATH: '/usr/bin' });
      expect(missing.jwtFile).toBeUndefined();
      expect(missing.jwtFilePath).toBeUndefined();

      const blank = prepareRunJwtEnvSync({ LOBEHUB_JWT: '   ' });
      expect(blank.jwtFile).toBeUndefined();
      expect(blank.jwtFilePath).toBeUndefined();
    });

    it('strips inherited LOBEHUB_JWT_FILE when explicit LOBEHUB_JWT is whitespace-only', async () => {
      const prepared = await prepareRunJwtEnv(
        { LOBEHUB_JWT: '   ', LOBEHUB_JWT_FILE: '/ancestor/jwt' },
        { LOBEHUB_JWT: '   ' },
      );
      expect(prepared.jwtFile).toBeUndefined();
      expect(prepared.jwtFilePath).toBeUndefined();
      expect(prepared.env[LOBEHUB_JWT_FILE_ENV]).toBeUndefined();
    });
  });
});
