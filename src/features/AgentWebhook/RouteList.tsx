'use client';

import { CHANNEL_URL } from '@lobechat/const';
import {
  INBOUND_WEBHOOK_DIRECT_CHANNEL,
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
import {
  HashIcon,
  MessageCircleIcon,
  MoreHorizontalIcon,
  PencilIcon,
  PlusIcon,
  Trash2Icon,
} from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { getErrorDetail } from '@/components/InlineErrorText/errorDetail';
import { ICON_SIZE } from '@/const/iconSize';
import WorkspaceLink from '@/features/Workspace/WorkspaceLink';
import { inboundWebhookService } from '@/services/inboundWebhook';

import { openWebhookRouteModal } from './RouteFormModal';
import { removeDraftRoute, setDraftRouteEnabled, upsertDraftRoute } from './routeTarget';

/** A webhook with more routes than this opens with the rest folded away. */
const COLLAPSED_COUNT = 5;

const styles = stylex.create({
  hint: { fontSize: '12px', lineHeight: 1.5, color: cssVar.colorTextSecondary },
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
  // Rows are told apart by a hairline, not by boxes: the modal is already the container.
  row: {
    paddingBlock: '8px',
    borderBlockStartWidth: '1px',
    borderBlockStartStyle: 'solid',
    borderBlockStartColor: cssVar.colorBorderSecondary,
  },
  text: { flex: '1', minInlineSize: 0 },
});

interface BaseRouteListProps {
  agentId: string;
  /** Whether routes can be added here: the viewer configures the webhook and Channels are on. */
  canAdd: boolean;
  /** Show the section heading and add button even before the first route is added. */
  showEmpty?: boolean;
}

interface PersistedRouteListProps extends BaseRouteListProps {
  item: InboundWebhookItem;
  onChange: (item: InboundWebhookItem) => void;
}

interface DraftRouteListProps extends BaseRouteListProps {
  draftRoutes: InboundWebhookRouteItem[];
  onDraftChange: (routes: InboundWebhookRouteItem[]) => void;
}

type RouteListProps = PersistedRouteListProps | DraftRouteListProps;

/**
 * Where a webhook's calls are posted: one row per Channel route, with what belongs there. The
 * agent reads every active route on each call and posts only where the call matches. Whoever
 * configures the webhook can pause, change or delete a route; everyone else reads the list.
 */
const RouteList = (props: RouteListProps) => {
  const { agentId, canAdd, showEmpty } = props;
  const { t } = useTranslation('agent');
  const [expanded, setExpanded] = useState(false);
  /** Routes whose switch is being saved, with the state it is moving to. */
  const [pending, setPending] = useState<Record<string, boolean>>({});
  const isPersisted = 'item' in props;
  const routes = isPersisted ? (props.item.routes ?? []) : props.draftRoutes;
  const canEdit = isPersisted ? props.item.canConfigure : true;

  const openEditor = (route?: InboundWebhookRouteItem) => {
    if ('item' in props) {
      openWebhookRouteModal({ agentId, item: props.item, onSaved: props.onChange, route });
      return;
    }
    openWebhookRouteModal({
      agentId,
      existingRoutes: props.draftRoutes,
      onDraftSaved: (input, meta) => {
        props.onDraftChange(upsertDraftRoute(props.draftRoutes, input, meta));
      },
      route,
    });
  };

  if (routes.length === 0) {
    if (!showEmpty || !canAdd) return null;
    return (
      <Flexbox gap={6}>
        <Flexbox horizontal align={'center'} gap={8} justify={'space-between'}>
          <Text weight={500}>{t('webhook.route.title')}</Text>
          <Button icon={PlusIcon} size={'small'} variant={'ghost'} onClick={() => openEditor()}>
            {t('webhook.route.add')}
          </Button>
        </Flexbox>
        <span {...stylex.props(styles.hint)}>{t('webhook.route.emptyTopicOnly')}</span>
      </Flexbox>
    );
  }

  const shown = expanded ? routes : routes.slice(0, COLLAPSED_COUNT);
  const atLimit = routes.length >= MAX_INBOUND_WEBHOOK_ROUTES;
  // Active routes the viewer cannot see still post, so the visible ones alone do not settle it.
  const allPaused =
    !(isPersisted && props.item.hiddenRouteCount) &&
    routes.every((route) => !(pending[route.id] ?? route.enabled));

  const channelName = (route: InboundWebhookRouteItem) => {
    if (route.isDirect) return t('webhook.route.target.direct');
    return route.channelTitle === null
      ? t('webhook.route.target.hidden')
      : route.channelTitle.trim() || t('webhook.route.target.untitledChannel');
  };
  const targetLabel = (route: InboundWebhookRouteItem) =>
    route.threadId
      ? t('webhook.route.target.thread', {
          channel: channelName(route),
          thread: route.threadTitle?.trim() || t('webhook.route.target.untitledThread'),
        })
      : channelName(route);

  const setEnabled = async (route: InboundWebhookRouteItem, enabled: boolean) => {
    if (!('item' in props)) {
      props.onDraftChange(setDraftRouteEnabled(props.draftRoutes, route.id, enabled));
      return;
    }
    setPending((current) => ({ ...current, [route.id]: enabled }));
    try {
      const result = await inboundWebhookService.upsertRoute(props.item.id, {
        channelId: route.channelId,
        enabled,
        id: route.id,
        instructions: route.instructions,
        ...(route.threadId && { threadId: route.threadId }),
      });
      props.onChange(result.item);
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

  const remove = (route: InboundWebhookRouteItem) => {
    if (!('item' in props)) {
      props.onDraftChange(removeDraftRoute(props.draftRoutes, route.id));
      return;
    }
    const { item, onChange } = props;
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
  };

  const menuOf = (route: InboundWebhookRouteItem): DropdownItem[] => [
    {
      icon: <Icon icon={PencilIcon} />,
      key: 'edit',
      label: t('webhook.actions.edit'),
      onClick: () => openEditor(route),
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
    <Flexbox gap={4}>
      <Flexbox horizontal align={'center'} gap={8} justify={'space-between'}>
        <Text weight={500}>{t('webhook.route.title')}</Text>
        {canAdd &&
          (atLimit ? (
            <span {...stylex.props(styles.muted)}>
              {t('webhook.route.limit', { count: MAX_INBOUND_WEBHOOK_ROUTES })}
            </span>
          ) : (
            <Button icon={PlusIcon} size={'small'} variant={'ghost'} onClick={() => openEditor()}>
              {t('webhook.route.form.add')}
            </Button>
          ))}
      </Flexbox>
      <Flexbox>
        {shown.map((route) => {
          const enabled = pending[route.id] ?? route.enabled;
          const label = targetLabel(route);
          const hasInstructions = !!route.instructions.trim();
          const canLink =
            isPersisted &&
            route.channelId !== INBOUND_WEBHOOK_DIRECT_CHANNEL &&
            (route.isDirect || route.channelTitle !== null);
          const switchLabel = t(
            enabled ? 'webhook.route.actions.pause' : 'webhook.route.actions.resume',
          );
          return (
            <Flexbox
              horizontal
              align={'center'}
              gap={8}
              key={route.id}
              {...stylex.props(styles.row)}
            >
              <Flexbox gap={2} {...stylex.props(styles.text)}>
                <Flexbox horizontal align={'center'} gap={6} style={{ minWidth: 0 }}>
                  <Icon
                    className={stylex.props(styles.icon).className}
                    icon={route.isDirect ? MessageCircleIcon : HashIcon}
                    size={ICON_SIZE.sm}
                  />
                  {!canLink ? (
                    <Text
                      ellipsis
                      type={
                        !enabled || (!route.isDirect && route.channelTitle === null)
                          ? 'secondary'
                          : undefined
                      }
                    >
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
                {/* Two lines, like the webhook's own task: touch has no hover to read a cut. */}
                {hasInstructions ? (
                  <Text ellipsis={{ rows: 2 }} style={{ fontSize: 12 }} type={'secondary'}>
                    {route.instructions}
                  </Text>
                ) : (
                  <span {...stylex.props(styles.muted)}>{t('webhook.route.alwaysHint')}</span>
                )}
              </Flexbox>
              {canEdit && (
                <>
                  <Switch
                    aria-label={switchLabel}
                    checked={enabled}
                    loading={route.id in pending}
                    size={'small'}
                    title={switchLabel}
                    onChange={(next) => void setEnabled(route, next)}
                  />
                  <DropdownMenu items={menuOf(route)} placement={'bottomRight'}>
                    <ActionIcon
                      aria-label={t('webhook.actions.more')}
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
        {allPaused && (
          <Flexbox {...stylex.props(styles.row)}>
            <span {...stylex.props(styles.hint)}>{t('webhook.route.allPausedHint')}</span>
          </Flexbox>
        )}
      </Flexbox>
    </Flexbox>
  );
};

export default RouteList;
