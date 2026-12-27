'use client';

import { Button } from '@lobehub/ui';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { useInteractionDetails } from './useInteractionDetails';

interface SwitchAccountFormProps {
  disabled?: boolean;
  loading?: boolean;
  /** Called on submit; return `false` to cancel it. */
  onSubmit: () => boolean | void;
  uid: string;
}

/**
 * Signs out and restarts the client's sign-in with the same authorization request, so an
 * authorization page can be finished as another account. Hidden where the server says the
 * authorization cannot be restarted (device-flow sign-ins such as `lh login`).
 */
const SwitchAccountForm = memo<SwitchAccountFormProps>(({ disabled, loading, onSubmit, uid }) => {
  const { t } = useTranslation('oauth');
  // The details the page was rendered from (same SWR key), so every page with this button,
  // business ones included, follows the server's answer.
  const { data } = useInteractionDetails(uid);

  if (!data?.canSwitchAccount) return null;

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
});

SwitchAccountForm.displayName = 'SwitchAccountForm';

export default SwitchAccountForm;
