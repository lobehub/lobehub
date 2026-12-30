'use client';

import { FluentEmoji, Result, Text } from '@lobehub/ui';
import React, { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { ICON_DISPLAY_SIZE } from '@/const/iconSize';

import { resultStyles } from '../resultStyles';

const DeviceSuccess = memo(() => {
  const { t } = useTranslation('oauth');

  return (
    <Result
      className={resultStyles.fullWidthSubTitle}
      icon={<FluentEmoji emoji={'✅'} size={ICON_DISPLAY_SIZE.xxxl} type={'anim'} />}
      status="success"
      subTitle={
        <Text align="center" as="span" fontSize={16} style={{ display: 'block' }} type="secondary">
          {t('device.success.description')}
        </Text>
      }
      title={
        <Text fontSize={32} weight={'bold'}>
          {t('device.success.title')}
        </Text>
      }
    />
  );
});

DeviceSuccess.displayName = 'DeviceSuccess';

export default DeviceSuccess;
