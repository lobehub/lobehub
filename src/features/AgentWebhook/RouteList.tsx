'use client';

import { CHANNEL_URL } from '@lobechat/const';
import {
  type InboundWebhookItem,
  type InboundWebhookRouteItem,
  MAX_INBOUND_WEBHOOK_ROUTES,
} from '@lobechat/types';
import {
  ActionIcon,
  Button,
  confirmModal,
  type DropdownItem,
  DropdownMenu,
  Flexbox,
  Icon,
  Switch,
  Tag,
  Text,
  toast,
} from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { HashIcon, MoreHorizontalIcon, PencilIcon, PlusIcon, Trash2Icon } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { getErrorDetail } from '@/components/InlineErrorText/errorDetail';
import WorkspaceLink from '@/features/Workspace/WorkspaceLink';
import { inboundWebhookService } from '@/services/inboundWebhook';

import { openWebhookRouteModal } from './RouteFormModal';

/** A webhook with more routes than this opens with the rest folded away. */
const COLLAPSED_COUNT = 5;

const styles = stylex.create({
  heading: { fontSize: '12px', fontWeight: 500, color: cssVar.colorTextSecondary },
  icon: { flex: 'none', color: cssVar.colorTextTertiary },
  link: {
    overflow: 'hidden',
    color: { 'default': cssVar.colorText, ':hover': cssVar.colorLink },
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  // A paused route posts nothing: its name steps back, and the tag beside it says why.
  linkPaused: { color: { 'default': cssVar.colorTextTertiary, ':hover': cssVar.colorLink } },
  muted: { fontSize: '12px', color: cssVar.colorTextTertiary },
  // Rows are told apart by a hairline, not by boxes: the webhook's block is already the card.
  row: {
    paddingBlock: '8px',
    borderBlockStartWidth: '1px',
    borderBlockStartStyle: 'solid',
    borderBlockStartColor: cssVar.colorBorderSecondary,
  },
  text: { flex: '1', minInlineSize: 0 },
});

interface RouteListProps {
  agentId: string;
  /** Whether routes can be added here: the viewer configures the webhook and Channels are on. */
  canAdd: boolean;
  item: InboundWebhookItem;
  onChange: (item: InboundWebhookItem) => void;
}

/**
 * Where a webhook's calls are posted: one row per Channel route, with what belongs there. The
 * agent reads every active route on each call and posts only where the call matches. Whoever
 * configures the webhook can pause, change or delete a route; everyone else reads the list.
 */
const RouteList = ({ agentId, canAdd, item, onChange }: RouteListProps) => {
  const { t } = useTranslation('agent');
  const [expanded, setExpanded] = useState(false);
  /** Routes whose switch is being saved, with the state it is moving to. */
  const [pending, setPending] = useState<Record<string, boolean>>({});
  const routes = item.routes ?? [];
  if (routes.length === 0) return null;

  const canEdit = item.canConfigure;
  const autoApprove = item.source.kind === 'generic' && item.source.autoApprove;
  const shown = expanded ? routes : routes.slice(0, COLLAPSED_COUNT);
  const atLimit = routes.length >= MAX_INBOUND_WEBHOOK_ROUTES;

  const channelName = (route: InboundWebhookRouteItem) =>
    route.channelTitle === null
      ? t('webhook.route.target.hidden')
      : route.channelTitle.trim() || t('webhook.route.target.untitledChannel');
  const targetLabel = (route: InboundWebhookRouteItem) =>
    route.threadId
      ? t('webhook.route.target.thread', {
          channel: channelName(route),
          thread: route.threadTitle?.trim() || t('webhook.route.target.untitledThread'),
        })
      : channelName(route);

  const save = async (
    route: InboundWebhookRouteItem,
    enabled: boolean,
    turnOnAutoApprove: boolean,
  ) => {
    setPending((current) => ({ ...current, [route.id]: enabled }));
    try {
      const result = await inboundWebhookService.upsertRoute(
        item.id,
        {
          channelId: route.channelId,
          enabled,
          id: route.id,
          instructions: route.instructions,
          ...(route.threadId && { threadId: route.threadId }),
        },
        turnOnAutoApprove ? true : undefined,
      );
      onChange(result.item);
      toast.success(t(enabled ? 'webhook.route.resumed' : 'webhook.route.paused'));
    } catch (error) {
      // The server's reason goes with it: a route whose Channel was archived or left cannot be
      // saved again, and "try again" alone would never work.
      toast.error({
        description: getErrorDetail(error),
        title: t('webhook.route.updateFailed'),
      });
    } finally {
      setPending(({ [route.id]: _done, ...rest }) => rest);
    }
  };

  // Posting to a Channel needs the webhook to auto-approve, a change to what every call of it may
  // do: resuming a route says so first instead of turning it on quietly.
  const setEnabled = (route: InboundWebhookRouteItem, enabled: boolean) => {
    if (!enabled || autoApprove) return void save(route, enabled, false);
    confirmModal({
      cancelText: t('webhook.cancel'),
      content: t('webhook.route.resume.content'),
      okText: t('webhook.route.resume.ok'),
      onOk: () => save(route, true, true),
      title: t('webhook.route.resume.title'),
    });
  };

  const remove = (route: InboundWebhookRouteItem) =>
    confirmModal({
      cancelText: t('webhook.cancel'),
      content: t('webhook.route.delete.content', { target: targetLabel(route) }),
      okButtonProps: { danger: true },
      okText: t('webhook.route.delete.ok'),
      onOk: async () => {
        try {
          onChange(await inboundWebhookService.removeRoute(item.id, route.id));
          toast.success(t('webhook.route.delete.done'));
        } catch {
          toast.error(t('webhook.route.delete.failed'));
        }
      },
      title: t('webhook.route.delete.title'),
    });

  const menuOf = (route: InboundWebhookRouteItem): DropdownItem[] => [
    {
      icon: <Icon icon={PencilIcon} />,
      key: 'edit',
      label: t('webhook.actions.edit'),
      onClick: () => openWebhookRouteModal({ agentId, item, onSaved: onChange, route }),
    },
    { type: 'divider' },
    {
      danger: true,
      icon: <Icon icon={Trash2Icon} />,
      key: 'delete',
      label: t('webhook.actions.delete'),
      onClick: () => remove(route),
    },
  ];

  return (
    <Flexbox>
      <Flexbox horizontal align={'center'} gap={8} justify={'space-between'} paddingBlock={4}>
        <span {...stylex.props(styles.heading)}>{t('webhook.route.title')}</span>
        {canAdd &&
          (atLimit ? (
            <span {...stylex.props(styles.muted)}>
              {t('webhook.route.limit', { count: MAX_INBOUND_WEBHOOK_ROUTES })}
            </span>
          ) : (
            <Button
              icon={PlusIcon}
              size={'small'}
              variant={'ghost'}
              onClick={() => openWebhookRouteModal({ agentId, item, onSaved: onChange })}
            >
              {t('webhook.route.form.add')}
            </Button>
          ))}
      </Flexbox>
      {shown.map((route) => {
        const enabled = pending[route.id] ?? route.enabled;
        const label = targetLabel(route);
        return (
          <Flexbox horizontal align={'center'} gap={8} key={route.id} {...stylex.props(styles.row)}>
            <Flexbox gap={2} {...stylex.props(styles.text)}>
              <Flexbox horizontal align={'center'} gap={6} style={{ minWidth: 0 }}>
                <Icon className={stylex.props(styles.icon).className} icon={HashIcon} size={14} />
                {route.channelTitle === null ? (
                  <Text ellipsis type={'secondary'}>
                    {label}
                  </Text>
                ) : (
                  <WorkspaceLink
                    title={label}
                    to={CHANNEL_URL(route.channelId, route.threadId, route.projectId)}
                    {...stylex.props(styles.link, !enabled && styles.linkPaused)}
                  >
                    {label}
                  </WorkspaceLink>
                )}
                {/* In words as well: an off switch alone is easy to miss, and readers have none. */}
                {!enabled && <Tag>{t('webhook.route.pausedTag')}</Tag>}
              </Flexbox>
              {/* Two lines, like the webhook's own task above: touch has no hover to read a cut. */}
              <Text ellipsis={{ rows: 2 }} style={{ fontSize: 12 }} type={'secondary'}>
                {route.instructions}
              </Text>
            </Flexbox>
            {canEdit && (
              <>
                <Switch
                  checked={enabled}
                  loading={route.id in pending}
                  size={'small'}
                  title={t(
                    enabled ? 'webhook.route.actions.pause' : 'webhook.route.actions.resume',
                  )}
                  onChange={(next) => setEnabled(route, next)}
                />
                <DropdownMenu items={menuOf(route)} placement={'bottomRight'}>
                  <ActionIcon
                    icon={MoreHorizontalIcon}
                    size={'small'}
                    title={t('webhook.actions.more')}
                  />
                </DropdownMenu>
              </>
            )}
          </Flexbox>
        );
      })}
      {routes.length > COLLAPSED_COUNT && (
        <Flexbox horizontal {...stylex.props(styles.row)}>
          <Button
            aria-expanded={expanded}
            size={'small'}
            variant={'ghost'}
            onClick={() => setExpanded((current) => !current)}
          >
            {expanded
              ? t('webhook.route.showLess')
              : t('webhook.route.showAll', { count: routes.length })}
          </Button>
        </Flexbox>
      )}
    </Flexbox>
  );
};

export default RouteList;
