'use client';

import type { InboundWebhookItem } from '@lobechat/types';
import { ActionIcon, type DropdownItem, DropdownMenu, Flexbox, Icon, Switch } from '@lobehub/ui';
import {
  CopyIcon,
  HistoryIcon,
  InfoIcon,
  KeyRoundIcon,
  MoreHorizontalIcon,
  PencilIcon,
  SendIcon,
  Trash2Icon,
} from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { useChannelsEnabled } from '@/hooks/useChannelsEnabled';

import { hasWebhookDetails } from './hasWebhookDetails';
import { useWebhookRowActions, type WebhookRowCallbacks } from './useWebhookRowActions';

interface RowActionsProps extends WebhookRowCallbacks {
  agentId?: string;
  item: InboundWebhookItem;
}

/**
 * The switch that pauses a webhook, then a menu: what to read (details, URL, recent calls), what to
 * run (a test), what to change (edit, new key) and delete. Changing it takes the creator or a
 * workspace admin (`canConfigure`); pausing, the log and delete follow `canManage`.
 */
const RowActions = memo<RowActionsProps>(({ agentId, item, onChange, onRemoved }) => {
  const { t } = useTranslation('agent');
  const channelsEnabled = useChannelsEnabled();
  const actions = useWebhookRowActions(item, { agentId, onChange, onRemoved });

  const read: DropdownItem[] = [
    ...(hasWebhookDetails(item, { agentId, channelsEnabled })
      ? [
          {
            icon: <Icon icon={InfoIcon} />,
            key: 'details',
            label: t('webhook.actions.details'),
            onClick: actions.openDetails,
          },
        ]
      : []),
    ...(item.endpoint
      ? [
          {
            icon: <Icon icon={CopyIcon} />,
            key: 'copy',
            label: t('webhook.endpoint.copy'),
            onClick: () => void actions.copyEndpoint(),
          },
        ]
      : []),
    ...(item.canManage
      ? [
          {
            icon: <Icon icon={HistoryIcon} />,
            key: 'deliveries',
            label: t('webhook.actions.deliveries'),
            onClick: actions.openDeliveries,
          },
        ]
      : []),
  ];

  const change: DropdownItem[] = item.canConfigure
    ? [
        {
          disabled: item.status === 'paused' || actions.testing,
          icon: <Icon icon={SendIcon} />,
          key: 'test',
          label: t('webhook.actions.test'),
          onClick: () => void actions.sendTest(),
        },
        {
          icon: <Icon icon={PencilIcon} />,
          key: 'edit',
          label: t('webhook.actions.edit'),
          onClick: actions.edit,
        },
        {
          icon: <Icon icon={KeyRoundIcon} />,
          key: 'rotate',
          label: t('webhook.actions.rotate'),
          onClick: actions.rotate,
        },
      ]
    : [];

  const destroy: DropdownItem[] = item.canManage
    ? [
        {
          danger: true,
          icon: <Icon icon={Trash2Icon} />,
          key: 'delete',
          label: t('webhook.actions.delete'),
          onClick: actions.remove,
        },
      ]
    : [];

  const menu = [read, change, destroy]
    .filter((group) => group.length > 0)
    .flatMap((group, index) =>
      index === 0 ? group : [{ type: 'divider' } satisfies DropdownItem, ...group],
    );

  return (
    // Clicks stay here: the row itself opens the details.
    <Flexbox horizontal align={'center'} gap={8} onClick={(event) => event.stopPropagation()}>
      {item.canManage && (
        <Switch
          aria-label={t(actions.active ? 'webhook.actions.pause' : 'webhook.actions.resume')}
          checked={actions.active}
          loading={actions.switching}
          size={'small'}
          title={t(actions.active ? 'webhook.actions.pause' : 'webhook.actions.resume')}
          onChange={actions.setActive}
        />
      )}
      {menu.length > 0 && (
        <DropdownMenu items={menu} placement={'bottomRight'}>
          <ActionIcon
            aria-label={t('webhook.actions.more')}
            icon={MoreHorizontalIcon}
            size={'small'}
            title={t('webhook.actions.more')}
          />
        </DropdownMenu>
      )}
    </Flexbox>
  );
});

RowActions.displayName = 'AgentWebhookRowActions';

export default RowActions;
