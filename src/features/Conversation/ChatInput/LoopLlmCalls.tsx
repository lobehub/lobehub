'use client';

import type { LoopContextLlmCall } from '@lobechat/types';
import { Flexbox, Text } from '@lobehub/ui';
import { useTranslation } from 'react-i18next';

export const LoopLlmCalls = ({
  llmCalls,
  more,
}: {
  llmCalls?: LoopContextLlmCall[];
  more?: boolean;
}) => {
  const { t } = useTranslation('chat');
  if (!llmCalls?.length) return null;
  const count = (n?: number) => (n === undefined ? t('loop.context.unknown') : n.toLocaleString());

  return (
    <details>
      <summary style={{ cursor: 'pointer', paddingBlock: 4 }}>
        {t('loop.context.llmCall.summary')}
      </summary>
      <Flexbox gap={12} style={{ paddingBlock: 8 }}>
        {more && (
          <Text type={'secondary'}>
            {t('loop.context.llmCall.more', { count: llmCalls.length })}
          </Text>
        )}
        {llmCalls.map((item) => (
          <Flexbox gap={2} key={item.llmCallId} style={{ overflowWrap: 'anywhere' }}>
            <Text weight={500}>
              {t('loop.context.llmCall.iteration', { iterationNo: item.iterationNo })}
            </Text>
            <Text fontSize={12} type={'secondary'}>
              {[
                item.provider + ' / ' + item.model,
                item.sentAtMs !== undefined &&
                  t('loop.context.llmCall.sent', {
                    time: new Date(item.sentAtMs).toLocaleTimeString(),
                  }),
              ]
                .filter(Boolean)
                .join(' · ')}
            </Text>
            <Text>
              {[
                t('loop.context.llmCall.counts', {
                  input: count(item.input),
                  output: count(item.output),
                }),
                item.total !== undefined && t('loop.context.total', { amount: count(item.total) }),
                item.cached !== undefined &&
                  t('loop.context.cacheRead', { amount: count(item.cached) }),
              ]
                .filter(Boolean)
                .join(' · ')}
            </Text>
          </Flexbox>
        ))}
      </Flexbox>
    </details>
  );
};
