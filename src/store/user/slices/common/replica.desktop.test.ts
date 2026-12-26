/**
 * @vitest-environment happy-dom
 *
 * On desktop the user bootstrap persists (credential sections of `settings`
 * stripped), so the next launch opens the app from it while the request runs.
 */
import type { UserInitializationState } from '@lobechat/types';
import { cleanup, renderHook, waitFor } from '@testing-library/react';
import type { PropsWithChildren } from 'react';
import { createElement } from 'react';
import { SWRConfig } from 'swr';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { cacheScope } from '@/libs/replica';
import { userService } from '@/services/user';
import { useUserStore } from '@/store/user';
import { type GlobalServerConfig } from '@/types/serverConfig';

import { initialCommonState } from './initialState';
import { createUserStateResource, USER_STATE_KEY } from './projection';

vi.mock('@lobechat/const', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  isDesktop: true,
}));

const wrapper = ({ children }: PropsWithChildren) =>
  createElement(
    SWRConfig,
    { value: { dedupingInterval: 0, provider: () => new Map(), shouldRetryOnError: false } },
    children,
  );

const payload = (userId: string): UserInitializationState =>
  ({
    isFreePlan: false,
    preference: {},
    settings: {
      // A timezone keeps the success handler from writing a detected one back.
      general: { fontSize: 15, timezone: 'UTC' },
      keyVaults: { openai: { apiKey: 'sk-secret' } },
      market: { accessToken: 'market-token' },
    },
    userId,
  }) as unknown as UserInitializationState;

const storage = () => createUserStateResource().storage!;
const rowOf = (userId: string) => ({ queryKey: USER_STATE_KEY, scope: `${userId}:*` });

/** Never-resolving fetch: what the store holds can only have come from storage. */
const pending = () => new Promise<never>(() => {});

describe('user bootstrap replica on desktop', () => {
  const useScope = (scope: string) => {
    vi.spyOn(cacheScope, 'get').mockReturnValue(scope);
    vi.spyOn(cacheScope, 'use').mockReturnValue(scope);
    vi.spyOn(cacheScope, 'canPersist').mockReturnValue(true);
  };

  beforeEach(() => {
    localStorage.clear();
    useUserStore.setState({ ...initialCommonState });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  const renderSync = () =>
    renderHook(() => useUserStore((s) => s.useInitUserState)(true, {} as GlobalServerConfig), {
      wrapper,
    });

  it('persists the confirmed payload without its credential sections', async () => {
    useScope('user-a:personal');
    vi.spyOn(userService, 'getUserState').mockResolvedValue(payload('user-a'));

    renderSync();

    await waitFor(async () => expect(await storage().get(rowOf('user-a'))).toBeDefined());
    const stored = (await storage().get(rowOf('user-a')))!.data;
    expect(stored.settings).toEqual({ general: { fontSize: 15, timezone: 'UTC' } });
    expect(stored.isFreePlan).toBe(false);
    // Memory keeps the whole response.
    expect(useUserStore.getState().settings.keyVaults).toEqual({ openai: { apiKey: 'sk-secret' } });
  });

  it('opens from the persisted payload while the request is still in flight', async () => {
    useScope('user-b:ws-1');
    await storage().set(rowOf('user-b'), { data: payload('user-b'), updatedAt: Date.now() });
    vi.spyOn(userService, 'getUserState').mockImplementation(pending);

    renderSync();

    await waitFor(() => expect(useUserStore.getState().isUserStateInit).toBe(true));
    expect(useUserStore.getState().user?.id).toBe('user-b');
    expect(useUserStore.getState().settings.general).toEqual({ fontSize: 15, timezone: 'UTC' });
  });

  it('never opens from another identity’s persisted payload', async () => {
    useScope('user-c:personal');
    await storage().set(rowOf('user-other'), {
      data: payload('user-other'),
      updatedAt: Date.now(),
    });
    vi.spyOn(userService, 'getUserState').mockImplementation(pending);

    renderSync();
    await new Promise((settle) => setImmediate(settle));

    expect(useUserStore.getState().isUserStateInit).toBe(false);
  });

  it('drops the persisted payload of an identity that signs out', async () => {
    useScope('user-d:personal');
    vi.spyOn(userService, 'getUserState').mockResolvedValue(payload('user-d'));
    renderSync();
    await waitFor(async () => expect(await storage().get(rowOf('user-d'))).toBeDefined());

    await useUserStore.getState().clearPersistedUserState('user-d');

    expect(await storage().get(rowOf('user-d'))).toBeUndefined();
  });
});
