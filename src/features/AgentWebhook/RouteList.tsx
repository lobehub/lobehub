'use client';

import { CHANNEL_URL } from '@lobechat/const';
import {
  INBOUND_WEBHOOK_DIRECT_CHANNEL,
  type InboundWebhookItem,
  type InboundWebhookRouteItem,
  MAX_INBOUND_WEBHOOK_ROUTES,
  webhookRouteMode,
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
  ChevronDownIcon,
  ChevronRightIcon,
  CornerDownRightIcon,
  HashIcon,
  MessageCircleIcon,
  MoreHorizontalIcon,
  PencilIcon,
  PlusIcon,
  Trash2Icon,
} from 'lucide-react';
import { type ComponentProps, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { getErrorDetail } from '@/components/InlineErrorText/errorDetail';
import { ICON_SIZE } from '@/const/iconSize';
import WorkspaceLink from '@/features/Workspace/WorkspaceLink';
import { inboundWebhookService } from '@/services/inboundWebhook';

import { openWebhookRouteModal } from './RouteFormModal';
import RouteGraph from './RouteGraph';
import { removeDraftRoute, setDraftRouteEnabled, upsertDraftRoute } from './routeTarget';

/** A webhook with more routes than this opens with the rest folded away. */
const COLLAPSED_COUNT = 5;

const styles = stylex.create({
  condition: {
    cursor: 'pointer',
    display: 'flex',
    alignItems: 'center',
    gap: '4px',
    minInlineSize: 0,
    padding: 0,
    borderWidth: 0,
    borderRadius: cssVar.borderRadiusSM,
    fontFamily: 'inherit',
    fontSize: '13px',
    lineHeight: 1.6,
    color: { 'default': cssVar.colorText, ':hover': cssVar.colorLink },
    textAlign: 'start',
    backgroundColor: 'transparent',
  },
  detail: {
    marginBlockStart: '8px',
    fontSize: '13px',
    lineHeight: 1.6,
    color: cssVar.colorTextSecondary,
    whiteSpace: 'pre-wrap',
    overflowWrap: 'anywhere',
  },
  draftText: { display: 'flex', flexDirection: 'column', gap: '2px' },
  graphText: {
    display: 'grid',
    gridTemplateColumns: {
      'default': 'minmax(0, 1fr) fit-content(48%)',
      '@container (max-width: 700px)': 'minmax(0, 1fr)',
    },
    alignItems: 'center',
    gap: '6px',
    fontSize: '13px',
  },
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
  preview: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  // Rows are told apart by a hairline, not by boxes: the modal is already the container.
  row: {
    paddingBlock: '8px',
    borderBlockStartWidth: '1px',
    borderBlockStartStyle: 'solid',
    borderBlockStartColor: cssVar.colorBorderSecondary,
  },
  target: {
    justifySelf: 'start',
    maxInlineSize: '100%',
    paddingBlock: '2px',
    paddingInline: '8px',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorFillSecondary,
    borderRadius: cssVar.borderRadiusLG,
    fontSize: '12px',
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
  task: NonNullable<ComponentProps<typeof RouteGraph>['task']>;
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
  const [openRule, setOpenRule] = useState<string>();
  /** Routes whose switch is being saved, with the state it is moving to. */
  const [pending, setPending] = useState<Record<string, boolean>>({});
  const isPersisted = 'item' in props;
  const graph = isPersisted && props.item.source.kind === 'generic';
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

  // Keep the otherwise branch visible at the bottom even when the list is folded.
  const regular = routes.filter((route) => !route.fallback);
  const fallbacks = routes.filter((route) => route.fallback);
  const visible = expanded
    ? regular
    : regular.slice(0, COLLAPSED_COUNT - (fallbacks.length ? 1 : 0));
  const shown = [
    ...visible,
    ...(expanded ? fallbacks : fallbacks.slice(0, COLLAPSED_COUNT - visible.length)),
  ];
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

  const renderRoute = (route: InboundWebhookRouteItem) => {
    const enabled = pending[route.id] ?? route.enabled;
    const label = targetLabel(route);
    const mode = webhookRouteMode(route);
    const hasInstructions = mode === 'conditional';
    const isOpen = hasInstructions && openRule === route.id;
    const pausedTag = !enabled && <Tag>{t('webhook.route.pausedTag')}</Tag>;
    const canLink =
      isPersisted &&
      route.channelId !== INBOUND_WEBHOOK_DIRECT_CHANNEL &&
      (route.isDirect || route.channelTitle !== null);
    const switchLabel = t(enabled ? 'webhook.route.actions.pause' : 'webhook.route.actions.resume');
    return (
      <div key={route.id} {...stylex.props(!graph && styles.row)}>
        <Flexbox horizontal align={'center'} gap={8}>
          <div {...stylex.props(styles.text, graph ? styles.graphText : styles.draftText)}>
            {graph && (
              <Flexbox horizontal align={'center'} gap={6} style={{ minWidth: 0 }}>
                {hasInstructions ? (
                  <button
                    aria-expanded={isOpen}
                    type={'button'}
                    {...stylex.props(styles.condition, !enabled && styles.linkPaused)}
                    onClick={() => setOpenRule(isOpen ? undefined : route.id)}
                  >
                    <Icon
                      className={stylex.props(styles.icon).className}
                      icon={isOpen ? ChevronDownIcon : ChevronRightIcon}
                      size={ICON_SIZE.xs}
                    />
                    <span {...stylex.props(styles.preview)}>
                      {isOpen
                        ? t('webhook.route.form.instructions.label')
                        : route.instructions.trim().split('\n', 1)[0]}
                    </span>
                  </button>
                ) : route.fallback ? (
                  <Flexbox
                    horizontal
                    align={'center'}
                    gap={4}
                    title={t('webhook.route.mode.fallbackHint')}
                  >
                    <Icon
                      className={stylex.props(styles.icon).className}
                      icon={CornerDownRightIcon}
                      size={ICON_SIZE.xs}
                    />
                    <span {...stylex.props(!enabled && styles.linkPaused)}>
                      {t('webhook.route.mode.fallback')}
                    </span>
                  </Flexbox>
                ) : (
                  <span {...stylex.props(styles.hint)}>{t('webhook.route.mode.always')}</span>
                )}
                {pausedTag}
              </Flexbox>
            )}
            <Flexbox
              horizontal
              align={'center'}
              className={stylex.props(graph && styles.target).className}
              gap={6}
              style={{ minWidth: 0 }}
            >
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
              {!graph && pausedTag}
            </Flexbox>
            {!graph &&
              (hasInstructions ? (
                <Text ellipsis={{ rows: 2 }} style={{ fontSize: 12 }} type={'secondary'}>
                  {route.instructions}
                </Text>
              ) : (
                <span {...stylex.props(styles.muted)}>{t(`webhook.route.mode.${mode}`)}</span>
              ))}
          </div>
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
        {graph && isOpen && <div {...stylex.props(styles.detail)}>{route.instructions}</div>}
      </div>
    );
  };

  return (
    <Flexbox gap={graph ? 12 : 4}>
      <Flexbox horizontal align={'center'} gap={8} justify={'space-between'}>
        <Text weight={500}>{t(graph ? 'webhook.details.routes' : 'webhook.route.title')}</Text>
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
      {graph ? (
        <RouteGraph
          task={props.task}
          branches={shown.map((route) => ({
            content: renderRoute(route),
            id: route.id,
            paused: !(pending[route.id] ?? route.enabled),
            separated: visible.length > 0 && route === fallbacks[0],
          }))}
        />
      ) : (
        <Flexbox>{shown.map(renderRoute)}</Flexbox>
      )}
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
  );
};

export default RouteList;
