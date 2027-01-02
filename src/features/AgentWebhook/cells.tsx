'use client';

import { AGENT_CHAT_TOPIC_URL, CHANNEL_URL } from '@lobechat/const';
import { agentDisplayName, type InboundWebhookItem } from '@lobechat/types';
import { Center, Flexbox, Icon, Tag, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { MessageCircleIcon, WebhookIcon } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import AgentAvatar from '@/components/AgentAvatar';
import { ICON_SIZE } from '@/const/iconSize';
import {
  AutomationStatusDot,
  AutomationStatusReason,
} from '@/features/Automations/AutomationStatus';
import { EmptyValue, LastDeliveryCell } from '@/features/Automations/cells';
import ChannelTarget, {
  ChannelTargetLink,
  channelTargetOf,
} from '@/features/Automations/ChannelTarget';
import WorkspaceLink from '@/features/Workspace/WorkspaceLink';
import { useChannelsEnabled } from '@/hooks/useChannelsEnabled';

import { uniqueActiveWebhookTargets } from './routeTarget';

const styles = stylex.create({
  agentLink: {
    minInlineSize: 0,
    color: { 'default': cssVar.colorText, ':hover': cssVar.colorLink },
  },
  directLink: {
    alignItems: 'center',
    display: 'inline-flex',
    gap: '4px',
    minInlineSize: 0,
    fontSize: '12px',
    color: { 'default': cssVar.colorTextSecondary, ':hover': cssVar.colorLink },
  },
  directLinkText: {
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  muted: { fontSize: '12px', color: cssVar.colorTextTertiary },
  iconTile: {
    flex: 'none',
    inlineSize: '32px',
    blockSize: '32px',
    borderRadius: cssVar.borderRadius,
    backgroundColor: cssVar.colorFillTertiary,
    backgroundImage: 'none',
  },
  // In LiteTable's narrow card layout the value sits at the row's end, across from its label.
  statusCell: {
    alignItems: { 'default': 'flex-start', '@container (max-width: 800px)': 'flex-end' },
    minInlineSize: 0,
    textAlign: { 'default': 'start', '@container (max-width: 800px)': 'end' },
  },
  sub: {
    overflow: 'hidden',
    fontSize: '12px',
    color: cssVar.colorTextSecondary,
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  topicLink: {
    overflow: 'hidden',
    display: 'block',
    fontSize: '12px',
    color: { 'default': cssVar.colorTextSecondary, ':hover': cssVar.colorLink },
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
});

/**
 * The webhook's name, and under it the identifier the Agent knows it by and which Topic its calls
 * run in.
 */
export const WebhookNameCell = memo<{ item: InboundWebhookItem }>(({ item }) => {
  const { t } = useTranslation('agent');
  const source = item.source.kind === 'generic' ? item.source : undefined;
  const name = item.name?.trim() || t('webhook.defaultName');

  const topic =
    source?.topicMode === 'reuse' && source.topicId
      ? item.topic
        ? t('webhook.topic.continues', {
            title: item.topic.title?.trim() || t('webhook.topic.untitled'),
          })
        : // The picked Topic was deleted or moved; calls now go to the webhook's own.
          t('webhook.topic.pickedGone')
      : t(source?.topicMode === 'reuse' ? 'webhook.topicMode.reuse' : 'webhook.topicMode.new');
  const sub = [t('webhook.identifier', { identifier: item.identifier }), topic].join(' · ');

  return (
    <Flexbox horizontal align={'center'} gap={12} style={{ minWidth: 0, overflow: 'hidden' }}>
      <Center {...stylex.props(styles.iconTile)}>
        <Icon icon={WebhookIcon} size={ICON_SIZE.lg} />
      </Center>
      <Flexbox gap={2} style={{ minWidth: 0 }}>
        <Text ellipsis weight={500}>
          {name}
        </Text>
        <span title={sub} {...stylex.props(styles.sub)}>
          {sub}
        </span>
      </Flexbox>
    </Flexbox>
  );
});

WebhookNameCell.displayName = 'AgentWebhookNameCell';

/** Whether it runs, whether it skips tool approval, and why, when something is off. */
export const WebhookStatusCell = memo<{ item: InboundWebhookItem }>(({ item }) => {
  const { t } = useTranslation('agent');
  const autoApprove = item.source.kind === 'generic' && item.source.autoApprove;

  return (
    <Flexbox gap={4} {...stylex.props(styles.statusCell)}>
      <Flexbox horizontal align={'center'} gap={8} wrap={'wrap'}>
        <AutomationStatusDot item={item} />
        {autoApprove && <Tag color={'warning'}>{t('webhook.autoApproveTag')}</Tag>}
      </Flexbox>
      <AutomationStatusReason item={item} />
    </Flexbox>
  );
});

WebhookStatusCell.displayName = 'AgentWebhookStatusCell';

/**
 * Where a call's result is read: the active Channel routes (the first the viewer can see, and how
 * many more, counting those in Channels they are not in), else the Channel it posts to, else the
 * Topic it runs in.
 */
export const WebhookDeliveryCell = memo<{ item: InboundWebhookItem }>(({ item }) => {
  const { t } = useTranslation('agent');
  const channelsEnabled = useChannelsEnabled();
  const routes = channelsEnabled ? uniqueActiveWebhookTargets(item) : [];
  const total = routes.length + (channelsEnabled ? (item.hiddenRouteCount ?? 0) : 0);

  if (total > 0) {
    const first = routes.at(0);
    return (
      <Flexbox horizontal align={'center'} gap={6} style={{ minWidth: 0 }}>
        {!first ? (
          <span {...stylex.props(styles.muted)}>{t('webhook.route.target.hidden')}</span>
        ) : first.isDirect ? (
          <WorkspaceLink
            title={t('webhook.route.target.direct')}
            to={CHANNEL_URL(first.channelId, first.threadId, first.projectId)}
            {...stylex.props(styles.directLink)}
            onClick={(event) => event.stopPropagation()}
          >
            <Icon icon={MessageCircleIcon} size={ICON_SIZE.xs} />
            <span {...stylex.props(styles.directLinkText)}>{t('webhook.route.target.direct')}</span>
          </WorkspaceLink>
        ) : (
          <ChannelTargetLink
            visible={
              first.channelTitle === null
                ? null
                : {
                    id: first.channelId,
                    projectId: first.projectId,
                    threadId: first.threadId,
                    threadTitle: first.threadTitle,
                    title: first.channelTitle,
                  }
            }
          />
        )}
        {total > 1 && <Tag size={'small'}>+{total - 1}</Tag>}
      </Flexbox>
    );
  }
  if (channelsEnabled && channelTargetOf(item)) return <ChannelTarget item={item} />;
  if (item.agent && item.topic) {
    const title = item.topic.title?.trim() || t('webhook.topic.untitled');
    return (
      <WorkspaceLink
        title={title}
        to={AGENT_CHAT_TOPIC_URL(item.agent.id, item.topic.id)}
        {...stylex.props(styles.topicLink)}
        onClick={(event) => event.stopPropagation()}
      >
        {title}
      </WorkspaceLink>
    );
  }
  if (channelsEnabled) {
    return <span {...stylex.props(styles.muted)}>{t('webhook.delivery.topic')}</span>;
  }
  return <EmptyValue />;
});

WebhookDeliveryCell.displayName = 'AgentWebhookDeliveryCell';

/** The Agent a webhook wakes, linked to its webhook page, over where the result is read. */
export const WebhookTargetCell = memo<{ item: InboundWebhookItem }>(({ item }) => {
  const { t } = useTranslation('agent');
  if (!item.agent) return <WebhookDeliveryCell item={item} />;
  const agentName = agentDisplayName(item.agent, t('webhook.untitledAgent'));

  return (
    <Flexbox gap={2} style={{ minWidth: 0 }}>
      <WorkspaceLink
        to={`/agent/${item.agent.id}/webhook`}
        {...stylex.props(styles.agentLink)}
        onClick={(event) => event.stopPropagation()}
      >
        <Flexbox horizontal align={'center'} gap={6} style={{ minWidth: 0 }}>
          <AgentAvatar
            agentId={item.agent.id}
            avatar={item.agent.avatar}
            background={item.agent.backgroundColor ?? undefined}
            name={agentName}
            size={18}
            style={{ flex: 'none' }}
          />
          <Text ellipsis>{agentName}</Text>
        </Flexbox>
      </WorkspaceLink>
      <WebhookDeliveryCell item={item} />
    </Flexbox>
  );
});

WebhookTargetCell.displayName = 'AgentWebhookTargetCell';

/** When it was last called; "No calls yet" before the first. */
export const WebhookLastCallCell = memo<{ at: string | null }>(({ at }) => {
  const { t } = useTranslation('agent');
  if (!at) return <span {...stylex.props(styles.muted)}>{t('webhook.noCalls')}</span>;
  return <LastDeliveryCell at={at} />;
});

WebhookLastCallCell.displayName = 'AgentWebhookLastCallCell';
