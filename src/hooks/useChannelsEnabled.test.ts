import { renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  capability: { channelsAvailable: true },
  state: { featureFlags: { enableChannels: true }, serverConfigInit: true },
}));

vi.mock('@/business/client/channel/capability', () => mocks.capability);
vi.mock('@/store/serverConfig', () => ({
  serverConfigSelectors: {
    enableChannels: (s: typeof mocks.state) => s.featureFlags.enableChannels === true,
  },
  useServerConfigStore: (selector: (s: typeof mocks.state) => unknown) => selector(mocks.state),
}));

const { useChannelsEnabled } = await import('./useChannelsEnabled');

const read = (serverConfigInit: boolean, enableChannels: boolean) => {
  mocks.state = { featureFlags: { enableChannels }, serverConfigInit };
  return renderHook(() => useChannelsEnabled()).result.current;
};

describe('useChannelsEnabled', () => {
  afterEach(() => {
    mocks.capability.channelsAvailable = true;
  });

  it('waits for the per-user flags to load', () => {
    expect(read(false, true)).toBe(false);
  });

  it('follows the per-user flag once loaded', () => {
    expect(read(true, true)).toBe(true);
    expect(read(true, false)).toBe(false);
  });

  it('stays off when the build does not ship channels, even with the flag on', () => {
    mocks.capability.channelsAvailable = false;
    expect(read(true, true)).toBe(false);
  });
});
