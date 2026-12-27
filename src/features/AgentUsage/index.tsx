'use client';

import { Block, Flexbox, Segmented, Text } from '@lobehub/ui';
import { memo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import AgentBudgetStatus from '@/business/client/features/AgentBudgetStatus';
import AsyncError from '@/components/AsyncError';
import AgentBreadcrumb from '@/features/AgentBreadcrumb';
import AgentProfileTabs, { AGENT_PROFILE_TABS_CENTER_STYLE } from '@/features/AgentProfileTabs';
import NavHeader from '@/features/NavHeader';
import WideScreenContainer from '@/features/WideScreenContainer';
import { useAgentStore } from '@/store/agent';
import { agentByIdSelectors } from '@/store/agent/selectors';
import { type AgentUsageGranularity } from '@/types/usage/usageRecord';
import { StyleSheet } from '@/utils/styles';

import {
  DEFAULT_GRANULARITY,
  DEFAULT_RANGE,
  RANGE_DAYS,
  type TimeRange,
  useAgentUsageStats,
} from './hooks';
import ModelBreakdown from './ModelBreakdown';
import StatCards from './StatCards';
import UsageTrendChart from './UsageTrendChart';

const styles = StyleSheet.create({
  body: {
    display: 'flex',
    overflowY: 'auto',
    position: 'relative',
  },
});

const EMPTY_SUMMARY = {
  cacheHitRate: 0,
  cacheReadTokens: 0,
  inputTokens: 0,
  outputTokens: 0,
  totalRequests: 0,
  totalTokens: 0,
};

const AgentUsage = memo(() => {
  const { t } = useTranslation('spend');
  const activeAgentId = useAgentStore((s) => s.activeAgentId);
  const isHeterogeneous = useAgentStore(
    agentByIdSelectors.isAgentHeterogeneousById(activeAgentId ?? ''),
  );

  const [range, setRange] = useState<TimeRange>(DEFAULT_RANGE);
  const [granularity, setGranularity] = useState<AgentUsageGranularity>(DEFAULT_GRANULARITY);

  const handleGranularityChange = (nextGranularity: AgentUsageGranularity) => {
    setGranularity(nextGranularity);
    if (nextGranularity === 'week' && range === '7d') setRange('30d');
  };

  const { data, isLoading, error, revalidate } = useAgentUsageStats(
    activeAgentId ?? '',
    range,
    granularity,
  );

  const rangeLabel = t('usageStats.rangeSuffix', { count: RANGE_DAYS[range] });

  // A metrics surface's failure default is a *zero-valued object*, not an empty
  // array — coercing `data?.summary ?? EMPTY_SUMMARY` renders a confident
  // "$0.00 / 0 tokens" dashboard on a 500 / offline / auth failure, indistinguishable
  // from an agent that genuinely never ran. Read `error` and, when nothing loaded,
  // render a failed metric marker + Reload instead of any aggregate. `!error` keeps
  // the genuine-zero (real empty) and real-data states as before. Gate on `!data`
  // so a background revalidate error never wipes already-shown numbers.
  const showError = !!error && !data;

  return (
    <Flexbox height={'100%'} width={'100%'}>
      <NavHeader
        // No section title — the Segmented beside it names the current tab.
        left={activeAgentId ? <AgentBreadcrumb agentId={activeAgentId} /> : null}
        // `relative` anchors the absolutely-centered switcher below.
        style={{ position: 'relative' }}
        styles={{
          // Center on the header midpoint (equal gaps), not the leftover track.
          center: AGENT_PROFILE_TABS_CENTER_STYLE,
          left: { minWidth: 0, paddingInlineStart: 8 },
        }}
      >
        {activeAgentId && <AgentProfileTabs active={'statistics'} agentId={activeAgentId} />}
      </NavHeader>
      <Flexbox flex={1} style={styles.body} width={'100%'}>
        <WideScreenContainer>
          <Flexbox gap={16} paddingBlock={16}>
            {activeAgentId && <AgentBudgetStatus agentId={activeAgentId} />}
            <Block gap={16} padding={20} variant={'outlined'}>
              <Flexbox horizontal align={'center'} gap={16} justify={'space-between'} wrap={'wrap'}>
                <Flexbox horizontal align={'center'} gap={8}>
                  <Text fontSize={13} type={'secondary'}>
                    {t('usageStats.dimension')}
                  </Text>
                  <Segmented
                    size={'small'}
                    value={granularity}
                    options={[
                      { label: t('usageStats.byDay'), value: 'day' },
                      { label: t('usageStats.byWeek'), value: 'week' },
                    ]}
                    onChange={(v) => handleGranularityChange(v as AgentUsageGranularity)}
                  />
                </Flexbox>
                <Flexbox horizontal align={'center'} gap={8}>
                  <Text fontSize={13} type={'secondary'}>
                    {t('usageStats.range')}
                  </Text>
                  <Segmented
                    size={'small'}
                    value={range}
                    options={
                      granularity === 'week'
                        ? [
                            { label: '30d', value: '30d' },
                            { label: '90d', value: '90d' },
                          ]
                        : [
                            { label: '7d', value: '7d' },
                            { label: '30d', value: '30d' },
                            { label: '90d', value: '90d' },
                          ]
                    }
                    onChange={(v) => setRange(v as TimeRange)}
                  />
                </Flexbox>
              </Flexbox>
              {showError ? (
                <AsyncError error={error} variant={'metric'} onRetry={() => revalidate()} />
              ) : (
                <StatCards
                  isHeterogeneous={isHeterogeneous}
                  isLoading={isLoading}
                  rangeLabel={rangeLabel}
                  sources={data?.sources}
                  summary={data?.summary ?? EMPTY_SUMMARY}
                />
              )}
            </Block>
            {!showError && (
              <>
                <Block padding={20} variant={'outlined'}>
                  <UsageTrendChart isLoading={isLoading} sources={data?.sources} />
                </Block>
                <Block padding={20} variant={'outlined'}>
                  <ModelBreakdown isLoading={isLoading} rows={data?.byModel ?? []} />
                </Block>
              </>
            )}
          </Flexbox>
        </WideScreenContainer>
      </Flexbox>
    </Flexbox>
  );
});

export default AgentUsage;
