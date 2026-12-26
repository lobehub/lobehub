// @vitest-environment node
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { getFrameQueryEncoder } from './videoEmbedding';

afterEach(() => vi.unstubAllEnvs());

describe('local frame query encoder', () => {
  it('requires an absolute executable and rejects invalid responses', async () => {
    vi.stubEnv('VIDEO_FRAME_EMBEDDING_COMMAND', 'encode');
    expect(getFrameQueryEncoder()).toBeUndefined();
    vi.stubEnv('VIDEO_FRAME_EMBEDDING_COMMAND', '/bin/cat');
    const run = getFrameQueryEncoder()!;
    await expect(run('[]')).rejects.toThrow();
  });

  it('shares one process across callers and discards a stalled queue', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'frame-query-'));
    try {
      const exe = path.join(dir, 'encode');
      await writeFile(
        exe,
        `#!/usr/bin/env node
let count=0;
require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
  if(JSON.parse(line)==='stall')return;
  console.log(JSON.stringify(Array.from({length:768},(_,i)=>Number(i===count))));
  count++;
});
`,
        { mode: 0o700 },
      );
      vi.stubEnv('VIDEO_FRAME_EMBEDDING_COMMAND', exe);
      const run = getFrameQueryEncoder()!;
      const [first, second] = await Promise.all([
        run('first\nline'),
        getFrameQueryEncoder()!('next'),
      ]);
      expect(first[0]).toBe(1);
      expect(second[1]).toBe(1);
      vi.useFakeTimers();
      const requests = Array.from({ length: 4 }, () => run('stall'));
      await expect(run('overflow')).rejects.toThrow('queue full');
      vi.advanceTimersByTime(5001);
      expect((await Promise.allSettled(requests)).every((r) => r.status === 'rejected')).toBe(true);
    } finally {
      vi.useRealTimers();
      await rm(dir, { recursive: true, force: true });
    }
  });
});
