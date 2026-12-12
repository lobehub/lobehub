import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { assertFfmpegAvailable, execFfmpeg } from './ffmpeg';
import { getFfmpegPath } from './ffmpegPath';

const MISSING_FFMPEG = '/nonexistent/lobehub-test/ffmpeg';

describe('getFfmpegPath', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('resolves the system ffmpeg from PATH by default', () => {
    vi.stubEnv('FFMPEG_PATH', undefined);

    expect(getFfmpegPath()).toBe('ffmpeg');
  });

  it('uses FFMPEG_PATH when it is set', () => {
    vi.stubEnv('FFMPEG_PATH', '/opt/ffmpeg/bin/ffmpeg');

    expect(getFfmpegPath()).toBe('/opt/ffmpeg/bin/ffmpeg');
  });
});

describe('execFfmpeg', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('runs the configured binary and returns its output', async () => {
    // Node stands in for ffmpeg: any executable proves the path and arguments reach execFile.
    vi.stubEnv('FFMPEG_PATH', process.execPath);

    const { stderr } = await execFfmpeg(['-e', 'process.stderr.write("frame=  42")']);

    expect(stderr).toBe('frame=  42');
  });

  it('keeps a failing run as is, so callers can still read its stderr', async () => {
    vi.stubEnv('FFMPEG_PATH', process.execPath);

    await expect(
      execFfmpeg(['-e', 'process.stderr.write("Duration: 00:00:05.00"); process.exit(1)']),
    ).rejects.toMatchObject({ code: 1, stderr: 'Duration: 00:00:05.00' });
  });

  it('tells a Vercel deployment to deploy with Docker when ffmpeg is missing', async () => {
    vi.stubEnv('VERCEL', '1');
    vi.stubEnv('FFMPEG_PATH', MISSING_FFMPEG);

    await expect(execFfmpeg(['-version'])).rejects.toThrow(
      'Vercel deployments do not include it. Deploy LobeHub with Docker',
    );
  });

  it('tells other hosts to install ffmpeg or set FFMPEG_PATH when it is missing', async () => {
    vi.stubEnv('VERCEL', undefined);
    vi.stubEnv('FFMPEG_PATH', MISSING_FFMPEG);

    const error = await execFfmpeg(['-version']).catch((error: Error) => error);

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain(`"${MISSING_FFMPEG}" was not found`);
    expect((error as Error).message).toContain('set FFMPEG_PATH');
    expect((error as Error).message).toContain('deploy LobeHub with Docker');
    expect((error as Error).cause).toMatchObject({ code: 'ENOENT' });
  });
});

describe('assertFfmpegAvailable', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('rejects while ffmpeg is missing and remembers only a successful check', async () => {
    vi.stubEnv('VERCEL', '1');
    vi.stubEnv('FFMPEG_PATH', MISSING_FFMPEG);

    await expect(assertFfmpegAvailable()).rejects.toThrow('Deploy LobeHub with Docker');
    // A failed check is not remembered: the next call tries again.
    await expect(assertFfmpegAvailable()).rejects.toThrow('Deploy LobeHub with Docker');

    // A stand-in that accepts `ffmpeg -hide_banner -version` and exits 0.
    const dir = await mkdtemp(path.join(os.tmpdir(), 'lobehub-ffmpeg-'));
    const fakeFfmpeg = path.join(dir, 'ffmpeg');
    await writeFile(fakeFfmpeg, '#!/bin/sh\nexit 0\n', { mode: 0o755 });

    try {
      vi.stubEnv('FFMPEG_PATH', fakeFfmpeg);
      await expect(assertFfmpegAvailable()).resolves.toBeUndefined();

      // Once ffmpeg has run, video generation is not re-checked on every request.
      vi.stubEnv('FFMPEG_PATH', MISSING_FFMPEG);
      await expect(assertFfmpegAvailable()).resolves.toBeUndefined();
    } finally {
      await rm(dir, { force: true, recursive: true });
    }
  });
});
