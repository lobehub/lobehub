'use client';

import { INBOX_SESSION_ID } from '@lobechat/const';
import { lazy, memo, Suspense, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { createStoreUpdater } from 'zustand-utils';

import { useIsMobile } from '@/hooks/useIsMobile';
import { useAgentStore } from '@/store/agent';
import { useGlobalStore } from '@/store/global';
import { useServerConfigStore } from '@/store/serverConfig';
import { serverConfigSelectors } from '@/store/serverConfig/selectors';
import { useUserStore } from '@/store/user';
import { authSelectors } from '@/store/user/selectors';

import ElectronAppStateSync from './ElectronAppStateSync';
import { useUserStateRedirect } from './useUserStateRedirect';

const DeferredStoreInitialization = lazy(() => import('./DeferredStoreInitialization'));

/** Initializes the builtin Inbox agent inside the app tree (`PrePaintSignal`). */
export const BuiltinAgentInitialization = () => {
  const isLogin = useUserStore(authSelectors.isLogin);
  const useInitBuiltinAgent = useAgentStore((s) => s.useInitBuiltinAgent);
  useInitBuiltinAgent(INBOX_SESSION_ID, { isLogin: Boolean(isLogin) });
  return null;
};

const StoreInitialization = memo(() => {
  // prefetch error ns to avoid don't show error content correctly
  useTranslation('error');

  const [isLogin, useInitUserState, userId] = useUserStore((s) => [
    authSelectors.isLogin(s),
    s.useInitUserState,
    s.user?.id,
  ]);

  const { serverConfig } = useServerConfigStore();

  const [useInitSystemStatus, useCheckServerVersion] = useGlobalStore((s) => [
    s.useInitSystemStatus,
    s.useCheckServerVersion,
  ]);

  // init the system preference
  useInitSystemStatus();

  // check server version in desktop app
  useCheckServerVersion();

  // fetch server config
  const useFetchServerConfig = useServerConfigStore((s) => s.useInitServerConfig);
  const configRequest = useFetchServerConfig(userId);
  const userStateError = useUserStore((s) => s.isUserStateInitError);
  useEffect(() => {
    const shell = document.getElementById('home-start');
    if (!shell || (!configRequest?.error && !userStateError)) return;
    const retry = (event: Event) => {
      event.preventDefault();
      if (configRequest?.error) void configRequest.mutate().catch(() => {});
      if (userStateError)
        void useUserStore
          .getState()
          .refreshUserState()
          .catch(() => {});
    };
    shell.addEventListener('retry', retry);
    return () => shell.removeEventListener('retry', retry);
  }, [configRequest, userStateError]);

  // Update NextAuth status
  const useUserStoreUpdater = createStoreUpdater(useUserStore);
  const oAuthSSOProviders = useServerConfigStore(serverConfigSelectors.oAuthSSOProviders);
  useUserStoreUpdater('oAuthSSOProviders', oAuthSSOProviders);

  /**
   * The store function of `isLogin` will both consider the values of `enableAuth` and `isSignedIn`.
   * But during initialization, the value of `enableAuth` might be incorrect cause of the async fetch.
   * So we need to use `isSignedIn` only to determine whether request for the default agent config and user state.
   *
   * IMPORTANT: Explicitly convert to boolean to avoid passing null/undefined downstream,
   * which would cause unnecessary API requests with invalid login state.
   */
  const isLoginOnInit = Boolean(isLogin);

  const onUserStateSuccess = useUserStateRedirect();

  // init user state
  useInitUserState(isLoginOnInit, serverConfig, {
    onSuccess: onUserStateSuccess,
  });

  const useStoreUpdater = createStoreUpdater(useGlobalStore);

  const mobile = useIsMobile();

  useStoreUpdater('isMobile', mobile);

  return (
    <>
      <ElectronAppStateSync />
      <Suspense>
        <DeferredStoreInitialization isLogin={isLoginOnInit} />
      </Suspense>
    </>
  );
});

export default StoreInitialization;
