import type { TurnContext } from '@lobechat/types';
import { Flexbox, Text, Tooltip } from '@lobehub/ui';
import { memo, useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import { Composition, number, WindowBar } from '@/features/Conversation/ChatInput/ContextBudget';

import { type TokenBreakdown } from './useTokenBreakdown';

interface TokenDetailsProps {
  breakdown: TokenBreakdown;
}

/**
 * The context usage the composer counts itself, laid out like the `/context`
 * panel: the same names, colors, bar and rows, so a source reads the same in
 * both. It stays a local estimate and asks the server for nothing.
 */
const TokenDetails = memo<TokenDetailsProps>(({ breakdown }) => {
  const { t } = useTranslation('chat');

  const {
    chatsToken,
    fileContextToken,
    lastRequestInputTokens,
    maxTokens,
    reasoningToken,
    systemToken,
    toolCallsToken,
    toolsToken,
    totalToken,
  } = breakdown;

  const value = useMemo<Pick<TurnContext, 'reserved' | 'sections' | 'window'>>(
    () => ({
      reserved: 0,
      sections: (
        [
          ['system', systemToken],
          ['tools', toolsToken],
          ['history', chatsToken],
          ['files', fileContextToken],
          ['calls', toolCallsToken],
          ['reasoning', reasoningToken],
        ] as const
      ).map(([id, tokens]) => ({ estimated: true, id, label: '', tokens })),
      window: maxTokens,
    }),
    [
      chatsToken,
      fileContextToken,
      maxTokens,
      reasoningToken,
      systemToken,
      toolCallsToken,
      toolsToken,
    ],
  );

  const percent = maxTokens > 0 ? (totalToken / maxTokens) * 100 : 0;
  const over = maxTokens > 0 && totalToken > maxTokens;

  return (
    <Flexbox gap={12} style={{ width: 320 }}>
      <Flexbox horizontal align={'center'} gap={6}>
        <Text type={'secondary'}>{t('turn.context.next')}</Text>
        <Tooltip title={t('tokenDetails.estimatedTooltip')}>
          <Text code fontSize={12} style={{ cursor: 'help' }} type={'secondary'}>
            {t('turn.context.estimated')}
          </Text>
        </Tooltip>
      </Flexbox>
      <Flexbox horizontal align={'baseline'} gap={8} justify={'space-between'} wrap={'wrap'}>
        <Flexbox horizontal align={'baseline'} gap={6} wrap={'wrap'}>
          <Text fontSize={28} weight={700}>
            ≈ {number(totalToken)}
          </Text>
          {maxTokens > 0 && <Text type={'secondary'}>/ {number(maxTokens)}</Text>}
        </Flexbox>
        {maxTokens > 0 && (
          <Text type={over ? 'danger' : undefined} weight={600}>
            {percent > 0 && percent < 0.1 ? '<0.1' : number(percent)}%
          </Text>
        )}
      </Flexbox>
      {maxTokens > 0 && <WindowBar value={value} />}
      <Composition value={value} />
      {!!lastRequestInputTokens && (
        <Flexbox horizontal align={'center'} gap={8} justify={'space-between'}>
          <Text fontSize={12} type={'secondary'}>
            {t('tokenDetails.lastRequestInput')}
          </Text>
          <Text fontSize={12} type={'secondary'}>
            {number(lastRequestInputTokens)}
          </Text>
        </Flexbox>
      )}
    </Flexbox>
  );
});

TokenDetails.displayName = 'ContextWindowTokenDetails';

export default TokenDetails;
