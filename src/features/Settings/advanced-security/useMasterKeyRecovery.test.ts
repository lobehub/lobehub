import { createRecoveryCode, parseRecoveryCode } from '@lobechat/device-key';
import { act, renderHook, waitFor } from '@testing-library/react';
import { createElement, type PropsWithChildren } from 'react';
import { SWRConfig } from 'swr';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useUserStore } from '@/store/user';

import { useMasterKeyRecovery } from './useMasterKeyRecovery';

const CODE = createRecoveryCode();

/** What the account has, and what this computer was asked to do. */
const world = vi.hoisted(() => ({
  broken: new Set<string>(),
  failure: undefined as string | undefined,
  kept: new Map<string, string>(),
  /** What the server says. */
  passkeyDomain: undefined as string | undefined,
  passkeys: [] as { id: string; name: string; rpId: string }[],
  /** What asking for a passkey in the app gives. */
  prompt: 'answered',
  prompted: [] as string[][],
  sentAuth: [] as string[],
  shares: [] as string[],
}));

vi.mock('@/services/electron/deviceSecurity', () => ({
  deviceSecurityService: {
    addPasskeyRecovery: async ({ answer }: any) =>
      world.failure
        ? { failure: world.failure }
        : {
            name: 'Phone',
            recovery: { authHash: `auth of ${answer}`, id: 'key_1', kind: 'passkey' },
          },
    createRecoveryCode: async () =>
      world.failure
        ? { failure: world.failure }
        : {
            code: CODE,
            recovery: { authHash: parseRecoveryCode(CODE)!.auth, id: 'code', kind: 'code' },
          },
    readPasskeyAuth: async ({ answer }: any) => ({
      auth: `auth of ${answer}`,
      credentialId: 'key_1',
    }),
    recoverMasterKey: async () =>
      world.failure ? { failure: world.failure } : { share: 'share for here' },
    usePasskey: async ({ passkeys }: any) => {
      world.prompted.push(passkeys.map(({ id }: any) => id));
      return world.prompt === 'answered'
        ? { answer: 'sealed', requestId: 'r', state: 'answered' }
        : { state: world.prompt };
    },
    requestPasskey: async () => ({ confirmCode: '1', encryptionKey: 'k', id: 'r', name: 'desk' }),
  },
}));
vi.mock('@/store/serverConfig', () => ({
  useServerConfigStore: (select: any) =>
    select({ serverConfig: { passkeyDomain: world.passkeyDomain } }),
}));
vi.mock('@/services/passkey', () => ({
  passkeyService: {
    list: async () => {
      if (world.broken.has('passkeys')) throw new Error('unavailable');
      return world.passkeys;
    },
  },
}));
vi.mock('@/services/deviceKey', () => {
  const answer = (name: string) => {
    if (world.broken.has(name)) throw new Error('unavailable');
  };
  return {
    deviceKeyService: {
      addRecovery: async ({ authHash, id }: any) => {
        answer('add');
        world.kept.set(id, authHash);
      },
      createPasskeyRequest: async () => answer('ask'),
      getMasterKey: async () => ({
        masterKeyId: 'id',
        recoveryMethods: [...world.kept.keys()].map((id) => ({
          id,
          kind: id === 'code' ? 'code' : 'passkey',
        })),
        shares: [],
      }),
      openRecovery: async (kind: string, id: string, auth: string) => {
        answer('open');
        world.sentAuth.push(auth);
        return world.kept.get(id) === auth ? { id, kind } : undefined;
      },
      removeRecovery: async (_: string, id: string) => {
        answer('remove');
        world.kept.delete(id);
      },
      shareMasterKey: async (share: string) => {
        answer('share');
        world.shares.push(share);
      },
    },
  };
});

const wrapper = ({ children }: PropsWithChildren) =>
  createElement(SWRConfig, { value: { provider: () => new Map() } }, children);
const render = async () => {
  const { result } = renderHook(() => useMasterKeyRecovery({} as any), { wrapper });
  await waitFor(() => expect(result.current.methods).toBeDefined());
  return result;
};
const settle = <T>(run: () => Promise<T>) => act(run);

describe('useMasterKeyRecovery', () => {
  beforeEach(() => {
    Object.assign(world, {
      broken: new Set(),
      failure: undefined,
      kept: new Map(),
      passkeyDomain: 'example.com',
      passkeys: [
        { id: 'key_1', name: 'Phone', rpId: 'example.com' },
        { id: 'former', name: 'Of the domain before', rpId: 'app.example.com' },
        { id: 'old', name: 'Of no known domain', rpId: '' },
      ],
      prompt: 'answered',
      prompted: [],
      sentAuth: [],
      shares: [],
    });
    useUserStore.setState({ user: { id: 'ada' } } as any);
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  it('should only replace the recovery code once the person has kept the new one', async () => {
    world.kept.set('code', 'old');
    const result = await render();
    const made = (await settle(() => result.current.createCode())) as any;
    expect(made.code).toBe(CODE);
    expect(world.kept.get('code')).toBe('old');
    expect(await settle(() => made.enable())).toBeUndefined();
    expect(world.kept.get('code')).not.toBe('old');
  });

  it('should recover with the code, and send only its first half', async () => {
    const { auth } = parseRecoveryCode(CODE)!;
    world.kept.set('code', auth);
    const result = await render();
    expect(await settle(() => result.current.recoverWithCode(CODE.toLowerCase()))).toBeUndefined();
    expect(world.sentAuth).toEqual([auth]);
    expect(world.shares).toEqual(['share for here']);
  });

  it('should tell a wrong code from an account that does not answer', async () => {
    const result = await render();
    expect(await settle(() => result.current.recoverWithCode('too short'))).toBe('mismatch');
    expect(world.sentAuth).toEqual([]);
    expect(await settle(() => result.current.recoverWithCode(CODE))).toBe('mismatch');
    world.broken.add('open');
    expect(await settle(() => result.current.recoverWithCode(CODE))).toBe('save');
    expect(world.shares).toEqual([]);
  });

  it('should add a passkey and recover with it', async () => {
    const result = await render();
    expect(await settle(() => result.current.addPasskey('r', 'phone'))).toBeUndefined();
    await waitFor(() => expect(result.current.methods).toHaveLength(1));
    expect(await settle(() => result.current.recoverWithPasskey('r', 'other'))).toBe('mismatch');
    expect(await settle(() => result.current.recoverWithPasskey('r', 'phone'))).toBeUndefined();
    expect(world.shares).toHaveLength(1);
  });

  it('should only ask in the app for passkeys that are of use', async () => {
    const result = await render();
    expect(await settle(() => result.current.usePasskeyHere('recover'))).toEqual({
      state: 'unavailable',
    });
    expect(world.prompted).toEqual([]);
    expect(await settle(() => result.current.usePasskeyHere('add'))).toEqual({
      failure: undefined,
      state: 'answered',
    });
    await waitFor(() => expect(result.current.methods).toHaveLength(1));
    expect(await settle(() => result.current.usePasskeyHere('recover'))).toEqual({
      failure: undefined,
      state: 'answered',
    });
    expect(world.shares).toHaveLength(1);
    expect(world.prompted).toEqual([['key_1'], ['key_1']]);
    // Added already.
    expect(await settle(() => result.current.usePasskeyHere('add'))).toEqual({
      state: 'unavailable',
    });
  });

  it('should leave it to the browser when the app cannot ask', async () => {
    const result = await render();
    world.prompt = 'ended';
    expect(await settle(() => result.current.usePasskeyHere('add'))).toEqual({ state: 'ended' });
    world.broken.add('passkeys');
    expect(await settle(() => result.current.usePasskeyHere('add'))).toEqual({
      state: 'unavailable',
    });
    expect(world.kept.size).toBe(0);
  });

  it('should leave it to the browser when the server does not name its domain', async () => {
    world.passkeyDomain = undefined;
    const result = await render();
    expect(await settle(() => result.current.usePasskeyHere('add'))).toEqual({
      state: 'unavailable',
    });
    expect(world.prompted).toEqual([]);
  });

  it('should report what did not work, on this computer or with the account', async () => {
    const result = await render();
    world.failure = 'locked';
    expect(await settle(() => result.current.createCode())).toEqual({ failure: 'locked' });
    expect(await settle(() => result.current.addPasskey('r', 'phone'))).toBe('locked');
    world.failure = undefined;
    world.broken = new Set(['add', 'ask', 'remove']);
    expect(await settle(() => result.current.addPasskey('r', 'phone'))).toBe('save');
    expect(await settle(() => result.current.askForPasskey('add'))).toBeUndefined();
    expect(await settle(() => result.current.remove({ id: 'code', kind: 'code' } as any))).toBe(
      'save',
    );
  });
});
