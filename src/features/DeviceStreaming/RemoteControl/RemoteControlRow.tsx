'use client';

import { Alert, Button, cssVar, Flexbox, Switch, Text } from '@lobehub/ui';
import { useTranslation } from 'react-i18next';

import { useRemoteControlSwitch } from './useRemoteControlSwitch';

/** "Allow remote control of this PC" in the This computer card, on Windows. */
const RemoteControlRow = ({ labEnabled = true }: { labEnabled?: boolean }) => {
  const { t } = useTranslation('device');
  const { busy, denied, issue, on, statusKey, turnOff, turnOn, visible } =
    useRemoteControlSwitch(labEnabled);

  if (!visible) return null;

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
      {statusKey && (
        <Flexbox horizontal align={'center'} gap={8}>
          <span
            aria-hidden
            style={{
              background: issue ? cssVar.colorWarning : cssVar.colorSuccess,
              borderRadius: 4,
              flex: 'none',
              height: 8,
              width: 8,
            }}
          />
          <Text fontSize={12} type={'secondary'}>
            {t(statusKey)}
          </Text>
        </Flexbox>
      )}
      {denied && (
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
