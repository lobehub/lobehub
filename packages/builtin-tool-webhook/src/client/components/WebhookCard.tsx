'use client';

import {
  ToolResultFields,
  ToolResultList,
  ToolResultRow,
  ToolResultSection,
} from '@lobechat/shared-tool-ui/tool-result';
import { CopyButton, Flexbox, Icon, Tag } from '@lobehub/ui';
import { WebhookIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import {
  AutomationStatusReason,
  AutomationStatusTag,
} from '@/features/Automations/AutomationStatus';
import { resolveAutomationStatus } from '@/features/Automations/status';

import type { WebhookSummary } from '../../types';
import { canIssueKey } from '../toolError';
import KeyIssuer from './KeyIssuer';

/** "Answers go to #channel" / "… to Thread T in #channel", for a webhook that posts to a Channel. */
export const useDeliveryLabel = () => {
  const { t } = useTranslation('plugin');
  return (deliversTo: WebhookSummary['deliversTo']) => {
    if (!deliversTo) return undefined;
    const channel =
      deliversTo.channelTitle?.trim() || t('builtins.builtin-webhook.render.aChannel');
    if (deliversTo.threadId)
      return t('builtins.builtin-webhook.render.deliversToThread', {
        channel,
        thread: deliversTo.threadTitle?.trim() || t('builtins.builtin-webhook.render.aThread'),
      });
    return t('builtins.builtin-webhook.render.deliversToChannel', { channel });
  };
};

interface WebhookCardProps {
  /** One of several: the row unfolds to the rest. */
  fold?: boolean;
  /** Offer to issue a key: `first` right after creating it, `new` on an existing one. */
  keyAction?: 'first' | 'new';
  webhook: WebhookSummary;
}

/**
 * One custom webhook as the conversation shows it: its name and the fixed identifier the agent
 * knows it by, where its answers go, then the URL callers use and its task. Only a state that
 * needs attention gets a tag, and it reads the same as the Webhook page and Automations because
 * all three resolve it through `AutomationStatus`.
 */
const WebhookCard = ({ fold, keyAction, webhook }: WebhookCardProps) => {
  const { t } = useTranslation('plugin');
  const { t: tAgent } = useTranslation('agent');
  const deliveryLabel = useDeliveryLabel();
  const status = resolveAutomationStatus(webhook);

  const details = (
    <>
      {status.reasonKey && (
        <ToolResultSection>
          <AutomationStatusReason item={webhook} />
        </ToolResultSection>
      )}
      <ToolResultFields
        items={[
          {
            label: 'URL',
            value: webhook.endpoint && (
              <Flexbox horizontal align={'center'} gap={4}>
                <span>{webhook.endpoint}</span>
                <CopyButton
                  content={webhook.endpoint}
                  size={'small'}
                  title={tAgent('webhook.endpoint.copy')}
                />
              </Flexbox>
            ),
          },
          {
            label: t('builtins.builtin-webhook.render.instructions'),
            value: webhook.instructions,
          },
        ]}
      />
      {keyAction && canIssueKey(webhook) && (
        <ToolResultSection maxHeight={false}>
          <KeyIssuer first={keyAction === 'first'} webhookId={webhook.id} />
        </ToolResultSection>
      )}
    </>
  );

  const uniqueActiveTargets = (() => {
    const seen = new Set<string>();
    const list: Array<{
      channelId: string;
      channelTitle: string | null;
      isDirect?: boolean;
      threadId: string | null;
      threadTitle: string | null;
    }> = [];
    if (webhook.branches?.length) {
      for (const branch of webhook.branches) {
        if (!branch.enabled) continue;
        for (const target of branch.targets) {
          const key = target.threadId ? `${target.channelId}:${target.threadId}` : target.channelId;
          if (seen.has(key)) continue;
          seen.add(key);
          list.push(target);
        }
      }
      return list;
    }
    for (const route of webhook.routes ?? []) {
      if (!route.enabled) continue;
      const key = route.threadId ? `${route.channelId}:${route.threadId}` : route.channelId;
      if (seen.has(key)) continue;
      seen.add(key);
      list.push(route);
    }
    return list;
  })();
  const activeRouteCount = uniqueActiveTargets.length + (webhook.hiddenRouteCount ?? 0);
  const routeSummary =
    activeRouteCount > 1
      ? t('builtins.builtin-webhook.render.deliversToChannels', { count: activeRouteCount })
      : uniqueActiveTargets.length === 1
        ? uniqueActiveTargets[0].isDirect
          ? t('builtins.builtin-webhook.render.deliversToDirect')
          : deliveryLabel({
              channelId: uniqueActiveTargets[0].channelId,
              channelTitle: uniqueActiveTargets[0].channelTitle,
              threadId: uniqueActiveTargets[0].threadId,
              threadTitle: uniqueActiveTargets[0].threadTitle,
            })
        : activeRouteCount === 1
          ? tAgent('webhook.route.target.hidden')
          : !webhook.branches?.length && !webhook.routes?.length
            ? deliveryLabel(webhook.deliversTo)
            : undefined;

  const row = (
    <ToolResultRow
      defaultOpen={!!status.reasonKey}
      detail={fold && details}
      icon={<Icon icon={WebhookIcon} />}
      title={webhook.name?.trim() || tAgent('webhook.defaultName')}
      description={[
        webhook.identifier,
        tAgent(webhook.topicMode === 'reuse' ? 'webhook.topicMode.reuse' : 'webhook.topicMode.new'),
        routeSummary,
      ]
        .filter(Boolean)
        .join(' · ')}
      tags={
        <>
          {status.kind !== 'active' && <AutomationStatusTag item={webhook} />}
          {webhook.autoApprove && <Tag>{tAgent('webhook.autoApproveTag')}</Tag>}
        </>
      }
    />
  );
  if (fold) return row;

  return (
    <>
      <ToolResultList>{row}</ToolResultList>
      {details}
    </>
  );
};

export default WebhookCard;
