'use client';

import type { TurnContext } from '@lobechat/types';
import { Flexbox, Text } from '@lobehub/ui';
import { useTranslation } from 'react-i18next';

import { UsageTile as Tile } from './UsageTile';

/** The counts of one request as its provider reported them. What it left out is
 * unknown: a total alone says nothing about input, output or the cache. */
export const RequestUsage = ({ usage = {} }: Pick<TurnContext, 'usage'>) => {
  const { t } = useTranslation('chat');
  const { inputCachedTokens, totalInputTokens, totalOutputTokens, totalTokens } = usage;
  const count = (n?: number) => (n === undefined ? t('turn.context.unknown') : n.toLocaleString());
  if (
    totalInputTokens === undefined &&
    totalOutputTokens === undefined &&
    inputCachedTokens === undefined &&
    totalTokens === undefined
  )
    return <Text type={'secondary'}>{t('turn.context.missingUsage')}</Text>;
  return (
    <Flexbox gap={6}>
      <Flexbox horizontal gap={8}>
        <Tile label={t('turn.context.inputTokens')} value={count(totalInputTokens)} />
        <Tile label={t('turn.context.outputTokens')} value={count(totalOutputTokens)} />
        <Tile label={t('turn.context.cachedTokens')} value={count(inputCachedTokens)} />
      </Flexbox>
      {totalTokens !== undefined && (
        <Text fontSize={12} type={'secondary'}>
          {t('turn.context.total', { amount: count(totalTokens) })}
        </Text>
      )}
    </Flexbox>
  );
};
