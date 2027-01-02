import type { InboundWebhookPlanLimit } from '@lobechat/types';
import type { TFunction } from 'i18next';

import { useClientDataSWR } from '@/libs/swr';
import { inboundWebhookService } from '@/services/inboundWebhook';

/** SWR key; `useClientDataSWR` adds the active workspace, whose plan and count are its own. */
const WEBHOOK_PLAN_LIMIT_SWR_KEY = 'webhook-plan-limit';

/** What the plan holds against creating another webhook in the active scope; null when nothing. */
export const useWebhookPlanLimit = () =>
  useClientDataSWR<InboundWebhookPlanLimit | null>([WEBHOOK_PLAN_LIMIT_SWR_KEY], () =>
    inboundWebhookService.getPlanLimit(),
  );

/** The plan limit a refused creation carries, or `undefined` for any other failure. */
export const readPlanLimit = (error: unknown): InboundWebhookPlanLimit | undefined => {
  const data = (error as { data?: { errorData?: Partial<InboundWebhookPlanLimit> } } | null)?.data
    ?.errorData;
  return data?.code === 'plan_limit_reached' || data?.code === 'plan_unavailable'
    ? (data as InboundWebhookPlanLimit)
    : undefined;
};

/** The line that says which limit stands in the way. */
export const planLimitTitle = (
  t: TFunction<'agent'>,
  { code, limit, scope }: InboundWebhookPlanLimit,
) => {
  if (code === 'plan_unavailable') return t('webhook.planLimit.unavailable');
  return scope === 'workspace'
    ? t('webhook.planLimit.workspaceReached', { limit: String(limit) })
    : t('webhook.planLimit.userReached', { limit: String(limit) });
};
