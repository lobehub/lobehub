'use client';

import type { TurnContext } from '@lobechat/types';
import { Text } from '@lobehub/ui';
import { useTranslation } from 'react-i18next';

/** The counts of one request as its provider reported them. What it left out is
 * unknown: a total alone says nothing about input, output or the cache. */
export const RequestUsage = ({
  remaining,
  usage = {},
}: Pick<TurnContext, 'usage'> & { remaining?: number }) => {
  const { t } = useTranslation('chat');
  const { inputCachedTokens, totalInputTokens, totalOutputTokens, totalTokens } = usage;
  const count = (n?: number) => (n === undefined ? t('turn.context.unknown') : n.toLocaleString());
  const stats = [
    totalTokens !== undefined && t('turn.context.total', { amount: count(totalTokens) }),
    inputCachedTokens !== undefined &&
      t('turn.context.cacheRead', { amount: count(inputCachedTokens) }),
  ].filter(Boolean);
  return (
    <>
      <Text>
        {t('turn.context.output', {
          output: count(totalOutputTokens),
          remaining: count(remaining),
        })}
      </Text>
      {stats.length > 0 && <Text type={'secondary'}>{stats.join(' · ')}</Text>}
      {stats.length === 0 && totalInputTokens === undefined && totalOutputTokens === undefined && (
        <Text type={'secondary'}>{t('turn.context.missingUsage')}</Text>
      )}
    </>
  );
};
