'use client';

import { Button, createModal, Flexbox, Text, useModalContext } from '@lobehub/ui';
import { t as translate } from 'i18next';
import { useTranslation } from 'react-i18next';

const STEPS = [
  'streaming.remoteControlGuide.step1',
  'streaming.remoteControlGuide.step2',
  'streaming.remoteControlGuide.step3',
] as const;

export const TurnOnGuideContent = ({ name }: { name: string }) => {
  const { t } = useTranslation('device');
  const { close } = useModalContext();

  return (
    <Flexbox gap={12}>
      <Text type={'secondary'}>{t('streaming.remoteControlGuide.intro', { name })}</Text>
      <Flexbox as={'ol'} gap={6} style={{ margin: 0, paddingInlineStart: 20 }}>
        {STEPS.map((key) => (
          <li key={key}>
            <Text>{t(key)}</Text>
          </li>
        ))}
      </Flexbox>
      <Text type={'secondary'}>{t('streaming.remoteControlGuide.outro')}</Text>
      <Flexbox horizontal justify={'flex-end'} style={{ marginTop: 8 }}>
        <Button type={'primary'} onClick={() => close()}>
          {t('streaming.remoteControlGuide.ok')}
        </Button>
      </Flexbox>
    </Flexbox>
  );
};

/**
 * "Remote view" on a Windows PC that has not turned remote control on: it has to be turned on once
 * at that PC, so this says how, step by step.
 */
export const showTurnOnGuide = (name: string) =>
  createModal({
    content: <TurnOnGuideContent name={name} />,
    footer: null,
    title: translate('streaming.remoteControlGuide.title', { name, ns: 'device' }),
    width: 480,
  });
