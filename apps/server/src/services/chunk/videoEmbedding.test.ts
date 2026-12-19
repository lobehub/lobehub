// @vitest-environment node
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
    const vector = Array.from({ length: 768 }, (_, i) => Number(i === 0));
    await expect(run(JSON.stringify(vector))).resolves.toEqual(vector);
  });
});
