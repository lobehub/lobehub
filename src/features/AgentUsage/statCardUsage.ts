import type { AgentUsageBilling, AgentUsageStats } from '@/types/usage/usageRecord';

const BILLING_ORDER: AgentUsageBilling[] = ['system', 'subscription'];

export const getStatCardUsage = (
  summary: AgentUsageStats['summary'],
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
