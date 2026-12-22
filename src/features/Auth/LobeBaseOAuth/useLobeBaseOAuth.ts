'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

import { getBusinessTrpcHeaders } from '@/business/client/trpc-headers';
import { isDesktop } from '@/const/version';
import { aiProviderService } from '@/services/aiProvider';
import { electronSystemService } from '@/services/electron/system';
import { useAiInfraStore } from '@/store/aiInfra';
import { useElectronStore } from '@/store/electron';
import { electronSyncSelectors } from '@/store/electron/selectors';

import {
  buildLobeBaseAuthorizeUrl,
  clearLobeBaseOAuthResult,
  DEFAULT_LOBEBASE_OAUTH_BASE_URL,
  generateLobeBasePKCEParams,
  getLobeBaseOAuthResultStorageKey,
  LOBEBASE_DESKTOP_HANDOFF_CLIENT,
  LOBEBASE_OAUTH_CALLBACK_PATH,
  type LobeBaseOAuthHandoffPayload,
  readLobeBaseOAuthResult,
  resolveLobeBaseOAuthHandoffPayload,
  saveLobeBaseRedirectTx,
} from './pkce';

const POPUP_TIMEOUT_MS = 5 * 60 * 1000;
const POPUP_MONITOR_INTERVAL_MS = 500;
const POPUP_CLOSE_GRACE_MS = 1500;
const DESKTOP_POLL_INTERVAL_MS = 1500;

export type LobeBaseOAuthErrorCode = 'error' | 'popupClosed' | 'timeout';

export interface LobeBaseOAuthResult {
  keyId?: string;
  keyName?: string;
  organizationId?: string;
  organizationName?: string;
}

export interface UseLobeBaseOAuthOptions {
  onError?: (code: LobeBaseOAuthErrorCode, detail?: string) => void;
  onSuccess?: (result: LobeBaseOAuthResult) => void | Promise<void>;
}

const waitForWebPopupResult = (
  popup: Window,
  state: string,
  signal: AbortSignal,
): Promise<{ code: string; state: string }> =>
  new Promise((resolve, reject) => {
    let checkClosed: ReturnType<typeof setInterval> | undefined;
    let fallbackPolling: ReturnType<typeof setInterval> | undefined;
    let closeGraceTimer: ReturnType<typeof setTimeout> | undefined;

    const cleanup = () => {
      window.removeEventListener('message', onMessage);
      window.removeEventListener('storage', onStorage);
      signal.removeEventListener('abort', onAbort);
      clearTimeout(timeoutTimer);
      if (checkClosed) clearInterval(checkClosed);
      if (fallbackPolling) clearInterval(fallbackPolling);
      if (closeGraceTimer) clearTimeout(closeGraceTimer);
      clearLobeBaseOAuthResult(state);
    };

    const fail = (code: LobeBaseOAuthErrorCode, detail?: string) => {
      cleanup();
      reject(Object.assign(new Error(detail || code), { oauthErrorCode: code }));
    };

    const onAbort = () => fail('popupClosed');

    const settle = (payload: LobeBaseOAuthHandoffPayload) => {
      if ('code' in payload) {
        cleanup();
        resolve({ code: payload.code, state: payload.state });
        return;
      }

      try {
        popup.close();
      } catch {
        // Ignore cross-origin close failures under COOP.
      }
      fail('error', payload.error);
    };

    const handlePayload = (payload: LobeBaseOAuthHandoffPayload | null): boolean => {
      if (!payload) return false;
      if (payload.state && payload.state !== state) return false;
      settle(payload);
      return true;
    };

    const flushStoredResult = () => handlePayload(readLobeBaseOAuthResult(state));

    const startStoragePolling = () => {
      if (fallbackPolling) return;
      fallbackPolling = setInterval(() => {
        flushStoredResult();
      }, POPUP_MONITOR_INTERVAL_MS);
    };

    const handlePopupClosed = () => {
      if (closeGraceTimer) return;
      if (checkClosed) {
        clearInterval(checkClosed);
        checkClosed = undefined;
      }

      if (flushStoredResult()) return;
      startStoragePolling();

      closeGraceTimer = setTimeout(() => {
        if (flushStoredResult()) return;
        fail('popupClosed');
      }, POPUP_CLOSE_GRACE_MS);
    };

    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      handlePayload(resolveLobeBaseOAuthHandoffPayload(event.data));
    };

    const onStorage = (event: StorageEvent) => {
      if (event.storageArea !== localStorage) return;
      if (event.key !== getLobeBaseOAuthResultStorageKey(state)) return;

      if (!event.newValue) {
        flushStoredResult();
        return;
      }

      try {
        handlePayload(resolveLobeBaseOAuthHandoffPayload(JSON.parse(event.newValue)));
      } catch {
        // Ignore malformed storage values and keep waiting.
      }
    };

    const timeoutTimer = setTimeout(() => {
      fail('timeout');
    }, POPUP_TIMEOUT_MS);

    signal.addEventListener('abort', onAbort, { once: true });
    window.addEventListener('message', onMessage);
    window.addEventListener('storage', onStorage);

    if (flushStoredResult()) return;

    checkClosed = setInterval(() => {
      try {
        if (popup.closed) {
          handlePopupClosed();
        }
      } catch {
        // COOP on the authorization origin can sever popup access; fall back to localStorage polling.
        if (checkClosed) {
          clearInterval(checkClosed);
          checkClosed = undefined;
        }
        startStoragePolling();
      }
    }, POPUP_MONITOR_INTERVAL_MS);
  });

const pollDesktopHandoff = async (
  remoteServerUrl: string,
  state: string,
  signal: AbortSignal,
): Promise<{ code: string; state: string }> => {
  const deadline = Date.now() + POPUP_TIMEOUT_MS;
  const endpoint = `${remoteServerUrl.replace(/\/+$/, '')}/oidc/handoff?id=${encodeURIComponent(
    state,
  )}&client=${encodeURIComponent(LOBEBASE_DESKTOP_HANDOFF_CLIENT)}`;

  while (Date.now() < deadline) {
    if (signal.aborted) {
      throw Object.assign(new Error('popupClosed'), { oauthErrorCode: 'popupClosed' as const });
    }

    try {
      const response = await fetch(endpoint, { cache: 'no-store', signal });
      if (response.ok) {
        const json = (await response.json().catch(() => null)) as {
          data?: { payload?: { code?: string; error?: string; state?: string } };
        } | null;
        const payload = json?.data?.payload;
        if (payload?.state === state) {
          if (typeof payload.error === 'string' && payload.error) {
            throw Object.assign(new Error(payload.error), { oauthErrorCode: 'error' as const });
          }
          if (typeof payload.code === 'string' && payload.code) {
            return { code: payload.code, state };
          }
        }
      }
    } catch (error) {
      if (signal.aborted) {
        throw Object.assign(new Error('popupClosed'), { oauthErrorCode: 'popupClosed' as const });
      }
      if ((error as { oauthErrorCode?: LobeBaseOAuthErrorCode })?.oauthErrorCode) {
        throw error;
      }
      // Transient network errors retry on the next tick until timeout or abort.
    }

    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, DESKTOP_POLL_INTERVAL_MS);
      signal.addEventListener(
        'abort',
        () => {
          clearTimeout(timer);
          resolve();
        },
        { once: true },
      );
    });
  }

  throw Object.assign(new Error('timeout'), { oauthErrorCode: 'timeout' as const });
};

const refreshLobeBaseProviderStore = async () => {
  const store = useAiInfraStore.getState();
  // refreshAiProviderList revalidates the provider list (so EnableSwitch reflects enabled=true)
  // and refreshes runtimeState; refreshAiProviderDetail is only needed when a detail view is open.
  await store.refreshAiProviderList();
  if (store.activeAiProvider) {
    await store.refreshAiProviderDetail();
  }
};

export const useLobeBaseOAuth = ({ onError, onSuccess }: UseLobeBaseOAuthOptions = {}) => {
  const [isConnecting, setIsConnecting] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(
    () => () => {
      abortRef.current?.abort();
    },
    [],
  );

  const connect = useCallback(async () => {
    if (isConnecting || typeof window === 'undefined') return;

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setIsConnecting(true);

    // Open the popup synchronously inside the click handler so browser popup blockers allow it.
    const popup = isDesktop
      ? null
      : window.open(
          'about:blank',
          'lobebase_oauth',
          'width=560,height=720,scrollbars=yes,resizable=yes',
        );

    try {
      const [pkce, config] = await Promise.all([
        generateLobeBasePKCEParams(),
        aiProviderService
          .getLobeBaseOAuthConfig()
          .catch(() => ({ authorizeBaseUrl: DEFAULT_LOBEBASE_OAUTH_BASE_URL })),
      ]);

      const authorizeBaseUrl = config.authorizeBaseUrl || DEFAULT_LOBEBASE_OAUTH_BASE_URL;

      if (isDesktop) {
        const remoteServerUrl = electronSyncSelectors
          .remoteServerUrl(useElectronStore.getState())
          ?.trim();
        if (!remoteServerUrl) {
          await electronSystemService.openExternalLink(authorizeBaseUrl);
          return;
        }

        const callbackUrl = `${remoteServerUrl.replace(/\/+$/, '')}${LOBEBASE_OAUTH_CALLBACK_PATH}?handoff=desktop`;
        const authUrl = buildLobeBaseAuthorizeUrl({
          authorizeBaseUrl,
          callbackUrl,
          codeChallenge: pkce.codeChallenge,
          state: pkce.state,
        });

        await electronSystemService.openExternalLink(authUrl);
        const { code } = await pollDesktopHandoff(remoteServerUrl, pkce.state, controller.signal);
        const result = await aiProviderService.exchangeLobeBaseOAuthCode({
          callbackUrl,
          code,
          codeVerifier: pkce.codeVerifier,
        });

        await refreshLobeBaseProviderStore();
        await onSuccess?.(result);
        return;
      }

      const callbackUrl = `${window.location.origin}${LOBEBASE_OAUTH_CALLBACK_PATH}`;
      const authUrl = buildLobeBaseAuthorizeUrl({
        authorizeBaseUrl,
        callbackUrl,
        codeChallenge: pkce.codeChallenge,
        state: pkce.state,
      });

      clearLobeBaseOAuthResult(pkce.state);

      if (!popup) {
        // Popup blocked: fall back to same-tab redirect and preserve the active workspace scope
        // so the callback page writes the key to the right workspace/personal row.
        const businessHeaders = await getBusinessTrpcHeaders();
        const workspaceId = businessHeaders['X-Workspace-Id'];
        saveLobeBaseRedirectTx({
          callbackUrl,
          codeVerifier: pkce.codeVerifier,
          returnPath: `${window.location.pathname}${window.location.search}${window.location.hash}`,
          state: pkce.state,
          ...(workspaceId ? { workspaceId } : {}),
        });
        window.location.assign(authUrl);
        return;
      }

      popup.location.href = authUrl;

      const { code } = await waitForWebPopupResult(popup, pkce.state, controller.signal);
      const result = await aiProviderService.exchangeLobeBaseOAuthCode({
        callbackUrl,
        code,
        codeVerifier: pkce.codeVerifier,
      });

      await refreshLobeBaseProviderStore();
      await onSuccess?.(result);
    } catch (error) {
      try {
        if (popup && !popup.closed) popup.close();
      } catch {
        // Ignore cross-origin close errors.
      }

      if (controller.signal.aborted) return;

      const oauthCode = (error as { oauthErrorCode?: LobeBaseOAuthErrorCode })?.oauthErrorCode;
      const detail = error instanceof Error ? error.message : undefined;
      onError?.(oauthCode || 'error', detail);
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
        setIsConnecting(false);
      }
    }
  }, [isConnecting, onError, onSuccess]);

  return { connect, isConnecting };
};
