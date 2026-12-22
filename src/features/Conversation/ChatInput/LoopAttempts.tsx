'use client';

import type { LoopContextAttempt } from '@lobechat/types';
import { Flexbox, Text } from '@lobehub/ui';
import { useTranslation } from 'react-i18next';

const statusLabels = {
  completed: 'loop.context.attempt.completed',
  failed: 'loop.context.attempt.failed',
  not_sent: 'loop.context.attempt.notSent',
  rejected: 'loop.context.attempt.rejected',
  reserved: 'loop.context.attempt.reserved',
  unknown: 'loop.context.attempt.unknown',
} as const;

export const LoopAttempts = ({
  attempts,
  more,
}: {
  attempts?: LoopContextAttempt[];
  more?: boolean;
}) => {
  const { t } = useTranslation('chat');
  if (!attempts?.length) return null;
  const count = (n?: number) => (n === undefined ? t('loop.context.unknown') : n.toLocaleString());

  return (
    <details>
      <summary style={{ cursor: 'pointer', paddingBlock: 4 }}>
        {t('loop.context.attempt.summary')}
      </summary>
      <Flexbox gap={12} style={{ paddingBlock: 8 }}>
        {more && (
          <Text type={'secondary'}>
            {t('loop.context.attempt.more', { count: attempts.length })}
          </Text>
        )}
        {attempts.map((item) => (
          <Flexbox gap={2} key={item.attemptId} style={{ overflowWrap: 'anywhere' }}>
            <Flexbox horizontal gap={4} justify={'space-between'} wrap={'wrap'}>
              <Text weight={500}>
                {t('loop.context.attempt.iteration', {
                  iterationNo: item.iterationNo,
                  attempt: item.attemptNo,
                })}
              </Text>
              <Text type={item.status === 'completed' ? 'secondary' : 'warning'}>
                {t(statusLabels[item.status])}
              </Text>
            </Flexbox>
            <Text fontSize={12} type={'secondary'}>
              {[
                item.provider + ' / ' + item.model,
                item.sentAtMs !== undefined &&
                  t('loop.context.attempt.sent', {
                    time: new Date(item.sentAtMs).toLocaleTimeString(),
                  }),
              ]
                .filter(Boolean)
                .join(' · ')}
            </Text>
            <Text>
              {[
                t('loop.context.attempt.counts', {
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
