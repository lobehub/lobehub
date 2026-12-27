'use client';

import { Button, Flexbox, Text, toast } from '@lobehub/ui';
import dayjs from 'dayjs';
import { memo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import AsyncError from '@/components/AsyncError';
import { useClientDataSWR } from '@/libs/swr';
import { electronStreamingService, type UnattendedViewer } from '@/services/electron/streaming';

const KEY = ['streaming/unattendedViewers'];

interface UnattendedViewersProps {
  /** The host card's row treatment, so the list reads like its sibling cards. */
  rowClassName?: string;
}

/**
 * This Mac's "Always allow" list: viewer devices that stream its desktop without the consent
 * dialog. Revoking one makes the next session ask again; a session already running keeps going.
 */
const UnattendedViewers = memo<UnattendedViewersProps>(({ rowClassName }) => {
  const { t } = useTranslation('device');
  const { data, error, isLoading, mutate } = useClientDataSWR<UnattendedViewer[]>(KEY, () =>
    electronStreamingService.listUnattendedViewers(),
  );
  const [revoking, setRevoking] = useState<string>();

  const revoke = async (viewer: UnattendedViewer) => {
    setRevoking(viewer.deviceId);
    try {
      await electronStreamingService.revokeUnattendedViewer(viewer.deviceId);
      await mutate();
      toast.success(t('streaming.unattended.revoked', { name: viewer.name }));
    } catch (revokeError) {
      toast.error((revokeError as Error).message);
    } finally {
      setRevoking(undefined);
    }
  };

  const intro = (
    <Flexbox className={rowClassName}>
      <Text fontSize={12} type={'secondary'}>
        {t('streaming.unattended.desc')}
      </Text>
    </Flexbox>
  );

  if (error)
    return (
      <>
        {intro}
        <Flexbox className={rowClassName}>
          <AsyncError
            align={'start'}
            title={t('streaming.unattended.loadFailed')}
            variant={'inline'}
            onRetry={() => void mutate()}
          />
        </Flexbox>
      </>
    );

  if (isLoading || !data) return intro;

  return (
    <>
      {intro}
      {data.length === 0 ? (
        <Flexbox className={rowClassName}>
          <Text type={'secondary'}>{t('streaming.unattended.empty')}</Text>
        </Flexbox>
      ) : (
        data.map((viewer) => (
          <Flexbox
            horizontal
            align={'center'}
            className={rowClassName}
            gap={8}
            key={viewer.deviceId}
          >
            <Flexbox flex={1} gap={2} style={{ minWidth: 0 }}>
              <Text ellipsis>{viewer.name}</Text>
              <Text fontSize={12} type={'secondary'}>
                {t('streaming.unattended.grantedAt', {
                  time: dayjs(viewer.grantedAt).format('YYYY-MM-DD HH:mm'),
                })}
              </Text>
            </Flexbox>
            <Button
              loading={revoking === viewer.deviceId}
              size={'small'}
              onClick={() => void revoke(viewer)}
            >
              {t('streaming.unattended.revoke')}
            </Button>
          </Flexbox>
        ))
      )}
    </>
  );
});

UnattendedViewers.displayName = 'StreamingUnattendedViewers';

export default UnattendedViewers;
