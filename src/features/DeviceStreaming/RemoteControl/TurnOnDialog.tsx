'use client';

import { Button, createModal, Flexbox, Icon, Text, useModalContext } from '@lobehub/ui';
import { t as translate } from 'i18next';
import { AppWindowIcon, LockIcon, ShieldCheckIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import UacPreview from './UacPreview';

const CAN = [
  { icon: AppWindowIcon, key: 'streaming.remoteControl.dialog.can.apps' },
  { icon: ShieldCheckIcon, key: 'streaming.remoteControl.dialog.can.prompts' },
  { icon: LockIcon, key: 'streaming.remoteControl.dialog.can.lock' },
] as const;

interface TurnOnContentProps {
  admin: boolean;
  onAnswer: (go: boolean) => void;
}

export const TurnOnContent = ({ admin, onAnswer }: TurnOnContentProps) => {
  const { t } = useTranslation('device');
  const { close } = useModalContext();
  const answer = (go: boolean) => {
    onAnswer(go);
    close();
  };

  return (
    <Flexbox gap={12}>
      <Text type={'secondary'}>{t('streaming.remoteControl.dialog.intro')}</Text>
      <Flexbox as={'ul'} gap={6} style={{ margin: 0, padding: 0 }}>
        {CAN.map(({ icon, key }) => (
          <Flexbox horizontal align={'center'} as={'li'} gap={8} key={key}>
            <Icon icon={icon} />
            <Text>{t(key)}</Text>
          </Flexbox>
        ))}
      </Flexbox>
      <Text type={'secondary'}>{t('streaming.remoteControl.dialog.service')}</Text>
      <Text weight={500}>
        {t(
          admin
            ? 'streaming.remoteControl.dialog.uacAdmin'
            : 'streaming.remoteControl.dialog.uacStandard',
        )}
      </Text>
      <UacPreview />
      <Flexbox horizontal gap={8} justify={'flex-end'} style={{ marginTop: 8 }}>
        <Button onClick={() => answer(false)}>{t('streaming.remoteControl.dialog.cancel')}</Button>
        <Button type={'primary'} onClick={() => answer(true)}>
          {t('streaming.remoteControl.dialog.continue')}
        </Button>
      </Flexbox>
    </Flexbox>
  );
};

/**
 * Before Windows asks: what remote control lets the person do, what gets installed, and the UAC
 * prompt they are about to see. Resolves true for Continue; Cancel or closing it resolves false.
 */
export const askToTurnOnRemoteControl = (admin: boolean) =>
  new Promise<boolean>((resolve) => {
    let answered = false;
    const onAnswer = (go: boolean) => {
      answered = true;
      resolve(go);
    };
    createModal({
      content: <TurnOnContent admin={admin} onAnswer={onAnswer} />,
      footer: null,
      onOpenChangeComplete: (open: boolean) => {
        if (!open && !answered) resolve(false);
      },
      title: translate('streaming.remoteControl.title', { ns: 'device' }),
      width: 520,
    });
  });
