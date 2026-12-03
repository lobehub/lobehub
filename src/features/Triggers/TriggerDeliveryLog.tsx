'use client';

import { AGENT_CHAT_TOPIC_URL } from '@lobechat/const';
import type { InboundWebhookDeliveryItem, InboundWebhookDeliveryPage } from '@lobechat/types';
import { ActionIcon, Button, Flexbox, Icon, Tag, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import dayjs from 'dayjs';
import relativeTime from 'dayjs/plugin/relativeTime';
import { ChevronDownIcon, ChevronRightIcon, ExternalLinkIcon, RotateCwIcon } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import AsyncBoundary from '@/components/AsyncBoundary';
import { type OlderDeliveryPages, visibleDeliveries } from '@/features/AgentWebhook/deliveryPages';
import WorkspaceLink from '@/features/Workspace/WorkspaceLink';
import { useClientDataSWR } from '@/libs/swr';
import { inboundWebhookService } from '@/services/inboundWebhook';

dayjs.extend(relativeTime);

export const TRIGGER_DELIVERIES_SWR_KEY = 'trigger-deliveries';

const POLL_INTERVAL_MS = 2500;

const styles = stylex.create({
  expandedPayload: {
    overflow: 'auto',
    maxBlockSize: '200px',
    margin: 0,
    paddingBlock: '8px',
    paddingInline: '12px',
    borderRadius: cssVar.borderRadiusSM,
    fontFamily: cssVar.fontFamilyCode,
    fontSize: '12px',
    lineHeight: 1.5,
    color: cssVar.colorTextSecondary,
    whiteSpace: 'pre-wrap',
    wordBreak: 'break-word',
    backgroundColor: cssVar.colorFillQuaternary,
    backgroundImage: 'none',
  },
  list: {
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: cssVar.borderRadius,
    overflow: 'hidden',
  },
  polling: { fontSize: '12px', color: cssVar.colorPrimary },
  preview: {
    overflow: 'hidden',
    flex: '1',
    minInlineSize: 0,
    fontFamily: cssVar.fontFamilyCode,
    fontSize: '12px',
    color: cssVar.colorTextSecondary,
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  reason: { fontSize: '12px', color: cssVar.colorTextSecondary },
  row: {
    paddingBlock: '8px',
    paddingInline: '12px',
    borderBlockEndWidth: '1px',
    borderBlockEndStyle: 'solid',
    borderBlockEndColor: { 'default': cssVar.colorBorderSecondary, ':last-child': 'transparent' },
    backgroundColor: { 'default': 'transparent', ':hover': cssVar.colorFillQuaternary },
    backgroundImage: 'none',
  },
  rowButton: {
    appearance: 'none',
    display: 'flex',
    alignItems: 'center',
    gap: '8px',
    inlineSize: '100%',
    paddingBlock: 0,
    paddingInline: 0,
    borderWidth: 0,
    borderStyle: 'none',
    font: 'inherit',
    color: 'inherit',
    textAlign: 'start',
    cursor: 'pointer',
    backgroundColor: 'transparent',
    backgroundImage: 'none',
  },
  time: { flex: 'none', fontSize: '12px', color: cssVar.colorTextTertiary },
  topicLink: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '4px',
    fontSize: '12px',
    color: { 'default': cssVar.colorLink, ':hover': cssVar.colorLinkHover },
  },
});

const STATUS_COLOR: Record<InboundWebhookDeliveryItem['status'], string | undefined> = {
  failed: 'error',
  ignored: undefined,
  pending: 'processing',
  processed: 'success',
};

const KNOWN_REASONS = new Set([
  'agent_start_failed',
  'channel_unavailable',
  'feature_disabled',
  'insufficient_budget',
  'owner_access_revoked',
  'target_removed',
  'task_archived',
  'topic_busy',
  'wake_cap',
  'webhook_paused',
  'webhook_removed',
]);

const formatPreview = (raw: string) => {
  try {
    return JSON.stringify(JSON.parse(raw), null, 2);
  } catch {
    return raw;
  }
};

export interface TriggerDeliveryLogProps {
  agentId: string;
  triggerId: string;
}

/**
 * Unified activity log for both App Events (`mcp_events`) and Webhooks (`generic`).
 * Auto-polls while any delivery is `pending` so "Send test" resolves live without manual refresh.
 */
export const TriggerDeliveryLog = ({ agentId, triggerId }: TriggerDeliveryLogProps) => {
  const { t } = useTranslation(['agent', 'setting']);
  const [older, setOlder] = useState<OlderDeliveryPages>();
  const [loadingMore, setLoadingMore] = useState(false);
  const [expandedId, setExpandedId] = useState<string>();

  const first = useClientDataSWR<InboundWebhookDeliveryPage>(
    [TRIGGER_DELIVERIES_SWR_KEY, triggerId],
    () => inboundWebhookService.listDeliveries(triggerId),
    {
      refreshInterval: (latest) =>
        latest?.items.some((item) => item.status === 'pending') ? POLL_INTERVAL_MS : 0,
    },
  );

  const { items, nextCursor, older: current } = visibleDeliveries(first.data, older);
  const hasPending = items.some((item) => item.status === 'pending');

  const loadMore = async () => {
    if (!nextCursor) return;
    setLoadingMore(true);
    try {
      const page = await inboundWebhookService.listDeliveries(triggerId, nextCursor);
      setOlder({
        after: first.data?.nextCursor,
        page: {
          items: [...(current?.items ?? []), ...(page.items ?? [])],
          nextCursor: page.nextCursor,
        },
      });
    } finally {
      setLoadingMore(false);
    }
  };

  const reload = () => {
    setOlder(undefined);
    void first.mutate();
  };

  return (
    <Flexbox gap={10}>
      <Flexbox horizontal align={'center'} justify={'space-between'}>
        <Flexbox horizontal align={'center'} gap={8}>
          <Text type={'secondary'}>{t('webhook.deliveries.title')}</Text>
          {hasPending && (
            <span {...stylex.props(styles.polling)}>
              {t('triggers.polling', { ns: 'setting' })}
            </span>
          )}
        </Flexbox>
        <ActionIcon
          icon={RotateCwIcon}
          loading={first.isValidating}
          size={'small'}
          title={t('webhook.deliveries.refresh')}
          onClick={reload}
        />
      </Flexbox>

      <AsyncBoundary
        data={first.data}
        error={first.error}
        errorVariant={'block'}
        isEmpty={items.length === 0}
        isLoading={first.isLoading}
        empty={
          <Text style={{ fontSize: 13, paddingBlock: 16 }} type={'secondary'}>
            {t('webhook.deliveries.empty')}
          </Text>
        }
        onRetry={reload}
      >
        <Flexbox {...stylex.props(styles.list)}>
          {items.map((item) => {
            const expanded = expandedId === item.id;
            const hasPayload = !item.payloadPurged && !!item.preview;

            return (
              <Flexbox gap={6} key={item.id} {...stylex.props(styles.row)}>
                <button
                  aria-expanded={expanded}
                  type={'button'}
                  {...stylex.props(styles.rowButton)}
                  onClick={() => setExpandedId(expanded ? undefined : item.id)}
                >
                  <Icon
                    icon={expanded ? ChevronDownIcon : ChevronRightIcon}
                    size={14}
                    style={{ flex: 'none', opacity: 0.6 }}
                  />
                  <Tag color={STATUS_COLOR[item.status]}>
                    {t(`webhook.deliveries.status.${item.status}`)}
                  </Tag>
                  {item.test && <Tag>{t('webhook.deliveries.test')}</Tag>}
                  {item.threadKey && (
                    <Tag>{t('webhook.deliveries.thread', { thread: item.threadKey })}</Tag>
                  )}
                  <span {...stylex.props(styles.preview)}>
                    {item.payloadPurged ? t('webhook.deliveries.purged') : item.preview || '--'}
                  </span>
                  <span
                    title={dayjs(item.receivedAt).format('YYYY-MM-DD HH:mm:ss')}
                    {...stylex.props(styles.time)}
                  >
                    {dayjs(item.receivedAt).fromNow()}
                  </span>
                </button>

                {item.reason && item.status !== 'processed' && (
                  <span {...stylex.props(styles.reason)}>
                    {t(
                      `webhook.deliveries.reason.${KNOWN_REASONS.has(item.reason) ? item.reason : 'unknown'}` as any,
                    )}
                  </span>
                )}

                {item.topic && agentId && (
                  <Flexbox horizontal align={'center'} gap={6}>
                    <WorkspaceLink
                      to={AGENT_CHAT_TOPIC_URL(agentId, item.topic.id)}
                      {...stylex.props(styles.topicLink)}
                    >
                      <span>
                        {item.topic.title?.trim() || t('webhook.deliveries.untitledTopic')}
                      </span>
                      <Icon icon={ExternalLinkIcon} size={12} />
                    </WorkspaceLink>
                  </Flexbox>
                )}

                {expanded && hasPayload && (
                  <pre {...stylex.props(styles.expandedPayload)}>
                    {formatPreview(item.preview!)}
                  </pre>
                )}
              </Flexbox>
            );
          })}
        </Flexbox>

        {nextCursor && (
          <Button loading={loadingMore} size={'small'} variant={'ghost'} onClick={loadMore}>
            {t('webhook.deliveries.loadMore')}
          </Button>
        )}
      </AsyncBoundary>
    </Flexbox>
  );
};
