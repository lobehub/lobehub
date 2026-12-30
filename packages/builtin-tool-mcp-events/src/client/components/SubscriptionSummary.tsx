'use client';

import { ICON_SIZE } from '@lobechat/const/iconSize';
import { ToolResultRow, ToolResultSection } from '@lobechat/shared-tool-ui/tool-result';
import dayjs from 'dayjs';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import {
  AutomationStatusReason,
  AutomationStatusTag,
} from '@/features/Automations/AutomationStatus';
import { summarizeArguments } from '@/features/Automations/formatArguments';
import { resolveAutomationStatus } from '@/features/Automations/status';
import ConnectorBrandIcon from '@/features/Connectors/ConnectorBrandIcon';
import { useConnectorDisplay } from '@/features/Connectors/useConnectorDisplay';
import { useAgentStore } from '@/store/agent';
import { useToolStore } from '@/store/tool';
import { connectorSelectors } from '@/store/tool/slices/connector';

import type { McpEventSubscriptionSummary } from '../../types';

interface SubscriptionSummaryProps {
  /** A single result, not one of a list: say the state even when healthy, and why it is not. */
  detailed?: boolean;
  subscription: McpEventSubscriptionSummary;
}

/**
 * One subscription as a row: the name people gave it, where
 * events come from (the fixed event it follows), the filter, its state, how long
 * it lasts and, when known, the topic its events run in. The status reads the
 * same as the settings list because both resolve it through `AutomationStatus`.
 */
const SubscriptionSummary = memo<SubscriptionSummaryProps>(({ detailed, subscription }) => {
  const { t } = useTranslation('plugin');
  const { identifier } = subscription.connector;
  const connector = useConnectorDisplay(identifier, subscription.connector.name);
  // The tool result names the connector only by identifier. Resolve the row the
  // way the server does for this agent, so "Reconnect" opens the connector this
  // subscription actually uses — the agent's own copy when it has one.
  const agentId = useAgentStore((s) => s.activeAgentId);
  const connectorAgentId = useToolStore(
    (s) => connectorSelectors.connectorByIdentifierForAgent(identifier, agentId)(s)?.agentId,
  );
  const args = summarizeArguments(subscription.arguments, 3);
  const filter = args
    ? args.more > 0
      ? t('builtins.builtin-mcp-events.render.moreArgs', { count: args.more, text: args.text })
      : args.text
    : t('builtins.builtin-mcp-events.render.noFilter', { event: subscription.eventName });
  const lifetime = subscription.expiresAt
    ? t('builtins.builtin-mcp-events.render.expiresAt', {
        time: dayjs(subscription.expiresAt).format('YYYY-MM-DD HH:mm'),
      })
    : t('builtins.builtin-mcp-events.render.expiresNever');

  // A name the user gave it; one that only repeats the event adds nothing.
  const title =
    subscription.name?.trim() && subscription.name !== subscription.eventName
      ? subscription.name.trim()
      : undefined;

  const status = resolveAutomationStatus(subscription);

  return (
    <>
      <ToolResultRow
        descriptionRows={3}
        title={title ?? subscription.eventName}
        description={[
          connector.name,
          title && subscription.eventName,
          filter,
          lifetime,
          subscription.topic &&
            t('builtins.builtin-mcp-events.render.inTopic', {
              topic:
                subscription.topic.title?.trim() ||
                t('builtins.builtin-mcp-events.render.untitledTopic'),
            }),
          subscription.deliversTo &&
            t(
              subscription.deliversTo === 'thread'
                ? 'builtins.builtin-mcp-events.render.deliversToThread'
                : 'builtins.builtin-mcp-events.render.deliversToChannel',
            ),
        ]
          .filter(Boolean)
          .join(' · ')}
        icon={
          <ConnectorBrandIcon
            avatar={connector.avatar}
            identifier={connector.identifier}
            name={connector.name}
            size={ICON_SIZE.md}
            sourceType={connector.sourceType}
          />
        }
        tags={(detailed || status.kind !== 'active') && <AutomationStatusTag item={subscription} />}
      />
      {detailed && status.reasonKey && (
        <ToolResultSection>
          <AutomationStatusReason
            connector={{ agentId: connectorAgentId, identifier }}
            item={subscription}
          />
        </ToolResultSection>
      )}
    </>
  );
});

SubscriptionSummary.displayName = 'McpEventsSubscriptionSummary';

export default SubscriptionSummary;
