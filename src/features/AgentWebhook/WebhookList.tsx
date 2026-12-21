'use client';

import type { InboundWebhookItem } from '@lobechat/types';
import { Text } from '@lobehub/ui';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { useActiveWorkspaceId } from '@/business/client/hooks/useActiveWorkspaceId';
import { useWorkspaceMemberProfiles } from '@/business/client/hooks/useWorkspaceMemberProfiles';
import LiteTable, { type LiteTableColumn } from '@/components/LiteTable';
import { EmptyValue } from '@/features/Automations/cells';
import { useChannelsEnabled } from '@/hooks/useChannelsEnabled';
import { useUserStore } from '@/store/user';
import { userProfileSelectors } from '@/store/user/selectors';

import {
  WebhookDeliveryCell,
  WebhookLastCallCell,
  WebhookNameCell,
  WebhookStatusCell,
  WebhookTargetCell,
} from './cells';
import { hasWebhookDetails } from './hasWebhookDetails';
import RowActions from './RowActions';
import { type WebhookRowCallbacks } from './useWebhookRowActions';
import { openWebhookDetailsModal } from './WebhookDetails';

/** Widths for every column but the name, which takes the rest; shared with the loading rows. */
const COLUMN_WIDTH = {
  actions: 60,
  creator: '13%',
  lastCall: '14%',
  status: '20%',
  target: '24%',
} as const;

interface WebhookListProps extends WebhookRowCallbacks {
  /**
   * Set on one agent's page: every row is that agent's, so the target column shows only delivery,
   * and the rows act on this agent even when a row arrives without its agent ref.
   */
  agentId?: string;
  dataSource?: InboundWebhookItem[];
  loading?: boolean;
}

/**
 * Webhooks as one row each: what it is, whether it runs, whom it wakes and where the result goes,
 * and when it was last called. The URL, task, routes and how to call it open from the row (click
 * it, or "…" → Details); the rest of what a webhook can do lives in that menu.
 */
const WebhookList = memo<WebhookListProps>(
  ({ agentId, dataSource, loading, onChange, onRemoved }) => {
    const { t } = useTranslation('agent');
    const channelsEnabled = useChannelsEnabled();
    const workspaceId = useActiveWorkspaceId();
    const profiles = useWorkspaceMemberProfiles();
    const userId = useUserStore(userProfileSelectors.userId);

    const columns: LiteTableColumn<InboundWebhookItem>[] = [
      {
        key: 'name',
        listSlot: 'title',
        render: (item) => <WebhookNameCell item={item} />,
        title: t('webhook.columns.name'),
      },
      ...(workspaceId
        ? [
            {
              key: 'creator',
              render: ({ creatorId }: InboundWebhookItem) => {
                const profile = profiles.get(creatorId);
                const name =
                  creatorId === userId
                    ? t('webhook.creator.me')
                    : profile?.fullName || profile?.username;
                return name ? (
                  <Text ellipsis title={name}>
                    {name}
                  </Text>
                ) : (
                  <EmptyValue />
                );
              },
              title: t('webhook.columns.creator'),
              width: COLUMN_WIDTH.creator,
            },
          ]
        : []),
      {
        key: 'status',
        render: (item) => <WebhookStatusCell item={item} />,
        title: t('webhook.columns.status'),
        width: COLUMN_WIDTH.status,
      },
      agentId
        ? {
            key: 'delivery',
            render: (item) => <WebhookDeliveryCell item={item} />,
            title: t('webhook.columns.delivery'),
            width: COLUMN_WIDTH.target,
          }
        : {
            key: 'target',
            render: (item) => <WebhookTargetCell item={item} />,
            title: t('webhook.columns.target'),
            width: COLUMN_WIDTH.target,
          },
      {
        key: 'lastCall',
        render: (item) => <WebhookLastCallCell at={item.lastDeliveryAt} />,
        title: t('webhook.columns.lastCall'),
        width: COLUMN_WIDTH.lastCall,
      },
      {
        key: 'actions',
        listSlot: 'extra',
        render: (item) => (
          <RowActions agentId={agentId} item={item} onChange={onChange} onRemoved={onRemoved} />
        ),
        title: '',
        width: COLUMN_WIDTH.actions,
      },
    ];

    const openDetails = (item: InboundWebhookItem) => {
      if (!hasWebhookDetails(item, { agentId, channelsEnabled })) return;
      openWebhookDetailsModal({
        agentId,
        item,
        onChange,
        title: item.name?.trim() || t('webhook.defaultName'),
      });
    };

    return (
      <LiteTable
        columns={columns}
        dataSource={dataSource}
        listBreakpoint={800}
        loading={loading}
        rowKey={(item) => item.id}
        tableLayout={'fixed'}
        onRowClick={openDetails}
      />
    );
  },
);

WebhookList.displayName = 'AgentWebhookList';

export default WebhookList;
