import { describe, expect, it } from 'vitest';

import { dropOwnCompileCacheEnv, resolveCompileCacheDir } from './compileCache';

describe('dropOwnCompileCacheEnv', () => {
  it('removes the cache directory the spawner chose, so the agent does not inherit it', () => {
    const env: NodeJS.ProcessEnv = { NODE_COMPILE_CACHE: resolveCompileCacheDir(), PATH: '/bin' };
    dropOwnCompileCacheEnv(env);
    expect(env).toEqual({ PATH: '/bin' });
  });

  it('leaves a cache directory the user set alone', () => {
    const env: NodeJS.ProcessEnv = { NODE_COMPILE_CACHE: '/my/cache' };
    dropOwnCompileCacheEnv(env);
    expect(env.NODE_COMPILE_CACHE).toBe('/my/cache');
  });
});
