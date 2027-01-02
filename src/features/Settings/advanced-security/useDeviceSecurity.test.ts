import type { DeviceKeyStatus } from '@lobechat/electron-client-ipc';
import { act, renderHook, waitFor } from '@testing-library/react';
import { createElement, type PropsWithChildren } from 'react';
import { SWRConfig } from 'swr';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useUserStore } from '@/store/user';

import { useDeviceSecurity } from './useDeviceSecurity';

/** This computer and the account, as the two services see them. */
const world = vi.hoisted(() => ({
  account: [] as string[],
  broken: new Set<string>(),
  key: undefined as string | undefined,
  locked: false,
  missing: false,
  /** What the other app does while the account deletes a registration. */
  whileRemoving: undefined as (() => void) | undefined,
}));

const status = vi.hoisted(() => (): DeviceKeyStatus => {
  const { key, missing } = world;
  if (!key) return { state: 'not-enrolled' };
  if (missing)
    return { problem: 'key-missing', publicKey: key, securityCode: '1', state: 'unavailable' };
  return { enrolledAt: 1, level: 'hardware', publicKey: key, securityCode: '1', state: 'enrolled' };
});

vi.mock('@/services/electron/deviceSecurity', () => {
  const change = (apply: (key?: string) => void) => async (key?: string) => {
    if (world.broken.has('ipc')) throw new Error('no handler');
    if (world.locked) return { failure: 'locked', status: status() };
    apply(key);
    return { status: status() };
  };
  return {
    deviceSecurityService: {
      enroll: change(() => (world.key ??= 'key')),
      getStatus: async () => {
        if (world.broken.has('ipc')) throw new Error('no handler');
        return status();
      },
      prove: async (challenge: string) =>
        world.locked
          ? { failure: 'locked' }
          : { proof: { publicKey: world.key, signature: `${world.key} signed ${challenge}` } },
      remove: change((key) => {
        if (world.key === key) world.key = undefined;
      }),
    },
  };
});

vi.mock('@/services/deviceKey', () => {
  const answer = (name: string) => {
    if (world.broken.has(name)) throw new Error('unavailable');
  };
  return {
    deviceKeyService: {
      createChallenge: async () => 'challenge',
      getMasterKey: async () => ({ masterKeyId: '', recoveryMethods: [], shares: [] }),
      list: async () => {
        answer('list');
        return world.account.map((publicKey) => ({ publicKey }));
      },
      register: async (it: { challenge: string; publicKey: string; signature: string }) => {
        answer('register');
        if (it.signature !== `${it.publicKey} signed ${it.challenge}`) throw new Error('invalid');
        world.account.push(it.publicKey);
      },
      remove: async (key: string) => {
        answer('remove');
        world.account = world.account.filter((it) => it !== key);
        world.whileRemoving?.();
      },
    },
  };
});

const wrapper = ({ children }: PropsWithChildren) =>
  createElement(SWRConfig, { value: { provider: () => new Map() } }, children);
const render = async () => {
  const { result } = renderHook(() => useDeviceSecurity(), { wrapper });
  await waitFor(() => expect(result.current.status).toBeDefined());
  return result;
};

describe('useDeviceSecurity', () => {
  beforeEach(() => {
    Object.assign(world, { account: [], broken: new Set(), key: undefined });
    Object.assign(world, { locked: false, missing: false, whileRemoving: undefined });
    useUserStore.setState({ user: { id: 'ada' } } as any);
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  it('should make the key and register it, and remove both', async () => {
    const result = await render();
    expect(result.current.status?.state).toBe('not-enrolled');

    await act(() => result.current.enroll());
    expect(world.account).toEqual(['key']);
    await waitFor(() => expect(result.current.registered).toBe(true));
    expect(result.current).toMatchObject({ failure: undefined, pending: false });

    await act(() => result.current.remove());
    expect(world).toMatchObject({ account: [], key: undefined });
    expect(result.current.status?.state).toBe('not-enrolled');
  });

  it('should keep the key when registering fails, and register it on the next try', async () => {
    const result = await render();
    world.broken.add('register');
    await act(() => result.current.enroll());
    expect(result.current).toMatchObject({ failure: 'register', status: { state: 'enrolled' } });
    await waitFor(() => expect(result.current.registered).toBe(false));

    world.broken.clear();
    await act(() => result.current.register());
    expect(result.current).toMatchObject({ failure: undefined, registered: true });
    expect(world.account).toEqual(['key']);
  });

  it('should keep the key while its registration cannot be deleted', async () => {
    Object.assign(world, { account: ['key'], key: 'key' });
    const result = await render();
    world.broken.add('remove');
    await act(() => result.current.remove());
    expect(result.current).toMatchObject({ failure: 'unregister', status: { state: 'enrolled' } });
    expect(world.key).toBe('key');
  });

  it('should offer to register again when only the key could not be deleted', async () => {
    Object.assign(world, { account: ['key'], key: 'key', locked: true });
    const result = await render();
    await act(() => result.current.remove());
    expect(result.current).toMatchObject({ failure: 'locked', registered: false });
  });

  it('should delete the registration of a key that is gone', async () => {
    Object.assign(world, { account: ['key'], key: 'key', missing: true });
    const result = await render();
    await act(() => result.current.remove());
    expect(world).toMatchObject({ account: [], key: undefined });
  });

  it('should keep a key that the other app made while the registration was deleted', async () => {
    Object.assign(world, { account: ['key'], key: 'key' });
    world.whileRemoving = () => Object.assign(world, { account: ['new'], key: 'new' });
    const result = await render();
    await act(() => result.current.remove());
    expect(world).toMatchObject({ account: ['new'], key: 'new' });
    expect(result.current.status).toMatchObject({ publicKey: 'new', state: 'enrolled' });
    await waitFor(() => expect(result.current.registered).toBe(true));
  });

  it('should show the key that was registered when the other app replaced it meanwhile', async () => {
    Object.assign(world, { key: 'key' });
    const result = await render();
    await waitFor(() => expect(result.current.registered).toBe(false));
    // Lobot removed and added the computer since the page was shown.
    world.key = 'new';
    await act(() => result.current.register());
    expect(world.account).toEqual(['new']);
    await waitFor(() =>
      expect(result.current.status).toMatchObject({ publicKey: 'new', state: 'enrolled' }),
    );
    await waitFor(() => expect(result.current.registered).toBe(true));
  });

  it('should not register anything when the key cannot be made', async () => {
    const result = await render();
    world.locked = true;
    await act(() => result.current.enroll());
    expect(result.current).toMatchObject({
      failure: 'locked',
      status: { state: 'not-enrolled' },
    });
    expect(world.account).toEqual([]);
  });

  it('should tell an unknown registration from a missing one', async () => {
    Object.assign(world, { broken: new Set(['list']), key: 'key' });
    const result = await render();
    await waitFor(() => expect(result.current.registration.error).toBeDefined());
    expect(result.current.registered).toBeUndefined();

    world.broken.clear();
    await act(async () => void (await result.current.registration.refresh()));
    expect(result.current.registered).toBe(false);
  });

  it('should report when the app itself does not answer, and recover on refresh', async () => {
    world.broken.add('ipc');
    const { result } = renderHook(() => useDeviceSecurity(), { wrapper });
    await waitFor(() => expect(result.current.error).toBeDefined());
    await act(() => result.current.enroll());
    expect(result.current).toMatchObject({ failure: 'failed', pending: false });

    world.broken.clear();
    await act(async () => void (await result.current.refresh()));
    expect(result.current).toMatchObject({ error: undefined, status: { state: 'not-enrolled' } });
  });
});
