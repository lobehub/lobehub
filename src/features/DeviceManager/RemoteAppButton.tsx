'use client';

import { Button, Icon, toast } from '@lobehub/ui';
import { ScreenShareIcon } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { electronStreamingService } from '@/services/electron/streaming';

/**
 * The way into LobeHub Remote, the native Mac app that opens the desktop or one app of the
 * person's other computers in its own window. Shown only where the desktop build ships it.
 */
const RemoteAppButton = memo(() => {
  const { t } = useTranslation('setting');

  const open = async () => {
    const opened = await electronStreamingService.openRemoteApp().catch(() => false);
    if (!opened) toast.error(t('devices.remoteApp.openFailed'));
  };

  return (
    <Button
      icon={<Icon icon={ScreenShareIcon} />}
      style={{ flex: 'none' }}
      title={t('devices.remoteApp.desc')}
      onClick={open}
    >
      {t('devices.remoteApp.title')}
    </Button>
  );
});

RemoteAppButton.displayName = 'RemoteAppButton';

export default RemoteAppButton;
