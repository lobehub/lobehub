'use client';

import { Button, FluentEmoji, Result, Spin, Text } from '@lobehub/ui';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';

import { ICON_DISPLAY_SIZE } from '@/const/iconSize';

import { resultStyles } from '../resultStyles';
import {
  clearLobeBaseRedirectTx,
  LOBEBASE_OAUTH_MESSAGE_TYPE,
  type LobeBaseRedirectTransaction,
  persistLobeBaseOAuthResult,
  readLobeBaseRedirectTx,
  sanitizeReturnPath,
} from './pkce';

type CallbackStatus = 'desktop_success' | 'error' | 'loading' | 'popup_success' | 'redirecting';

interface InitialCallbackResolution {
  errorMessage: string | null;
  mode: 'desktop' | 'desktop_error' | 'error' | 'popup' | 'redirect';
  redirectTx: LobeBaseRedirectTransaction | null;
  status: CallbackStatus;
}

/**
 * Direct cookie-backed tRPC POST helper so this route stays isolated inside
 * `apps/auth` without pulling `@/libs/trpc/client` (and the full app store) into
 * the auth micro-app bundle.
 */
const postLambdaTrpcMutation = async (
  procedure: string,
  input: Record<string, unknown>,
  extraHeaders?: Record<string, string>,
): Promise<void> => {
  const response = await fetch(`/trpc/lambda/${procedure}`, {
    body: JSON.stringify({ json: input }),
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      ...extraHeaders,
    },
    method: 'POST',
  });

  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as {
      error?: { json?: { message?: string }; message?: string };
    } | null;
    const message = body?.error?.json?.message || body?.error?.message;
    throw new Error(message || `Request failed (${response.status})`);
  }
};

const resolveInitialCallback = (
  searchParams: URLSearchParams,
  missingParamsMessage: string,
): InitialCallbackResolution => {
  const code = searchParams.get('code');
  const state = searchParams.get('state');
  const handoff = searchParams.get('handoff');
  const error = searchParams.get('error');
  const errorDescription = searchParams.get('error_description');
  const redirectTx = state ? readLobeBaseRedirectTx(state) : null;

  if (handoff === 'desktop') {
    if (error) {
      return {
        errorMessage: errorDescription || error,
        mode: 'desktop_error',
        redirectTx: null,
        status: 'error',
      };
    }

    if (!code || !state) {
      return {
        errorMessage: missingParamsMessage,
        mode: 'desktop_error',
        redirectTx: null,
        status: 'error',
      };
    }

    return {
      errorMessage: null,
      mode: 'desktop',
      redirectTx: null,
      status: 'loading',
    };
  }

  if (error) {
    return {
      errorMessage: errorDescription || error,
      mode: 'error',
      redirectTx,
      status: 'error',
    };
  }

  if (!code || !state) {
    return {
      errorMessage: missingParamsMessage,
      mode: 'error',
      redirectTx,
      status: 'error',
    };
  }

  if (redirectTx) {
    return {
      errorMessage: null,
      mode: 'redirect',
      redirectTx,
      status: 'loading',
    };
  }

  return {
    errorMessage: null,
    mode: 'popup',
    redirectTx: null,
    status: 'popup_success',
  };
};

const notifyOpener = (
  payload:
    | { code: string; state: string; type: typeof LOBEBASE_OAUTH_MESSAGE_TYPE }
    | { error: string; state?: string; type: typeof LOBEBASE_OAUTH_MESSAGE_TYPE },
) => {
  persistLobeBaseOAuthResult(payload);
  if (window.opener) {
    window.opener.postMessage(payload, window.location.origin);
  }
};

const LobeBaseOAuthCallbackPage = () => {
  const { t } = useTranslation('oauth');
  const [searchParams] = useSearchParams();
  const [initial] = useState(() =>
    resolveInitialCallback(searchParams, t('lobebase.callback.missingParams')),
  );
  const [status, setStatus] = useState<CallbackStatus>(initial.status);
  const [errorMessage, setErrorMessage] = useState<string | null>(initial.errorMessage);
  const [countdown, setCountdown] = useState(2);
  const handledRef = useRef(false);

  useEffect(() => {
    if (handledRef.current) return;
    handledRef.current = true;

    const code = searchParams.get('code');
    const state = searchParams.get('state');

    if (initial.mode === 'desktop_error') {
      if (state) {
        void postLambdaTrpcMutation('aiProvider.submitLobeBaseOAuthHandoff', {
          error: initial.errorMessage || t('lobebase.callback.errorTitle'),
          state,
        }).catch(() => {
          // Best-effort error handoff so Desktop stops polling promptly.
        });
      }
      return;
    }

    if (initial.mode === 'error') {
      if (state && initial.redirectTx) {
        clearLobeBaseRedirectTx(state);
      }
      notifyOpener({
        error: initial.errorMessage || t('lobebase.callback.errorTitle'),
        state: state || undefined,
        type: LOBEBASE_OAUTH_MESSAGE_TYPE,
      });
      return;
    }

    if (initial.mode === 'desktop' && code && state) {
      void postLambdaTrpcMutation('aiProvider.submitLobeBaseOAuthHandoff', { code, state })
        .then(() => {
          setStatus('desktop_success');
        })
        .catch((err: unknown) => {
          setStatus('error');
          setErrorMessage(err instanceof Error ? err.message : t('lobebase.callback.errorTitle'));
        });
      return;
    }

    if (initial.mode === 'redirect' && initial.redirectTx && code && state) {
      clearLobeBaseRedirectTx(state);
      const { callbackUrl, codeVerifier, returnPath, workspaceId } = initial.redirectTx;
      void postLambdaTrpcMutation(
        'aiProvider.exchangeLobeBaseOAuthCode',
        { callbackUrl, code, codeVerifier },
        workspaceId ? { 'X-Workspace-Id': workspaceId } : undefined,
      )
        .then(() => {
          setStatus('redirecting');
          window.location.replace(sanitizeReturnPath(returnPath));
        })
        .catch((err: unknown) => {
          setStatus('error');
          setErrorMessage(err instanceof Error ? err.message : t('lobebase.callback.errorTitle'));
        });
      return;
    }

    if (initial.mode === 'popup' && code && state) {
      notifyOpener({
        code,
        state,
        type: LOBEBASE_OAUTH_MESSAGE_TYPE,
      });
    }
  }, [initial, searchParams, t]);

  useEffect(() => {
    if (status !== 'popup_success') return;

    let timeLeft = 2;
    const timer = setInterval(() => {
      timeLeft -= 1;
      setCountdown(timeLeft);
      if (timeLeft <= 0) {
        clearInterval(timer);
        window.close();
      }
    }, 1000);

    return () => clearInterval(timer);
  }, [status]);

  if (status === 'loading' || status === 'redirecting') {
    return (
      <Result
        className={resultStyles.fullWidthSubTitle}
        icon={<Spin size="large" />}
        status="info"
        subTitle={
          <Text
            align="center"
            as="span"
            fontSize={16}
            style={{ display: 'block' }}
            type="secondary"
          >
            {status === 'redirecting'
              ? t('lobebase.callback.redirecting')
              : t('lobebase.callback.completing')}
          </Text>
        }
        title={
          <Text fontSize={28} weight={'bold'}>
            {t('lobebase.callback.completing')}
          </Text>
        }
      />
    );
  }

  if (status === 'error') {
    const isRedirectError = Boolean(initial.redirectTx);
    return (
      <Result
        className={resultStyles.fullWidthSubTitle}
        icon={<FluentEmoji emoji={'🥵'} size={ICON_DISPLAY_SIZE.xxxl} type={'anim'} />}
        status="error"
        extra={
          isRedirectError ? (
            <Button
              onClick={() => {
                window.location.href = sanitizeReturnPath(initial.redirectTx!.returnPath);
              }}
            >
              {t('lobebase.callback.back')}
            </Button>
          ) : (
            <Button
              onClick={() => {
                window.close();
              }}
            >
              {t('lobebase.callback.closeWindow')}
            </Button>
          )
        }
        subTitle={
          <Text
            align="center"
            as="span"
            fontSize={16}
            style={{ display: 'block' }}
            type="secondary"
          >
            {errorMessage || t('lobebase.callback.errorTitle')}
          </Text>
        }
        title={
          <Text fontSize={28} weight={'bold'}>
            {t('lobebase.callback.errorTitle')}
          </Text>
        }
      />
    );
  }

  return (
    <Result
      className={resultStyles.fullWidthSubTitle}
      icon={<FluentEmoji emoji={'✅'} size={ICON_DISPLAY_SIZE.xxxl} type={'anim'} />}
      status="success"
      subTitle={
        <Text align="center" as="span" fontSize={16} style={{ display: 'block' }} type="secondary">
          {status === 'desktop_success'
            ? t('lobebase.callback.desktopSuccess')
            : t('success.subTitleWithCountdown', {
                countdown,
                defaultValue: `You may close this page. Auto-closing in ${countdown}s...`,
              })}
        </Text>
      }
      title={
        <Text fontSize={32} weight={'bold'}>
          {t('success.title')}
        </Text>
      }
    />
  );
};

export default LobeBaseOAuthCallbackPage;
