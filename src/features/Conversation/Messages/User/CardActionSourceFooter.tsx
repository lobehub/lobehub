'use client';

import { cssVar, Flexbox, Icon, Text } from '@lobehub/ui';
import { MousePointerClick } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { ICON_SIZE } from '@/const/iconSize';

export const CardActionSourceFooter = ({ title }: { title?: string }) => {
  const { t } = useTranslation('plugin');

  return (
    <Flexbox horizontal align={'center'} gap={4} justify={'flex-end'} paddingBlock={4}>
      <Icon
        icon={MousePointerClick}
        size={ICON_SIZE.xs}
        style={{ color: cssVar.colorTextQuaternary }}
      />
      <Text style={{ fontSize: 12 }} type={'secondary'}>
        {title ? t('a2ui.message.source', { title }) : t('a2ui.message.sourceUntitled')}
      </Text>
    </Flexbox>
  );
};
