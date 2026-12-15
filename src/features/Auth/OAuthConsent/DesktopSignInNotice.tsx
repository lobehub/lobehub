'use client';

import { Alert } from '@lobehub/ui';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

interface DesktopSignInNoticeProps {
  clientDisplayName: string;
}

/**
 * A desktop app's sign-in can be started by any page that opens this link, so the user is told to
 * go on only if they started it from the app themselves.
 */
const DesktopSignInNotice = memo<DesktopSignInNoticeProps>(({ clientDisplayName }) => {
  const { t } = useTranslation('oauth');

  return (
    <Alert
      showIcon
      description={t('desktop.notice', { clientName: clientDisplayName })}
      type={'warning'}
    />
  );
});

DesktopSignInNotice.displayName = 'DesktopSignInNotice';

export default DesktopSignInNotice;
