import { describe, expect, it } from 'vitest';

import { BrowserManifest } from '../manifest';
import { resolveBrowserManifest } from './resolveManifest';

describe('resolveBrowserManifest', () => {
  it('is the browser of the device in a run that has one', () => {
    expect(resolveBrowserManifest({ executionEnv: 'device' })).toBe(BrowserManifest);
    expect(resolveBrowserManifest({ browserSignIn: true, executionEnv: 'local' })).toBe(
      BrowserManifest,
    );
    expect(resolveBrowserManifest({})).toBe(BrowserManifest);
  });

  it('has no tabs without a device, and asks for a sign-in only where one is possible', () => {
    const manifest = resolveBrowserManifest({ executionEnv: 'sandbox' })!;
    const names = manifest.api.map(({ name }) => name);
    expect(names).toContain('navigate');
    expect(names).not.toContain('listTabs');
    expect(names).not.toContain('signIn');
    expect(JSON.stringify(manifest)).not.toMatch(/tabId|newTab|`signIn`/);

    const withSignIn = resolveBrowserManifest({
      browserSignIn: true,
      executionEnv: 'device-unrouted',
    })!;
    expect(withSignIn.api.find(({ name }) => name === 'signIn')?.humanIntervention).toBe('always');
  });
});
