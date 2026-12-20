'use client';

import type { LoopContext } from '@lobechat/types';
import { Flexbox, Text } from '@lobehub/ui';
import { useTranslation } from 'react-i18next';

type MetricKey =
  | 'loop.context.route.input'
  | 'loop.context.cacheRead'
  | 'loop.context.cacheWrite'
  | 'loop.context.route.cost';
const usd = (micros: number) =>
  (micros / 1e6).toLocaleString(undefined, {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: 6,
  });
const amount = (n: number) => n.toLocaleString(undefined, { maximumFractionDigits: 2 });
const percent = (fraction: number) =>
  fraction.toLocaleString(undefined, { style: 'percent', maximumFractionDigits: 2 });

/** Measurements for the same route are cumulative. Keep provider reports
 * separate from forecasts and per-call context budget calculations. */
export const LoopRouteDetails = ({
  calibration,
  usageSummary: usage,
}: Pick<LoopContext, 'calibration' | 'usageSummary'>) => {
  const { t } = useTranslation('chat');
  if (!calibration && !usage?.requests) return null;
  const reported = (
    total: number | undefined,
    reports: number,
    key: MetricKey,
    format = amount,
  ) => {
    if (total === undefined || reports < 1 || !usage) return null;
    return (
      <Text type={'secondary'}>
        {t(key, { amount: format(total) })} ·{' '}
        {t('loop.context.route.reports', {
          reports: amount(reports),
          requests: amount(usage.requests),
        })}
      </Text>
    );
  };
  return (
    <details style={{ overflowWrap: 'anywhere' }}>
      <summary style={{ cursor: 'pointer' }}>{t('loop.context.route.title')}</summary>
      <Flexbox gap={4} paddingBlock={6}>
        {usage && usage.requests > 0 && (
          <>
            <Text>{t('loop.context.route.requests', { requests: amount(usage.requests) })}</Text>
            {reported(usage.inputTokens, usage.inputReports, 'loop.context.route.input')}
            {usage.estimatedInputTokens !== undefined && usage.requests > usage.inputReports && (
              <Text type={'secondary'}>
                {t('loop.context.route.estimated', {
                  requests: amount(usage.requests - usage.inputReports),
                  amount: amount(usage.estimatedInputTokens),
                })}
              </Text>
            )}
            {reported(usage.readTokens, usage.readReports, 'loop.context.cacheRead')}
            {usage.hitRate !== undefined &&
              usage.readReports > 0 &&
              usage.readInputTokens !== undefined &&
              usage.readInputTokens > 0 && (
                <Text type={'secondary'}>
                  {t('loop.context.route.hit', {
                    rate: percent(usage.hitRate),
                    amount: amount(usage.readInputTokens),
                  })}
                </Text>
              )}
            {reported(usage.writeTokens, usage.writeReports, 'loop.context.cacheWrite')}
            {reported(usage.costMicros, usage.costReports, 'loop.context.route.cost', usd)}
          </>
        )}
        {calibration && (
          <>
            <Text>
              {t('loop.context.route.prediction', {
                raw: amount(calibration.rawInput),
                prediction: amount(calibration.prediction),
                estimator: calibration.estimator,
              })}
            </Text>
            <Text type={'secondary'}>
              {calibration.confidence === 'calibrated' && calibration.factor !== undefined
                ? t('loop.context.route.calibrated', {
                    samples: amount(calibration.samples),
                    factor: amount(calibration.factor),
                  })
                : t('loop.context.route.uncertain', { samples: amount(calibration.samples) })}
            </Text>
            {calibration.signedMedian !== undefined && (
              <Text type={'secondary'}>
                {t('loop.context.route.median', { percent: percent(calibration.signedMedian) })}
              </Text>
            )}
            {calibration.p95RelativeError !== undefined && (
              <Text type={'secondary'}>
                {t('loop.context.route.p95', { percent: percent(calibration.p95RelativeError) })}
              </Text>
            )}
            {!!calibration.zeroSamples && calibration.absoluteErrorAtZero !== undefined && (
              <Text type={'secondary'}>
                {t('loop.context.route.zero', {
                  samples: amount(calibration.zeroSamples),
                  amount: amount(calibration.absoluteErrorAtZero),
                })}
              </Text>
            )}
          </>
        )}
      </Flexbox>
    </details>
  );
};
