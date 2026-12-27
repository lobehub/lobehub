'use client';

import { Block, Button, cssVar, Text } from '@lobehub/ui';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';

import ClientError from '@/features/Auth/OAuthConsent/ClientError';

const REASON_KEYS = {
  access_denied: 'authorizeError.reason.access_denied',
  invalid_client: 'authorizeError.reason.invalid_client',
  invalid_redirect_uri: 'authorizeError.reason.invalid_redirect_uri',
  invalid_request: 'authorizeError.reason.invalid_request',
  invalid_scope: 'authorizeError.reason.invalid_scope',
  server_error: 'authorizeError.reason.server_error',
  unauthorized_client: 'authorizeError.reason.unauthorized_client',
} as const;

const isKnownError = (code: string | null): code is keyof typeof REASON_KEYS =>
  !!code && Object.prototype.hasOwnProperty.call(REASON_KEYS, code);

const codeStyle = { fontFamily: cssVar.fontFamilyCode, fontSize: 12, wordBreak: 'break-word' };

/**
 * Where the OIDC provider sends the browser when an authorization request
 * cannot continue (unregistered redirect URI, unknown client, bad parameters).
 * The provider never redirects back to the requesting app in these cases, so
 * this page is the user's only explanation of what happened.
 */
const OAuthAuthorizeError = memo(() => {
  const { t } = useTranslation('oauth');
  const [searchParams] = useSearchParams();

  const error = searchParams.get('error');
  const description = searchParams.get('error_description');
  const reason = isKnownError(error) ? t(REASON_KEYS[error]) : t('authorizeError.reason.unknown');

  return (
    <ClientError
      error={{ message: reason, title: t('authorizeError.title') }}
      extra={
        <>
          {(error || description) && (
            <Block
              gap={6}
              padding={12}
              style={{ textAlign: 'start', width: '100%' }}
              variant={'filled'}
            >
              {error && (
                <Text style={codeStyle as any} type={'secondary'}>
                  {t('authorizeError.code')}: {error}
                </Text>
              )}
              {description && (
                <Text style={codeStyle as any} type={'secondary'}>
                  {description}
                </Text>
              )}
            </Block>
          )}
          <a href="/" style={{ width: '100%' }}>
            <Button block size={'large'}>
              {t('authorizeError.backToHome')}
            </Button>
          </a>
        </>
      }
    />
  );
});

OAuthAuthorizeError.displayName = 'OAuthAuthorizeError';

export default OAuthAuthorizeError;
