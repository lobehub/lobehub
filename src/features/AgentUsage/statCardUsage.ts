import type { AgentUsageBilling, AgentUsageStats } from '@/types/usage/usageRecord';

/** Token totals; the combined cost fields on `summary` are legacy and not read here. */
export type UsageTokenSummary = Omit<AgentUsageStats['summary'], 'cacheSavings' | 'totalCost'>;

const BILLING_ORDER: AgentUsageBilling[] = ['system', 'subscription'];

export const getStatCardUsage = (
  summary: UsageTokenSummary,
  sources?: AgentUsageStats['sources'],
  isHeterogeneous?: boolean,
) => {
  const hasRequests = summary.totalRequests > 0 || (sources?.system?.totalRequests ?? 0) > 0;
  const tokensNotReported = !!isHeterogeneous && hasRequests && summary.totalTokens === 0;
  const billings = BILLING_ORDER.filter((billing) => sources?.[billing]);
  if (billings.length === 0) billings.push('system');

  return {
    costs: billings.map((billing) => {
      const source = sources?.[billing];
      const totalCost = source?.totalCost ?? 0;

      return {
        billing,
        cacheSavings: source?.cacheSavings ?? 0,
        costNotReported: tokensNotReported && totalCost === 0,
        totalCost,
        unpricedRequests: source?.unpricedRequests ?? 0,
      };
    }),
    tokensNotReported,
  };
};
