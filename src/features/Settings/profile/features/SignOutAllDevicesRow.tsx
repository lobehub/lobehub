'use client';

import { Button, confirmModal, toast } from '@lobehub/ui';
import { memo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { userService } from '@/services/user';
import { useUserStore } from '@/store/user';

import ProfileRow from './ProfileRow';

/**
 * Revokes every session of the user, this one included: a stolen cookie is a copy of the
 * current session, so keeping it alive would keep the attacker signed in too.
 */
const SignOutAllDevicesRow = memo(() => {
  const { t } = useTranslation(['auth', 'common']);
  const logout = useUserStore((s) => s.logout);
  const [loading, setLoading] = useState(false);

  const signOutAllDevices = async () => {
    setLoading(true);
    try {
      await userService.signOutAllDevices();
    } catch (error) {
      console.error('Failed to sign out of all devices:', error);
      toast.error(t('profile.signOutAllDevices.error'));
      setLoading(false);
      return;
    }

    // The server already revoked this session; this clears local state and cookies.
    await logout();
  };

  return (
    <ProfileRow
      anchor={'profile-sign-out-all'}
      label={t('profile.signOutAllDevices.label')}
      action={
        <Button
          danger
          loading={loading}
          size="small"
          onClick={() =>
            confirmModal({
              cancelText: t('cancel', { ns: 'common' }),
              content: t('profile.signOutAllDevices.description'),
              okButtonProps: { danger: true },
              okText: t('profile.signOutAllDevices.confirm'),
              onOk: () => void signOutAllDevices(),
              title: t('profile.signOutAllDevices.title'),
            })
          }
        >
          {t('profile.signOutAllDevices.action')}
        </Button>
      }
    />
  );
});

SignOutAllDevicesRow.displayName = 'SignOutAllDevicesRow';

export default SignOutAllDevicesRow;
