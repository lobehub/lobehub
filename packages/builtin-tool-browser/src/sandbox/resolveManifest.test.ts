import { describe, expect, it } from 'vitest';

import { BrowserManifest } from '../manifest';
import { resolveBrowserManifest } from './resolveManifest';

describe('resolveBrowserManifest', () => {
  it('is the browser of the device in a run that has one', () => {
    expect(resolveBrowserManifest({ executionEnv: 'device' })).toBe(BrowserManifest);
    expect(resolveBrowserManifest({ executionEnv: 'local' })).toBe(BrowserManifest);
    expect(resolveBrowserManifest({})).toBe(BrowserManifest);
  });

  it('has no tabs without a device', () => {
    const manifest = resolveBrowserManifest({ executionEnv: 'sandbox' })!;
    const names = manifest.api.map(({ name }) => name);
    expect(names).toContain('navigate');
    expect(names).not.toContain('listTabs');
    expect(JSON.stringify(manifest)).not.toMatch(/tabId|newTab/);
    expect(resolveBrowserManifest({ executionEnv: 'device-unrouted' })).toBe(manifest);
  });
});
