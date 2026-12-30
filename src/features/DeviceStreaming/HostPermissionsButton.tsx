'use client';

import { Button, toast } from '@lobehub/ui';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { electronStreamingService } from '@/services/electron/streaming';

/** Opens the native window listing what streaming needs on this Mac, each with its live state. */
const HostPermissionsButton = memo(() => {
  const { i18n, t } = useTranslation('device');

  const open = async () => {
    try {
      const shown = await electronStreamingService.openHostPermissions(i18n.language);
      if (!shown) toast.info(t('streaming.hostPermissions.unavailable'));
    } catch (error) {
      toast.error((error as Error).message);
    }
  };

  return (
    <Button size={'small'} onClick={() => void open()}>
      {t('streaming.hostPermissions.check')}
    </Button>
  );
});

HostPermissionsButton.displayName = 'StreamingHostPermissionsButton';

export default HostPermissionsButton;
