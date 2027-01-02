import type { MasterKeyShare } from '@lobechat/electron-client-ipc';
import { act, renderHook, waitFor } from '@testing-library/react';
import { createElement, type PropsWithChildren } from 'react';
import { SWRConfig } from 'swr';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useUserStore } from '@/store/user';

import { useMasterKey } from './useMasterKey';

/** The account's master key, and what this computer can do with it. */
const world = vi.hoisted(() => ({
  broken: new Set<string>(),
  failure: undefined as 'failed' | 'locked' | undefined,
  made: 0,
  recoveryMethods: [] as { id: string; kind: string }[],
  shares: [] as MasterKeyShare[],
}));

const share = vi.hoisted(() => (id: string, publicKey: string, sealedBy = 'here') => ({
  masterKeyId: id,
  publicKey,
  sealed: `${id} for ${publicKey}`,
  sealedBy,
  signature: '',
}));

vi.mock('@/services/electron/deviceSecurity', () => ({
  deviceSecurityService: {
    checkMasterKey: async (user?: string, it?: MasterKeyShare) => ({
      failure: user === 'ada' && it?.publicKey === 'here' ? world.failure : 'failed',
    }),
    createMasterKey: async () =>
      world.failure ? { failure: world.failure } : { share: share(`new ${++world.made}`, 'here') },
    shareMasterKey: async (_: string, own: MasterKeyShare, device: { publicKey: string }) => ({
      share: share(own.masterKeyId, device.publicKey),
    }),
  },
}));

vi.mock('@/services/deviceKey', () => {
  const answer = (name: string) => {
    if (world.broken.has(name)) throw new Error('unavailable');
  };
  return {
    deviceKeyService: {
      createMasterKey: async (it: MasterKeyShare) => {
        answer('create');
        if (world.shares.length + world.recoveryMethods.length === 0) world.shares = [it];
      },
      getMasterKey: async () => {
        answer('get');
        const { recoveryMethods, shares } = world;
        const masterKeyId = shares[0]?.masterKeyId ?? (recoveryMethods.length > 0 ? 'old' : '');
        return { masterKeyId, recoveryMethods, shares };
      },
      removeMasterKey: async (id: string) => {
        answer('remove');
        world.shares = world.shares.filter((it) => it.masterKeyId !== id);
        if (id === 'old') world.recoveryMethods = [];
      },
      shareMasterKey: async (it: MasterKeyShare) => {
        answer('share');
        world.shares = [...world.shares, it];
      },
    },
  };
});

const wrapper = ({ children }: PropsWithChildren) =>
  createElement(SWRConfig, { value: { provider: () => new Map() } }, children);
const render = async (state: string) => {
  const { result } = renderHook(() => useMasterKey('here'), { wrapper });
  await waitFor(() => expect(result.current.state).toBe(state));
  return result;
};

describe('useMasterKey', () => {
  beforeEach(() => {
    Object.assign(world, {
      broken: new Set(),
      failure: undefined,
      made: 0,
      recoveryMethods: [],
      shares: [],
    });
    useUserStore.setState({ user: { id: 'ada' } } as any);
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  it('should make the master key, then give it to another device', async () => {
    const result = await render('none');
    await act(() => result.current.create());
    await waitFor(() => expect(result.current.state).toBe('ready'));
    expect(result.current).toMatchObject({ failure: undefined, pending: false, solelyHere: true });

    await act(() => result.current.share({ publicKey: 'laptop' } as any));
    expect(world.shares).toEqual([share('new 1', 'here'), share('new 1', 'laptop')]);
    expect(result.current.solelyHere).toBe(false);
  });

  it('should wait for another device, and say which one gave it the key', async () => {
    world.shares = [share('old', 'laptop', 'laptop')];
    const result = await render('waiting');
    expect(result.current.solelyHere).toBe(false);

    world.shares = [...world.shares, share('old', 'here', 'laptop')];
    await act(() => result.current.refresh());
    await waitFor(() => expect(result.current.state).toBe('ready'));
    expect(result.current.sealedBy).toBe('laptop');
  });

  it('should show the master key of the device that was faster', async () => {
    const result = await render('none');
    world.shares = [share('old', 'laptop', 'laptop')];
    await act(() => result.current.create());
    expect(result.current).toMatchObject({ failure: undefined, state: 'waiting' });
  });

  it('should tell a share that does not open from none', async () => {
    Object.assign(world, { failure: 'locked', shares: [share('old', 'here')] });
    const result = await render('broken');
    expect(result.current.checkFailure).toBe('locked');
  });

  it('should replace the master key for everyone on a reset', async () => {
    world.shares = [share('old', 'laptop', 'laptop'), share('old', 'here', 'laptop')];
    const result = await render('ready');
    await act(() => result.current.reset());
    expect(world.shares).toEqual([share('new 1', 'here')]);
  });

  it('should tell a master key that is only kept for recovery from none, and replace it', async () => {
    world.recoveryMethods = [{ id: 'code', kind: 'code' }];
    const result = await render('waiting');
    expect(result.current).toMatchObject({ onDevices: false, recoverable: true });
    await act(() => result.current.reset());
    expect(world.shares).toEqual([share('new 1', 'here')]);
    expect(result.current).toMatchObject({ onDevices: true, recoverable: false });
  });

  it('should keep the old master key when no new one can be made', async () => {
    world.shares = [share('old', 'laptop', 'laptop')];
    const result = await render('waiting');
    world.failure = 'locked';
    await act(() => result.current.reset());
    expect(result.current.failure).toBe('locked');
    expect(world.shares).toHaveLength(1);
  });

  it('should report a master key that the account did not take, and allow another try', async () => {
    const result = await render('none');
    world.broken.add('create');
    await act(() => result.current.create());
    expect(result.current).toMatchObject({ failure: 'save', pending: false, state: 'none' });
    world.broken.clear();
    await act(() => result.current.create());
    expect(result.current.failure).toBeUndefined();
    expect(world.shares).toHaveLength(1);
  });

  it('should not take a failed request for an account without a master key', async () => {
    world.broken.add('get');
    await render('load-failed');
  });
});
