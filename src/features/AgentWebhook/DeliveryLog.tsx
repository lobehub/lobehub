'use client';

import { AGENT_CHAT_TOPIC_URL, CHANNEL_URL } from '@lobechat/const';
import type {
  InboundWebhookDeliveredChannel,
  InboundWebhookDeliveryItem,
  InboundWebhookDeliveryPage,
} from '@lobechat/types';
import { ActionIcon, Button, Flexbox, Icon, Tag, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import dayjs from 'dayjs';
import relativeTime from 'dayjs/plugin/relativeTime';
import { HashIcon, MessageCircleIcon, RotateCwIcon, SendIcon } from 'lucide-react';
import { memo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import AsyncBoundary from '@/components/AsyncBoundary';
import LiteTable, { type LiteTableColumn } from '@/components/LiteTable';
import { ICON_SIZE } from '@/const/iconSize';
import WorkspaceLink from '@/features/Workspace/WorkspaceLink';
import { useChannelsEnabled } from '@/hooks/useChannelsEnabled';
import { useClientDataSWR } from '@/libs/swr';
import { inboundWebhookService } from '@/services/inboundWebhook';

import { type OlderDeliveryPages, visibleDeliveries } from './deliveryPages';

dayjs.extend(relativeTime);

export const WEBHOOK_DELIVERIES_SWR_KEY = 'agent-webhook-deliveries';

const styles = stylex.create({
  channelLink: {
    alignItems: 'center',
    display: 'inline-flex',
    gap: '4px',
    maxInlineSize: '100%',
    fontSize: '12px',
    color: { 'default': cssVar.colorText, ':hover': cssVar.colorLink },
  },
  channelLinkText: {
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  muted: { fontSize: '12px', color: cssVar.colorTextTertiary },
  preview: {
    overflow: 'hidden',
    minInlineSize: 0,
    fontFamily: cssVar.fontFamilyCode,
    fontSize: '12px',
    color: cssVar.colorTextSecondary,
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  reason: { fontSize: '12px', color: cssVar.colorTextSecondary },
  topicLink: {
    overflow: 'hidden',
    display: 'block',
    fontSize: '12px',
    color: { 'default': cssVar.colorTextSecondary, ':hover': cssVar.colorLink },
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
});

const STATUS_COLOR: Record<InboundWebhookDeliveryItem['status'], string | undefined> = {
  failed: 'error',
  ignored: undefined,
  pending: 'processing',
  processed: 'success',
};

/** Why a delivery did not wake the Agent, in the page's words; unknown reasons read generically. */
const KNOWN_REASONS = new Set([
  'agent_start_failed',
  'feature_disabled',
  'insufficient_budget',
  'target_removed',
  'topic_busy',
  'wake_cap',
  'webhook_paused',
  'webhook_removed',
]);

interface DeliveryLogProps {
  agentId: string;
  /** Optional inline "Send test" action when embedded in the unified panel. */
  canSendTest?: boolean;
  onSendTest?: () => Promise<void>;
  sendingTest?: boolean;
  testDisabled?: boolean;
  webhookId: string;
}

/**
 * The webhook's recent calls: when each arrived, what became of it, where its answer was posted,
 * what it carried, and the Topic it ran in. Mounted only when opened, so a page of webhooks costs
 * one request each only when asked.
 */
const DeliveryLog = memo<DeliveryLogProps>(
  ({ agentId, canSendTest, onSendTest, sendingTest, testDisabled, webhookId }) => {
    const { t } = useTranslation('agent');
    const channelsEnabled = useChannelsEnabled();
    const first = useClientDataSWR<InboundWebhookDeliveryPage>(
      [WEBHOOK_DELIVERIES_SWR_KEY, webhookId],
      () => inboundWebhookService.listDeliveries(webhookId),
    );
    // Older pages, appended by "Load more"; dropped when the first page moves (see visibleDeliveries).
    const [older, setOlder] = useState<OlderDeliveryPages>();
    const [loadingMore, setLoadingMore] = useState(false);
    const { items, nextCursor, older: current } = visibleDeliveries(first.data, older);

    const loadMore = async () => {
      if (!nextCursor) return;
      setLoadingMore(true);
      try {
        const page = await inboundWebhookService.listDeliveries(webhookId, nextCursor);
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

    const handleSendTest = async () => {
      if (!onSendTest) return;
      await onSendTest();
      reload();
    };

    const renderDeliveredChannel = (post: InboundWebhookDeliveredChannel) => {
      if (!post.channelId || (!post.isDirect && post.channelTitle === null)) {
        return (
          <span key={post.messageId} {...stylex.props(styles.muted)}>
            {t('webhook.route.target.hidden')}
          </span>
        );
      }
      const baseTitle = post.isDirect
        ? t('webhook.route.target.direct')
        : post.channelTitle?.trim() || t('webhook.route.target.untitledChannel');
      const label = post.threadId
        ? t('webhook.route.target.thread', {
            channel: baseTitle,
            thread: post.threadTitle?.trim() || t('webhook.route.target.untitledThread'),
          })
        : baseTitle;
      return (
        <WorkspaceLink
          key={post.messageId}
          title={label}
          to={CHANNEL_URL(post.channelId, post.threadId, post.projectId)}
          {...stylex.props(styles.channelLink)}
        >
          <Icon icon={post.isDirect ? MessageCircleIcon : HashIcon} size={ICON_SIZE.xs} />
          <span {...stylex.props(styles.channelLinkText)}>{label}</span>
        </WorkspaceLink>
      );
    };

    const columns: LiteTableColumn<InboundWebhookDeliveryItem>[] = [
      {
        key: 'receivedAt',
        listSlot: 'title',
        render: (item) => (
          <span title={dayjs(item.receivedAt).format('YYYY-MM-DD HH:mm:ss')}>
            {dayjs(item.receivedAt).fromNow()}
          </span>
        ),
        title: t('webhook.deliveries.columns.receivedAt'),
        width: 112,
      },
      {
        key: 'status',
        render: (item) => (
          <Flexbox gap={2}>
            <Flexbox horizontal align={'center'} gap={4}>
              <Tag color={STATUS_COLOR[item.status]}>
                {t(`webhook.deliveries.status.${item.status}`)}
              </Tag>
              {item.test && <Tag>{t('webhook.deliveries.test')}</Tag>}
            </Flexbox>
            {item.reason && item.status !== 'processed' && (
              <span {...stylex.props(styles.reason)}>
                {t(
                  `webhook.deliveries.reason.${KNOWN_REASONS.has(item.reason) ? item.reason : 'unknown'}` as any,
                )}
              </span>
            )}
          </Flexbox>
        ),
        title: t('webhook.deliveries.columns.status'),
        width: 130,
      },
      ...(channelsEnabled
        ? [
            {
              key: 'deliveredTo',
              render: (item: InboundWebhookDeliveryItem) => {
                if (item.deliveredTo?.length) {
                  return (
                    <Flexbox gap={2} style={{ minWidth: 0 }}>
                      {item.deliveredTo.map((post) => renderDeliveredChannel(post))}
                    </Flexbox>
                  );
                }
                if (item.deliveryOutcome === 'silent') {
                  return (
                    <span {...stylex.props(styles.muted)}>
                      {t('webhook.deliveries.outcome.silent')}
                    </span>
                  );
                }
                if (item.deliveryOutcome === 'topic_only') {
                  return (
                    <span {...stylex.props(styles.muted)}>
                      {t('webhook.deliveries.outcome.topicOnly')}
                    </span>
                  );
                }
                return <span {...stylex.props(styles.muted)}>--</span>;
              },
              title: t('webhook.deliveries.columns.deliveredTo'),
              width: 168,
            },
          ]
        : []),
      {
        key: 'request',
        render: (item) =>
          item.payloadPurged ? (
            <span {...stylex.props(styles.muted)}>{t('webhook.deliveries.purged')}</span>
          ) : (
            <Flexbox gap={2} style={{ minWidth: 0 }}>
              {item.threadKey && (
                <span {...stylex.props(styles.reason)}>
                  {t('webhook.deliveries.thread', { thread: item.threadKey })}
                </span>
              )}
              <span title={item.preview ?? ''} {...stylex.props(styles.preview)}>
                {item.preview}
              </span>
            </Flexbox>
          ),
        title: t('webhook.deliveries.columns.request'),
      },
      {
        key: 'topic',
        render: (item) =>
          item.topic ? (
            <WorkspaceLink
              to={AGENT_CHAT_TOPIC_URL(agentId, item.topic.id)}
              {...stylex.props(styles.topicLink)}
            >
              {item.topic.title?.trim() || t('webhook.deliveries.untitledTopic')}
            </WorkspaceLink>
          ) : (
            <span {...stylex.props(styles.muted)}>--</span>
          ),
        title: t('webhook.deliveries.columns.topic'),
        width: 148,
      },
    ];

    return (
      <Flexbox gap={8}>
        <Flexbox horizontal align={'center'} gap={8} justify={'space-between'}>
          <Text type={'secondary'}>{t('webhook.deliveries.title')}</Text>
          <Flexbox horizontal align={'center'} gap={4}>
            {canSendTest && onSendTest && (
              <Button
                disabled={testDisabled}
                icon={SendIcon}
                loading={sendingTest}
                size={'small'}
                variant={'outline'}
                onClick={() => void handleSendTest()}
              >
                {t('webhook.actions.test')}
              </Button>
            )}
            <ActionIcon
              icon={RotateCwIcon}
              loading={first.isValidating}
              size={'small'}
              title={t('webhook.deliveries.refresh')}
              onClick={reload}
            />
          </Flexbox>
        </Flexbox>
        <AsyncBoundary
          data={first.data}
          error={first.error}
          errorVariant={'block'}
          isEmpty={items.length === 0}
          isLoading={first.isLoading}
          loading={<LiteTable loading columns={columns} rowKey={(item) => item.id} />}
          empty={
            <Text style={{ fontSize: 12, paddingBlock: 12 }} type={'secondary'}>
              {t('webhook.deliveries.empty')}
            </Text>
          }
          onRetry={reload}
        >
          <LiteTable
            columns={columns}
            dataSource={items}
            rowKey={(item) => item.id}
            tableLayout={'fixed'}
          />
          {nextCursor && (
            <Button loading={loadingMore} size={'small'} variant={'ghost'} onClick={loadMore}>
              {t('webhook.deliveries.loadMore')}
            </Button>
          )}
        </AsyncBoundary>
      </Flexbox>
    );
  },
);

DeliveryLog.displayName = 'AgentWebhookDeliveryLog';

export default DeliveryLog;
