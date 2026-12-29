'use client';

import { Alert, Button, cssVar, Flexbox, Switch, Text, toast } from '@lobehub/ui';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { electronStreamingService } from '@/services/electron/streaming';

import { askToTurnOnRemoteControl } from './TurnOnDialog';
import { useRemoteControlStatus } from './useRemoteControlStatus';

/**
 * "Allow remote control of this PC" in the This computer card, on Windows. Turning it on explains
 * first, then installs the service through one UAC prompt (or starts it again); a No there leaves
 * it off with a way to try again. Turning it off stops the service, no prompt.
 */
const RemoteControlRow = () => {
  const { t } = useTranslation('device');
  const { data: status, mutate } = useRemoteControlStatus();
  const [busy, setBusy] = useState(false);
  const [denied, setDenied] = useState(false);

  if (!status?.supported) return null;
  const on = status.state === 'running';

  const turnOn = async () => {
    // Already installed (turned off before): no UAC this time, so nothing to explain.
    if (status.state !== 'stopped' && !(await askToTurnOnRemoteControl(status.admin))) return;
    setBusy(true);
    setDenied(false);
    try {
      const result = await electronStreamingService.enableRemoteControl();
      if (!result.ok) {
        if (result.reason === 'denied') setDenied(true);
        else
          toast.error(
            t(
              result.reason === 'not_signed_in'
                ? 'streaming.remoteControl.notSignedIn'
                : 'streaming.remoteControl.failed',
            ),
          );
      }
    } finally {
      await mutate();
      setBusy(false);
    }
  };

  const turnOff = async () => {
    setBusy(true);
    try {
      await electronStreamingService.disableRemoteControl();
    } finally {
      await mutate();
      setBusy(false);
    }
  };

  return (
    <Flexbox gap={10}>
      <Flexbox horizontal align={'center'} gap={16} justify={'space-between'}>
        <Flexbox flex={1} gap={4} style={{ minWidth: 0 }}>
          <Text weight={500}>{t('streaming.remoteControl.title')}</Text>
          <Text fontSize={12} type={'secondary'}>
            {t('streaming.remoteControl.desc')}
          </Text>
        </Flexbox>
        <Switch
          aria-label={t('streaming.remoteControl.title')}
          checked={on}
          loading={busy}
          onChange={(checked) => void (checked ? turnOn() : turnOff())}
        />
      </Flexbox>
      {on && (
        <Flexbox horizontal align={'center'} gap={8}>
          <span
            aria-hidden
            style={{ background: cssVar.colorSuccess, borderRadius: 4, height: 8, width: 8 }}
          />
          <Text fontSize={12} type={'secondary'}>
            {t('streaming.remoteControl.running')}
          </Text>
        </Flexbox>
      )}
      {denied && !on && (
        <Alert
          showIcon
          title={t('streaming.remoteControl.denied')}
          type={'warning'}
          action={
            <Button size={'small'} onClick={() => void turnOn()}>
              {t('streaming.remoteControl.retry')}
            </Button>
          }
        />
      )}
    </Flexbox>
  );
};

export default RemoteControlRow;
