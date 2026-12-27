import { describe, expect, it } from 'vitest';

import { isMcpInstallRequested, resolveMcpAutoInstallAction } from './useMcpInstallDeepLink';

describe('isMcpInstallRequested', () => {
  it.each(['1', 'true', 'TRUE', ' 1 '])('accepts install=%s', (value) => {
    expect(isMcpInstallRequested(new URLSearchParams({ install: value }))).toBe(true);
  });

  it.each(['0', 'false', '', 'yes'])('ignores install=%s', (value) => {
    expect(isMcpInstallRequested(new URLSearchParams({ install: value }))).toBe(false);
  });

  it('ignores a URL without the parameter', () => {
    expect(isMcpInstallRequested(new URLSearchParams('activeTab=overview'))).toBe(false);
  });
});

describe('resolveMcpAutoInstallAction', () => {
  it('waits until the installed list and auth have loaded', () => {
    expect(resolveMcpAutoInstallAction({ allowed: true, installed: false, ready: false })).toBe(
      'wait',
    );
  });

  it('goes straight to the chat for an installed server instead of reinstalling', () => {
    expect(resolveMcpAutoInstallAction({ allowed: true, installed: true, ready: true })).toBe(
      'chat',
    );
  });

  it('installs a server that is not installed yet', () => {
    expect(resolveMcpAutoInstallAction({ allowed: true, installed: false, ready: true })).toBe(
      'install',
    );
  });

  it('does nothing for a viewer who may not install', () => {
    expect(resolveMcpAutoInstallAction({ allowed: false, installed: false, ready: true })).toBe(
      'skip',
    );
  });
});
