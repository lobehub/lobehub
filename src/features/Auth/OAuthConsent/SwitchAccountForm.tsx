'use client';

import { Button } from '@lobehub/ui';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { findAppSignIn } from '@/utils/oidcAppSignIn';

interface SwitchAccountFormProps {
  clientId: string;
  disabled?: boolean;
  loading?: boolean;
  /** Called on submit; return `false` to cancel it. */
  onSubmit: () => boolean | void;
  uid: string;
}

/** Whether the client offers "Use another account" on its authorization pages. */
export const canSwitchAccount = (clientId: string) =>
  // An app with its own sign-in pages may have no account switcher, so its pages offer one.
  !!findAppSignIn(clientId);

/** Signs out and restarts the client's sign-in with the same authorization request. */
const SwitchAccountForm = memo<SwitchAccountFormProps>(
  ({ clientId, disabled, loading, onSubmit, uid }) => {
    const { t } = useTranslation('oauth');

    if (!canSwitchAccount(clientId)) return null;

    return (
      <form
        action={`/oidc/app-sign-in/${encodeURIComponent(uid)}/switch-account`}
        method="post"
        style={{ width: '100%' }}
        onSubmit={(event) => {
          if (onSubmit() === false) event.preventDefault();
        }}
      >
        <Button
          block
          data-testid="oauth-switch-account"
          disabled={disabled}
          htmlType="submit"
          loading={loading}
          size="large"
          variant="text"
        >
          {t('login.switchAccount')}
        </Button>
      </form>
    );
  },
);

SwitchAccountForm.displayName = 'SwitchAccountForm';

export default SwitchAccountForm;
