'use client';

import { InspectorRow } from '@lobechat/shared-tool-ui/components';
import type { BuiltinInspector, BuiltinInspectorProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { useConnectorDisplay } from '@/features/Connectors/useConnectorDisplay';

import {
  type ListEventTypesState,
  type ListSubscriptionsArgs,
  type ListSubscriptionsState,
  McpEventsApiName,
  type SubscribeEventArgs,
  type SubscriptionState,
  type UnsubscribeEventState,
} from '../../types';
import { getToolError } from '../toolError';

type InspectorArgs = Partial<SubscribeEventArgs> &
  ListSubscriptionsArgs & { subscriptionId?: string };
type InspectorState = Partial<
  ListEventTypesState & ListSubscriptionsState & SubscriptionState & UnsubscribeEventState
>;

/**
 * The header line of every MCP Events call: what the agent is doing, the
 * connector and event (or the subscription) it is about, then a count or a
 * failure mark once the result is back. One component for every API because
 * they share the same anatomy; only the facet differs.
 */
const McpEventsInspector = memo<BuiltinInspectorProps<InspectorArgs, InspectorState>>(
  ({ apiName, args, partialArgs, isArgumentsStreaming, isLoading, pluginState, result }) => {
    const { t } = useTranslation('plugin');
    const params = args ?? partialArgs ?? {};
    const connector = useConnectorDisplay(params.connector);
    const pending = isArgumentsStreaming || isLoading;

    const title =
      apiName === McpEventsApiName.listSubscriptions && params.scope === 'agent'
        ? t('builtins.builtin-mcp-events.inspector.listAgentSubscriptions')
        : t(`builtins.builtin-mcp-events.apiName.${apiName}` as any);
    // The subscription a rename, check or removal acted on, by the name people know it by.
    const acted = pluginState?.subscription ?? pluginState;
    const subject =
      apiName === McpEventsApiName.subscribeEvent && params.connector
        ? params.name || connector.name
        : apiName === McpEventsApiName.listEventTypes && params.connector
          ? connector.name
          : apiName === McpEventsApiName.renameSubscription
            ? params.name?.trim() || acted?.name?.trim()
            : apiName === McpEventsApiName.checkSubscription ||
                apiName === McpEventsApiName.unsubscribeEvent
              ? acted?.name?.trim() || acted?.eventName
              : undefined;

    const failed = !pending && !!getToolError(pluginState ?? result?.state, result?.error);
    const count = pending
      ? undefined
      : apiName === McpEventsApiName.listEventTypes
        ? pluginState?.eventTypes?.length
        : apiName === McpEventsApiName.listSubscriptions
          ? pluginState?.subscriptions?.length
          : undefined;

    return (
      <InspectorRow
        active={pending}
        error={failed && t('builtins.builtin-mcp-events.inspector.failed')}
        subject={subject}
        title={title}
        meta={[
          apiName === McpEventsApiName.subscribeEvent && !!params.name && connector.name,
          typeof count === 'number' && !failed && t('builtins.inspector.items', { count }),
        ]}
      />
    );
  },
);

McpEventsInspector.displayName = 'McpEventsInspector';

export const McpEventsInspectors: Record<string, BuiltinInspector> = Object.fromEntries(
  Object.values(McpEventsApiName).map((api) => [api, McpEventsInspector as BuiltinInspector]),
);
