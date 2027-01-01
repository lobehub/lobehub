'use client';

import { CHANNEL_URL } from '@lobechat/const';
import {
  DEFAULT_WEBHOOK_ELSE_BRANCH_ID,
  INBOUND_WEBHOOK_DIRECT_CHANNEL,
  type InboundWebhookBranchItem,
  type InboundWebhookBranchTargetItem,
  type InboundWebhookItem,
  MAX_INBOUND_WEBHOOK_BRANCHES,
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
  ArrowDownIcon,
  ArrowRightIcon,
  ArrowUpIcon,
  BanIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  FileTextIcon,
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

import { openWebhookBranchModal } from './RouteFormModal';
import RouteGraph from './RouteGraph';
import {
  branchesOfWebhookItem,
  ensureTrailingElseBranch,
  removeDraftBranch,
  reorderDraftBranches,
  setDraftBranchEnabled,
  upsertDraftBranch,
} from './routeTarget';

/** A webhook with more branches than this opens with the middle ones folded away. */
const COLLAPSED_COUNT = 5;

const styles = stylex.create({
  actionHint: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '4px',
    flex: 'none',
    fontSize: '12px',
    color: cssVar.colorTextTertiary,
  },
  actionHintActive: {
    color: cssVar.colorTextSecondary,
  },
  condition: {
    cursor: 'pointer',
    display: 'flex',
    alignItems: 'center',
    gap: '6px',
    minInlineSize: 0,
    padding: 0,
    borderWidth: 0,
    borderStyle: 'none',
    borderColor: 'currentcolor',
    borderRadius: cssVar.borderRadiusSM,
    font: 'inherit',
    fontSize: '13px',
    lineHeight: 1.6,
    color: { 'default': cssVar.colorText, ':hover': cssVar.colorLink },
    textAlign: 'start',
    backgroundColor: 'transparent',
  },
  customNote: {
    display: 'flex',
    flexDirection: 'column',
    gap: '2px',
    paddingInlineStart: '8px',
    borderInlineStartWidth: '2px',
    borderInlineStartStyle: 'solid',
    borderInlineStartColor: cssVar.colorBorderSecondary,
  },
  detail: {
    display: 'flex',
    flexDirection: 'column',
    gap: '8px',
    marginBlockStart: '8px',
    paddingInlineStart: '28px',
    fontSize: '13px',
    lineHeight: 1.6,
    color: cssVar.colorTextSecondary,
    whiteSpace: 'pre-wrap',
    overflowWrap: 'anywhere',
  },
  draftText: { display: 'flex', flexDirection: 'column', gap: '4px' },
  fallbackBadge: {
    display: 'inline-flex',
    alignItems: 'center',
    flex: 'none',
    paddingBlock: '1px',
    paddingInline: '6px',
    borderRadius: cssVar.borderRadiusSM,
    fontSize: '12px',
    lineHeight: 1.4,
    color: cssVar.colorTextSecondary,
    backgroundColor: cssVar.colorFillSecondary,
  },
  formatMark: { flex: 'none', color: cssVar.colorTextSecondary },
  graphText: {
    display: 'grid',
    gridTemplateColumns: {
      'default': 'minmax(0, 1fr) fit-content(58%)',
      '@container (max-width: 680px)': 'minmax(0, 1fr)',
    },
    alignItems: 'center',
    gap: '8px',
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
  linkPaused: { color: { 'default': cssVar.colorTextTertiary, ':hover': cssVar.colorLink } },
  muted: { fontSize: '12px', color: cssVar.colorTextTertiary },
  preview: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  row: {
    paddingBlock: '8px',
    borderBlockStartWidth: '1px',
    borderBlockStartStyle: 'solid',
    borderBlockStartColor: cssVar.colorBorderSecondary,
  },
  silentTarget: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '4px',
    paddingBlock: '2px',
    paddingInline: '8px',
    borderWidth: '1px',
    borderStyle: 'dashed',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: cssVar.borderRadiusLG,
    fontSize: '12px',
    color: cssVar.colorTextTertiary,
  },
  stepBadge: {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    flex: 'none',
    inlineSize: '20px',
    blockSize: '20px',
    borderRadius: '999px',
    fontSize: '12px',
    fontWeight: 600,
    lineHeight: 1,
    color: cssVar.colorText,
    backgroundColor: cssVar.colorFillSecondary,
  },
  stepBadgePaused: {
    color: cssVar.colorTextTertiary,
    backgroundColor: cssVar.colorFillTertiary,
  },
  target: {
    maxInlineSize: '100%',
    paddingBlock: '2px',
    paddingInline: '8px',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorFillSecondary,
    borderRadius: cssVar.borderRadiusLG,
    fontSize: '12px',
    backgroundColor: cssVar.colorFillQuaternary,
  },
  targetsWrap: {
    justifySelf: {
      'default': 'end',
      '@container (max-width: 680px)': 'start',
    },
    minInlineSize: 0,
    maxInlineSize: '100%',
  },
  text: { flex: '1', minInlineSize: 0 },
});

interface BaseRouteListProps {
  agentId: string;
  /** Whether branches can be added here: the viewer configures the webhook and Channels are on. */
  canAdd: boolean;
  /** Show the section heading and add button even before the first Channel/branch is added. */
  showEmpty?: boolean;
}

interface PersistedRouteListProps extends BaseRouteListProps {
  item: InboundWebhookItem;
  onChange: (item: InboundWebhookItem) => void;
  task: NonNullable<ComponentProps<typeof RouteGraph>['task']>;
}

interface DraftRouteListProps extends BaseRouteListProps {
  draftBranches: InboundWebhookBranchItem[];
  onDraftChange: (branches: InboundWebhookBranchItem[]) => void;
}

type RouteListProps = PersistedRouteListProps | DraftRouteListProps;

/**
 * Sequential top-to-bottom decision flowchart of a custom webhook: incoming events pass through
 * each numbered rule from top to bottom (`不满足，继续看下一条 ↓`), and as soon as one matches,
 * deliver horizontally (`命中同时发 →`) to all Channel targets attached to that step.
 */
const RouteList = (props: RouteListProps) => {
  const { agentId, canAdd, showEmpty } = props;
  const { t } = useTranslation('agent');
  const [expanded, setExpanded] = useState(false);
  const [openBranchId, setOpenBranchId] = useState<string>();
  const [pending, setPending] = useState<Record<string, boolean>>({});
  const [reordering, setReordering] = useState(false);

  const isPersisted = 'item' in props;
  const graph = isPersisted && props.item.source.kind === 'generic';
  const branches = isPersisted
    ? branchesOfWebhookItem(props.item)
    : ensureTrailingElseBranch(props.draftBranches);
  const canEdit = isPersisted ? props.item.canConfigure : true;
  const conditionals = branches.filter((b) => !b.fallback);
  const hasConditionalBranches = conditionals.length > 0;

  const openEditor = (branch?: InboundWebhookBranchItem, defaultAddTarget?: boolean) => {
    if ('item' in props) {
      openWebhookBranchModal({
        agentId,
        branch,
        defaultAddTarget,
        hasConditionalBranches,
        item: props.item,
        onSaved: props.onChange,
      });
      return;
    }
    openWebhookBranchModal({
      agentId,
      branch,
      defaultAddTarget,
      hasConditionalBranches,
      onDraftSaved: (input, metas) => {
        props.onDraftChange(upsertDraftBranch(props.draftBranches, input, metas));
      },
    });
  };

  const openEmptyDefaultEditor = () =>
    openEditor(
      {
        condition: '',
        enabled: true,
        fallback: true,
        id: DEFAULT_WEBHOOK_ELSE_BRANCH_ID,
        targets: [],
      },
      true,
    );

  if (branches.length === 0) {
    if (!showEmpty || !canAdd) return null;
    return (
      <Flexbox gap={6}>
        <Flexbox horizontal align={'center'} gap={8} justify={'space-between'} wrap={'wrap'}>
          <Text weight={500}>{t('webhook.route.title')}</Text>
          <Flexbox horizontal align={'center'} gap={4}>
            <Button
              icon={PlusIcon}
              size={'small'}
              variant={'ghost'}
              onClick={openEmptyDefaultEditor}
            >
              {t('webhook.route.add')}
            </Button>
            <Button icon={PlusIcon} size={'small'} variant={'ghost'} onClick={() => openEditor()}>
              {t('webhook.branch.add')}
            </Button>
          </Flexbox>
        </Flexbox>
        <span {...stylex.props(styles.hint)}>{t('webhook.route.emptyTopicOnly')}</span>
      </Flexbox>
    );
  }

  const fallbacks = branches.filter((b) => b.fallback);
  const visibleConditionals = expanded
    ? conditionals
    : conditionals.slice(0, COLLAPSED_COUNT - (fallbacks.length ? 1 : 0));
  const shown = [
    ...visibleConditionals,
    ...(expanded ? fallbacks : fallbacks.slice(0, COLLAPSED_COUNT - visibleConditionals.length)),
  ];
  const hasFoldedBranches = branches.length > COLLAPSED_COUNT;
  const atLimit = branches.length >= MAX_INBOUND_WEBHOOK_BRANCHES;
  const anyDeliverableActive =
    (isPersisted && Boolean(props.item.hiddenRouteCount)) ||
    branches.some(
      (b) => (pending[b.id] ?? b.enabled) && (b.targets.length > 0 || Boolean(b.hiddenTargetCount)),
    );
  const allPaused =
    branches.some((b) => b.targets.length > 0 || Boolean(b.hiddenTargetCount)) &&
    !anyDeliverableActive;

  const channelName = (target: InboundWebhookBranchTargetItem) => {
    if (target.isDirect) return t('webhook.route.target.direct');
    return target.channelTitle === null
      ? t('webhook.route.target.hidden')
      : target.channelTitle.trim() || t('webhook.route.target.untitledChannel');
  };

  const targetLabel = (target: InboundWebhookBranchTargetItem) =>
    target.threadId
      ? t('webhook.route.target.thread', {
          channel: channelName(target),
          thread: target.threadTitle?.trim() || t('webhook.route.target.untitledThread'),
        })
      : channelName(target);

  const setEnabled = async (branch: InboundWebhookBranchItem, enabled: boolean) => {
    if (!('item' in props)) {
      props.onDraftChange(setDraftBranchEnabled(props.draftBranches, branch.id, enabled));
      return;
    }
    setPending((current) => ({ ...current, [branch.id]: enabled }));
    try {
      const result = await inboundWebhookService.upsertBranch(props.item.id, {
        ...(!branch.fallback ? { condition: branch.condition } : {}),
        enabled,
        ...(branch.fallback ? { fallback: true } : {}),
        id: branch.id,
        targets: branch.targets.map((target) => ({
          channelId: target.channelId,
          id: target.id,
          ...(target.instructions.trim() ? { instructions: target.instructions.trim() } : {}),
          ...(target.threadId ? { threadId: target.threadId } : {}),
        })),
      });
      props.onChange(result.item);
      toast.success(t(enabled ? 'webhook.route.resumed' : 'webhook.route.paused'));
    } catch (error) {
      toast.error({
        description: getErrorDetail(error),
        title: t('webhook.route.updateFailed'),
      });
    } finally {
      setPending(({ [branch.id]: _done, ...rest }) => rest);
    }
  };

  const moveBranch = async (branchId: string, delta: -1 | 1) => {
    const idx = conditionals.findIndex((b) => b.id === branchId);
    const nextIdx = idx + delta;
    if (idx < 0 || nextIdx < 0 || nextIdx >= conditionals.length || reordering) return;
    const nextOrder = conditionals.map((b) => b.id);
    [nextOrder[idx], nextOrder[nextIdx]] = [nextOrder[nextIdx], nextOrder[idx]];

    if (!('item' in props)) {
      props.onDraftChange(reorderDraftBranches(props.draftBranches, nextOrder));
      return;
    }
    setReordering(true);
    try {
      const updated = await inboundWebhookService.reorderBranches(props.item.id, nextOrder);
      props.onChange(updated);
    } catch (error) {
      toast.error({
        description: getErrorDetail(error),
        title: t('webhook.route.updateFailed'),
      });
    } finally {
      setReordering(false);
    }
  };

  const remove = (branch: InboundWebhookBranchItem) => {
    if (!('item' in props)) {
      props.onDraftChange(removeDraftBranch(props.draftBranches, branch.id));
      return;
    }
    const { item, onChange } = props;
    confirmModal({
      cancelText: t('webhook.cancel'),
      content: t(
        branch.fallback ? 'webhook.branch.clearElse.content' : 'webhook.branch.delete.content',
      ),
      okButtonProps: { danger: true },
      okText: t(branch.fallback ? 'webhook.branch.clearElse.ok' : 'webhook.branch.delete.ok'),
      onOk: async () => {
        try {
          onChange(await inboundWebhookService.removeBranch(item.id, branch.id));
          toast.success(
            t(branch.fallback ? 'webhook.branch.clearElse.done' : 'webhook.branch.delete.done'),
          );
        } catch {
          toast.error(t('webhook.route.delete.failed'));
        }
      },
      title: t(branch.fallback ? 'webhook.branch.clearElse.title' : 'webhook.branch.delete.title'),
    });
  };

  const menuOf = (branch: InboundWebhookBranchItem, condIndex: number): DropdownItem[] => {
    const items: DropdownItem[] = [
      {
        icon: <Icon icon={PencilIcon} />,
        key: 'edit',
        label: t('webhook.actions.edit'),
        onClick: () => openEditor(branch, branch.fallback && branch.targets.length === 0),
      },
    ];
    if (!branch.fallback && conditionals.length > 1) {
      if (condIndex > 0) {
        items.push({
          icon: <Icon icon={ArrowUpIcon} />,
          key: 'moveUp',
          label: t('webhook.branch.actions.moveUp'),
          onClick: () => void moveBranch(branch.id, -1),
        });
      }
      if (condIndex < conditionals.length - 1) {
        items.push({
          icon: <Icon icon={ArrowDownIcon} />,
          key: 'moveDown',
          label: t('webhook.branch.actions.moveDown'),
          onClick: () => void moveBranch(branch.id, 1),
        });
      }
    }
    if (!branch.fallback || branch.targets.length > 0) {
      items.push(
        { type: 'divider' },
        {
          danger: true,
          icon: <Icon icon={Trash2Icon} />,
          key: 'delete',
          label: t(branch.fallback ? 'webhook.branch.actions.clearElse' : 'webhook.actions.delete'),
          onClick: () => remove(branch),
        },
      );
    }
    return items;
  };

  const renderTargetPill = (target: InboundWebhookBranchTargetItem, enabled: boolean) => {
    const label = targetLabel(target);
    const hasCustom = Boolean(target.instructions.trim());
    const canLink =
      isPersisted &&
      target.channelId !== INBOUND_WEBHOOK_DIRECT_CHANNEL &&
      (target.isDirect || target.channelTitle !== null);

    return (
      <Flexbox
        horizontal
        align={'center'}
        className={stylex.props(graph && styles.target).className}
        gap={4}
        key={target.id}
        style={{ minWidth: 0 }}
      >
        <Icon
          className={stylex.props(styles.icon).className}
          icon={target.isDirect ? MessageCircleIcon : HashIcon}
          size={ICON_SIZE.sm}
        />
        {!canLink ? (
          <Text
            ellipsis
            type={
              !enabled || (!target.isDirect && target.channelTitle === null)
                ? 'secondary'
                : undefined
            }
          >
            {label}
          </Text>
        ) : (
          <WorkspaceLink
            title={label}
            to={CHANNEL_URL(target.channelId, target.threadId, target.projectId)}
            {...stylex.props(styles.link, !enabled && styles.linkPaused)}
          >
            {label}
          </WorkspaceLink>
        )}
        {hasCustom && (
          <Icon
            className={stylex.props(styles.formatMark).className}
            icon={FileTextIcon}
            size={ICON_SIZE.xs}
            title={target.instructions}
          />
        )}
      </Flexbox>
    );
  };

  const renderBranch = (branch: InboundWebhookBranchItem) => {
    const enabled = pending[branch.id] ?? branch.enabled;
    const condIndex = branch.fallback ? -1 : conditionals.findIndex((b) => b.id === branch.id);
    const customTargets = branch.targets.filter((target) => Boolean(target.instructions.trim()));
    const canExpandDetails = !branch.fallback || customTargets.length > 0;
    const isOpen = canExpandDetails && openBranchId === branch.id;
    const pausedTag = !enabled && <Tag>{t('webhook.route.pausedTag')}</Tag>;
    const switchLabel = t(enabled ? 'webhook.route.actions.pause' : 'webhook.route.actions.resume');
    const showSwitch = !branch.fallback || branch.targets.length > 0;
    const targetTotal = branch.targets.length + (branch.hiddenTargetCount ?? 0);

    const stepBadge = !branch.fallback ? (
      <span {...stylex.props(styles.stepBadge, !enabled && styles.stepBadgePaused)}>
        {condIndex + 1}
      </span>
    ) : hasConditionalBranches ? (
      <span {...stylex.props(styles.fallbackBadge)}>{t('webhook.branch.fallbackBadge')}</span>
    ) : null;

    const hitArrowLabel = branch.fallback
      ? targetTotal > 1
        ? t('webhook.branch.deliverParallel')
        : t('webhook.branch.deliverTo')
      : targetTotal === 0
        ? t('webhook.branch.whenMatched')
        : targetTotal > 1
          ? t('webhook.branch.matchedParallel')
          : t('webhook.branch.matchedTo');

    const renderConditionSummary = () => {
      if (!branch.fallback) {
        return (
          <button
            aria-expanded={isOpen}
            type={'button'}
            {...stylex.props(styles.condition, !enabled && styles.linkPaused)}
            onClick={() => setOpenBranchId(isOpen ? undefined : branch.id)}
          >
            {stepBadge}
            <span {...stylex.props(styles.preview)}>
              {branch.condition.trim().split('\n', 1)[0]}
            </span>
            <Icon
              className={stylex.props(styles.icon).className}
              icon={isOpen ? ChevronDownIcon : ChevronRightIcon}
              size={ICON_SIZE.xs}
            />
          </button>
        );
      }
      const fallbackLabel = hasConditionalBranches
        ? t('webhook.route.mode.fallback')
        : t('webhook.route.mode.always');
      if (canExpandDetails) {
        return (
          <button
            aria-expanded={isOpen}
            type={'button'}
            {...stylex.props(styles.condition, !enabled && styles.linkPaused)}
            onClick={() => setOpenBranchId(isOpen ? undefined : branch.id)}
          >
            {stepBadge}
            <span {...stylex.props(!enabled && styles.linkPaused)}>{fallbackLabel}</span>
            <Icon
              className={stylex.props(styles.icon).className}
              icon={isOpen ? ChevronDownIcon : ChevronRightIcon}
              size={ICON_SIZE.xs}
            />
          </button>
        );
      }
      return (
        <Flexbox
          horizontal
          align={'center'}
          gap={6}
          title={hasConditionalBranches ? t('webhook.route.mode.fallbackHint') : undefined}
        >
          {stepBadge}
          <span
            {...stylex.props(
              hasConditionalBranches ? undefined : styles.hint,
              !enabled && styles.linkPaused,
            )}
          >
            {fallbackLabel}
          </span>
        </Flexbox>
      );
    };

    const targetsNode = (
      <Flexbox
        horizontal
        align={'center'}
        className={stylex.props(styles.targetsWrap).className}
        gap={6}
        wrap={'wrap'}
      >
        {graph && (
          <span
            {...stylex.props(
              styles.actionHint,
              enabled && targetTotal > 0 && styles.actionHintActive,
            )}
          >
            <span>{hitArrowLabel}</span>
            <Icon icon={ArrowRightIcon} size={ICON_SIZE.xs} />
          </span>
        )}
        {branch.targets.map((target) => renderTargetPill(target, enabled))}
        {branch.hiddenTargetCount ? (
          <span {...stylex.props(styles.silentTarget)}>
            {t('webhook.branch.hiddenTargets', { count: branch.hiddenTargetCount })}
          </span>
        ) : null}
        {branch.targets.length === 0 && !branch.hiddenTargetCount && (
          <span {...stylex.props(styles.silentTarget)}>
            <Icon icon={BanIcon} size={ICON_SIZE.xs} />
            <span>{t('webhook.branch.silentTarget')}</span>
          </span>
        )}
        {!graph && pausedTag}
      </Flexbox>
    );

    return (
      <div key={branch.id} {...stylex.props(!graph && styles.row)}>
        <Flexbox horizontal align={'center'} gap={8}>
          <div {...stylex.props(styles.text, graph ? styles.graphText : styles.draftText)}>
            {graph ? (
              <>
                <Flexbox horizontal align={'center'} gap={6} style={{ minWidth: 0 }}>
                  {renderConditionSummary()}
                  {pausedTag}
                </Flexbox>
                {targetsNode}
              </>
            ) : (
              <>
                <Flexbox horizontal align={'center'} gap={6} wrap={'wrap'}>
                  {stepBadge}
                  {targetsNode}
                </Flexbox>
                {!branch.fallback ? (
                  <Text ellipsis={{ rows: 2 }} style={{ fontSize: 12 }} type={'secondary'}>
                    {branch.condition}
                  </Text>
                ) : (
                  <span {...stylex.props(styles.muted)}>
                    {t(
                      hasConditionalBranches
                        ? 'webhook.route.mode.fallback'
                        : 'webhook.route.mode.always',
                    )}
                  </span>
                )}
              </>
            )}
          </div>
          {canEdit && (
            <>
              {showSwitch && (
                <Switch
                  aria-label={switchLabel}
                  checked={enabled}
                  loading={branch.id in pending}
                  size={'small'}
                  title={switchLabel}
                  onChange={(next) => void setEnabled(branch, next)}
                />
              )}
              <DropdownMenu items={menuOf(branch, condIndex)} placement={'bottomRight'}>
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
        {isOpen && (
          <div {...stylex.props(styles.detail)}>
            {!branch.fallback && <div>{branch.condition}</div>}
            {customTargets.map((target) => (
              <div key={target.id} {...stylex.props(styles.customNote)}>
                <Text style={{ fontSize: 12 }} weight={500}>
                  {targetLabel(target)}
                </Text>
                <span>{target.instructions}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    );
  };

  const connectorLabelOf = (branch: InboundWebhookBranchItem, index: number): string => {
    if (index === 0) {
      return t(
        hasConditionalBranches
          ? 'webhook.branch.connector.start'
          : 'webhook.branch.connector.deliver',
      );
    }
    const prev = shown[index - 1];
    const prevEnabled = prev ? (pending[prev.id] ?? prev.enabled) : true;
    if (!prevEnabled) return t('webhook.branch.connector.skipped');
    if (branch.fallback) return t('webhook.branch.connector.otherwise');
    return t('webhook.branch.connector.next');
  };

  const foldButton = hasFoldedBranches ? (
    <Button
      aria-expanded={expanded}
      size={'small'}
      variant={'ghost'}
      onClick={() => setExpanded((current) => !current)}
    >
      {expanded
        ? t('webhook.route.showLess')
        : t('webhook.route.showAll', { count: branches.length })}
    </Button>
  ) : undefined;

  return (
    <Flexbox gap={graph ? 12 : 4}>
      <Flexbox horizontal align={'center'} gap={8} justify={'space-between'}>
        <Text weight={500}>{t(graph ? 'webhook.details.routes' : 'webhook.route.title')}</Text>
        {canAdd &&
          (atLimit ? (
            <span {...stylex.props(styles.muted)}>
              {t('webhook.route.limit', { count: MAX_INBOUND_WEBHOOK_BRANCHES })}
            </span>
          ) : (
            <Button icon={PlusIcon} size={'small'} variant={'ghost'} onClick={() => openEditor()}>
              {t('webhook.branch.add')}
            </Button>
          ))}
      </Flexbox>
      {graph ? (
        <RouteGraph
          branches={shown.map((branch, index) => {
            const prev = index > 0 ? shown[index - 1] : undefined;
            const prevEnabled = prev ? (pending[prev.id] ?? prev.enabled) : true;
            return {
              connectorLabel: connectorLabelOf(branch, index),
              connectorPaused: !prevEnabled,
              content: renderBranch(branch),
              foldControl: hasFoldedBranches && branch === fallbacks[0] ? foldButton : undefined,
              id: branch.id,
              paused:
                !(pending[branch.id] ?? branch.enabled) ||
                (branch.targets.length === 0 && !branch.hiddenTargetCount),
              separated: visibleConditionals.length > 0 && branch === fallbacks[0],
            };
          })}
          task={{
            ...props.task,
            flowHint: hasConditionalBranches ? t('webhook.branch.flowOrderHint') : undefined,
          }}
        />
      ) : (
        <>
          <Flexbox>{shown.map(renderBranch)}</Flexbox>
          {foldButton && (
            <Flexbox horizontal {...stylex.props(styles.row)}>
              {foldButton}
            </Flexbox>
          )}
        </>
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
