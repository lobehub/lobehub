'use client';

import { Block, Button, Flexbox, Input, Text } from '@lobehub/ui';
import { memo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';

import SwitchAccountForm from '../SwitchAccountForm';
import { accessCodeErrorOf } from './accessCodeView';

export interface AccessCodeActionsProps {
  clientId: string;
  /**
   * Show the deny button under a `primary` form. A deployment can turn it off when "Use another
   * account" should be the only way out. Defaults to `true`.
   */
  showDeny?: boolean;
  uid: string;
  /**
   * `primary`: the code is the only way in, so it gets the full-width form and, unless
   * `showDeny` is off, a deny button.
   * `alternative`: the page leads with something else; the code is a compact outlined row under
   * it, and switching account is the only way out.
   */
  variant?: 'alternative' | 'primary';
}

const ERROR_ID = 'oauth-access-code-error';

/**
 * The invite-code form of a gated client's access page, with "Use another account" below it.
 * Submitting a code re-runs consent; a rejected code comes back with its reason.
 */
const AccessCodeActions = memo<AccessCodeActionsProps>(
  ({ clientId, showDeny = true, uid, variant = 'primary' }) => {
    const { t } = useTranslation('oauth');
    const [searchParams] = useSearchParams();
    const submittedError = accessCodeErrorOf(searchParams.get('accessError'));

    const [code, setCode] = useState('');
    // The error belongs to the rejected code; editing the field starts a new attempt.
    const [edited, setEdited] = useState(false);
    const [isLoading, setIsLoading] = useState(false);
    const [isSwitching, setIsSwitching] = useState(false);
    const consentInputRef = useRef<HTMLInputElement>(null);

    const error = edited ? undefined : submittedError;
    const isBusy = isLoading || isSwitching;
    const isPrimary = variant === 'primary';

    const codeInput = (
      <Input
        aria-describedby={error ? ERROR_ID : undefined}
        aria-invalid={!!error}
        aria-label={t('consent.accessCode.placeholder')}
        autoFocus={isPrimary}
        data-testid="oauth-access-code"
        name="accessCode"
        placeholder={t('consent.accessCode.placeholder')}
        size={'large'}
        style={isPrimary ? undefined : { flex: 1, minWidth: 0 }}
        value={code}
        onChange={(event) => {
          setCode(event.target.value);
          setEdited(true);
        }}
      />
    );
    const errorText = error && (
      <Text id={ERROR_ID} role={'alert'} type={'danger'}>
        {t(`consent.accessCode.error.${error}`)}
      </Text>
    );
    const submitButton = (
      <Button
        block={isPrimary}
        data-testid="oauth-access-code-submit"
        disabled={!code.trim() || isSwitching}
        htmlType="submit"
        loading={isLoading}
        size={'large'}
        variant={isPrimary ? 'primary' : undefined}
        onClick={() => {
          if (consentInputRef.current) consentInputRef.current.value = 'accept';
        }}
      >
        {t('consent.accessCode.submit')}
      </Button>
    );

    return (
      <Flexbox gap={12} width={'100%'}>
        <form
          action="/oidc/consent"
          method="post"
          style={{ width: '100%' }}
          onSubmit={(event) => {
            if (isBusy) {
              event.preventDefault();
              return;
            }
            if (consentInputRef.current?.value === 'accept' && !code.trim()) {
              event.preventDefault();
              return;
            }
            setIsLoading(true);
          }}
        >
          <input name="uid" type="hidden" value={uid} />
          <input defaultValue="accept" name="consent" ref={consentInputRef} type="hidden" />
          {isPrimary ? (
            <Flexbox gap={12}>
              {codeInput}
              {errorText}
              {submitButton}
              {showDeny && (
                <Button
                  block
                  data-testid="oauth-consent-deny"
                  disabled={isBusy}
                  htmlType="submit"
                  size={'large'}
                  onClick={() => {
                    if (consentInputRef.current) consentInputRef.current.value = 'deny';
                  }}
                >
                  {t('consent.buttons.deny')}
                </Button>
              )}
            </Flexbox>
          ) : (
            <Block gap={12} padding={16} variant={'outlined'}>
              <Text weight={500}>{t('consent.accessCode.or')}</Text>
              <Flexbox horizontal gap={8}>
                {codeInput}
                {submitButton}
              </Flexbox>
              {errorText}
            </Block>
          )}
        </form>
        <SwitchAccountForm
          clientId={clientId}
          disabled={isLoading}
          loading={isSwitching}
          uid={uid}
          onSubmit={() => {
            if (isBusy) return false;
            setIsSwitching(true);
          }}
        />
      </Flexbox>
    );
  },
);

AccessCodeActions.displayName = 'AccessCodeActions';

export default AccessCodeActions;
