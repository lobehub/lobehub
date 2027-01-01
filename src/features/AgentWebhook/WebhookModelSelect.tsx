'use client';

import { isHeterogeneousAgentModelId } from '@lobechat/const';
import { useTranslation } from 'react-i18next';

import ModelSelect from '@/features/ModelSelect';
import { useAgentStore } from '@/store/agent';
import { agentByIdSelectors } from '@/store/agent/selectors';

export interface WebhookModelValue {
  model: string;
  provider: string;
}

/**
 * Whether an agent runs on the built-in LobeHub harness and therefore supports picking an
 * independent model per webhook. Prefers the server-projected `itemIsHeterogeneous` flag when
 * available (works on both the agent page and workspace settings); falls back to the agent store
 * when creating a new webhook before any item exists.
 */
export const useWebhookSupportsModelOverride = (
  agentId: string,
  itemIsHeterogeneous?: boolean,
): boolean => {
  const useFetchAgentConfig = useAgentStore((s) => s.useFetchAgentConfig);
  const shouldFetch = Boolean(agentId) && itemIsHeterogeneous === undefined;
  useFetchAgentConfig(shouldFetch, agentId);

  const agent = useAgentStore((s) =>
    agentId ? agentByIdSelectors.getAgentById(agentId)(s) : null,
  );
  const storeIsHeterogeneous =
    Boolean(agent?.agencyConfig?.heterogeneousProvider) ||
    (Boolean(agent?.model) && isHeterogeneousAgentModelId(agent!.model!));

  if (itemIsHeterogeneous !== undefined) return !itemIsHeterogeneous;
  return Boolean(agent) && !storeIsHeterogeneous;
};

interface WebhookModelSelectProps {
  disabled?: boolean;
  onChange: (value: WebhookModelValue | null) => void;
  value: WebhookModelValue | null;
}

/**
 * Optional model picker for LobeHub-harness webhooks. Clearing the selection returns to following
 * the agent's default model.
 */
const WebhookModelSelect = ({ disabled, onChange, value }: WebhookModelSelectProps) => {
  const { t } = useTranslation('agent');

  return (
    <ModelSelect
      allowClear
      disabled={disabled}
      placeholder={t('webhook.form.model.placeholder')}
      popupWidth={380}
      style={{ width: '100%' }}
      value={value ?? undefined}
      onChange={(next) => onChange({ model: next.model, provider: next.provider })}
      onClear={() => onChange(null)}
    />
  );
};

export default WebhookModelSelect;
