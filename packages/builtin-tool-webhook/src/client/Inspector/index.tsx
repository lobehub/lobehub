'use client';

import { InspectorRow } from '@lobechat/shared-tool-ui/components';
import type { BuiltinInspector, BuiltinInspectorProps } from '@lobechat/types';
import { useTranslation } from 'react-i18next';

import {
  type CreateWebhookArgs,
  type DeleteWebhookState,
  type ListWebhookCallsState,
  type ListWebhooksState,
  WebhookApiName,
  type WebhookState,
} from '../../types';
import { getToolError } from '../toolError';

type InspectorState = Partial<
  DeleteWebhookState & ListWebhookCallsState & ListWebhooksState & WebhookState
>;

/**
 * The header line of every webhook call: what the agent is doing, the webhook it is about once
 * known (the name while a create streams in, the row's name once a result is back), then a count
 * or a failure mark. One component for all APIs: they share the same anatomy.
 */
const WebhookInspector = ({
  apiName,
  args,
  isArgumentsStreaming,
  isLoading,
  partialArgs,
  pluginState,
  result,
}: BuiltinInspectorProps<CreateWebhookArgs, InspectorState>) => {
  const { t } = useTranslation('plugin');
  const params = args ?? partialArgs ?? {};
  const pending = isArgumentsStreaming || isLoading;

  const title = t(`builtins.builtin-webhook.apiName.${apiName}` as any);
  const subject =
    pluginState?.webhook?.name?.trim() ||
    pluginState?.name?.trim() ||
    (apiName === WebhookApiName.createWebhook ? params.name?.trim() : undefined);

  const failed = !pending && !!getToolError(pluginState ?? result?.state, result?.error);
  const count = pending
    ? undefined
    : apiName === WebhookApiName.listWebhooks
      ? pluginState?.webhooks?.length
      : apiName === WebhookApiName.listWebhookCalls
        ? pluginState?.calls?.length
        : undefined;

  return (
    <InspectorRow
      active={pending}
      error={failed && t('builtins.builtin-webhook.inspector.failed')}
      meta={typeof count === 'number' && !failed && t('builtins.inspector.items', { count })}
      subject={subject}
      title={title}
    />
  );
};

export const WebhookInspectors: Record<string, BuiltinInspector> = Object.fromEntries(
  Object.values(WebhookApiName).map((api) => [api, WebhookInspector as BuiltinInspector]),
);
