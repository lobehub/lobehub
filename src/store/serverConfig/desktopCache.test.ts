/**
 * @vitest-environment happy-dom
 */
import { beforeEach, describe, expect, it } from 'vitest';

import { type GlobalRuntimeConfig } from '@/types/serverConfig';

import {
  clearCachedRuntimeConfig,
  readCachedRuntimeConfig,
  writeCachedRuntimeConfig,
} from './desktopCache';

const config = {
  serverConfig: { aiProvider: {}, telemetry: {} },
  serverFeatureFlags: { enableDevDock: true },
} as unknown as GlobalRuntimeConfig;

describe('desktop runtime config cache', () => {
  beforeEach(() => localStorage.clear());

  it('restores the config only for the user it was fetched for', async () => {
    await writeCachedRuntimeConfig('user-1', config);

    expect(readCachedRuntimeConfig('user-1')).toEqual(config);
    // Feature flags are evaluated per user.
    expect(readCachedRuntimeConfig('user-2')).toBeUndefined();
    expect(readCachedRuntimeConfig(undefined)).toBeUndefined();
  });

  it('ignores a cached row that is not a runtime config', async () => {
    await writeCachedRuntimeConfig('user-1', { serverConfig: {} } as GlobalRuntimeConfig);

    expect(readCachedRuntimeConfig('user-1')).toBeUndefined();
  });

  it('forgets the config of a user who signs out', async () => {
    await writeCachedRuntimeConfig('user-1', config);

    await clearCachedRuntimeConfig('user-1');

    expect(readCachedRuntimeConfig('user-1')).toBeUndefined();
  });
});
