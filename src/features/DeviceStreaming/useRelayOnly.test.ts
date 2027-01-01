/**
 * @vitest-environment happy-dom
 */
import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useDevDockStore } from '@/features/DevDock/store';
import { setDevDockUnlocked } from '@/utils/devDockUnlock';

import { useRelayOnly } from './useRelayOnly';

const { access } = vi.hoisted(() => ({ access: { canAccessDevDock: false } }));

vi.mock('@/store/serverConfig', () => ({
  useServerConfigStore: (selector: (state: typeof access) => unknown) => selector(access),
}));

const relayOnly = () => renderHook(() => useRelayOnly()).result.current;

describe('useRelayOnly', () => {
  beforeEach(() => {
    localStorage.clear();
    access.canAccessDevDock = false;
    setDevDockUnlocked(false);
    useDevDockStore.getState().setStreamRelayOnly(true);
  });

  afterEach(() => vi.unstubAllEnvs());

  it('needs both server access and the unlock in a production build', () => {
    vi.stubEnv('PROD', true);
    expect(relayOnly()).toBe(false);

    access.canAccessDevDock = true;
    expect(relayOnly()).toBe(false);

    setDevDockUnlocked(true);
    expect(relayOnly()).toBe(true);

    // The switch stays on in storage; losing access alone turns it off.
    access.canAccessDevDock = false;
    expect(relayOnly()).toBe(false);
  });

  it('follows the switch in a development build', () => {
    expect(relayOnly()).toBe(true);
    useDevDockStore.getState().setStreamRelayOnly(false);
    expect(relayOnly()).toBe(false);
  });
});
