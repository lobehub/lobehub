'use client';

import { CHANNEL_URL } from '@lobechat/const';
import {
  DEFAULT_WEBHOOK_ELSE_BRANCH_ID,
  INBOUND_WEBHOOK_DIRECT_CHANNEL,
  type InboundWebhookBranchItem,
  type InboundWebhookBranchTargetItem,
  type InboundWebhookItem,
  MAX_INBOUND_WEBHOOK_CONDITIONAL_BRANCHES,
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
  CornerDownRightIcon,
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
import WorkspaceLink from '@/features/Workspace/WorkspaceLink';
import { inboundWebhookService } from '@/services/inboundWebhook';
import { motionTokens } from '@/styles/motion.stylex';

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
  badgeElse: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '4px',
    flex: 'none',
    paddingBlock: '2px',
    paddingInline: '8px',
    borderRadius: cssVar.borderRadiusSM,
    fontSize: '12px',
    fontWeight: 500,
    lineHeight: 1.4,
    fontVariantNumeric: 'tabular-nums',
    color: cssVar.colorTextSecondary,
    backgroundColor: cssVar.colorFillTertiary,
  },
  badgeFirst: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '4px',
    flex: 'none',
    paddingBlock: '2px',
    paddingInline: '8px',
    borderRadius: cssVar.borderRadiusSM,
    fontSize: '12px',
    fontWeight: 500,
    lineHeight: 1.4,
    fontVariantNumeric: 'tabular-nums',
    color: cssVar.colorText,
    backgroundColor: cssVar.colorFillSecondary,
  },
  badgePaused: {
    color: cssVar.colorTextTertiary,
    backgroundColor: cssVar.colorFillQuaternary,
  },
  branchControls: {
    display: 'flex',
    flex: 'none',
    alignItems: 'center',
    gap: '8px',
  },
  branchStack: {
    display: 'flex',
    flexDirection: 'column',
    gap: '8px',
    minInlineSize: 0,
  },
  condition: {
    cursor: 'pointer',
    display: 'flex',
    alignItems: 'center',
    gap: '8px',
    minInlineSize: 0,
    padding: 0,
    borderWidth: 0,
    borderStyle: 'none',
    borderColor: 'currentcolor',
    borderRadius: cssVar.borderRadiusSM,
    font: 'inherit',
    fontSize: '14px',
    lineHeight: 1.5,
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
    paddingBlockStart: '8px',
    borderBlockStartWidth: '1px',
    borderBlockStartStyle: 'solid',
    borderBlockStartColor: cssVar.colorBorderSecondary,
    fontSize: '12px',
    lineHeight: 1.6,
    color: cssVar.colorTextSecondary,
    whiteSpace: 'pre-wrap',
    overflowWrap: 'anywhere',
  },
  detailReveal: {
    display: 'grid',
    gridTemplateColumns: 'minmax(0, 1fr)',
    gridTemplateRows: '0fr',
    opacity: 0,
    visibility: 'hidden',
    transitionProperty: 'grid-template-rows, opacity, visibility',
    transitionDuration: {
      'default': `${motionTokens.springNoBounceDuration}, 200ms, 200ms`,
      '@media (prefers-reduced-motion: reduce)': '0s',
    },
    transitionTimingFunction: `${motionTokens.springNoBounce}, ease, ease`,
  },
  detailRevealClip: {
    minInlineSize: 0,
    minBlockSize: 0,
    overflow: 'hidden',
  },
  detailRevealOpen: {
    gridTemplateRows: '1fr',
    opacity: 1,
    visibility: 'visible',
  },
  draftText: { display: 'flex', flexDirection: 'column', gap: '4px' },
  fallbackCaption: {
    overflow: 'hidden',
    fontSize: '12px',
    color: cssVar.colorTextSecondary,
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  flowArrow: {
    display: 'inline-flex',
    flex: 'none',
    alignItems: 'center',
    minBlockSize: '24px',
    fontSize: '12px',
    color: cssVar.colorTextTertiary,
  },
  formatMark: { flex: 'none', color: cssVar.colorTextSecondary },
  headerTitleGroup: {
    display: 'flex',
    flex: '1',
    flexWrap: 'wrap',
    alignItems: 'baseline',
    rowGap: '4px',
    columnGap: '8px',
    minInlineSize: 0,
  },
  headerTitleText: {
    flex: 'none',
    whiteSpace: 'nowrap',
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
  muted: { fontSize: '12px', color: cssVar.colorTextSecondary },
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
    borderRadius: cssVar.borderRadiusSM,
    fontSize: '12px',
    lineHeight: 1.5,
    color: cssVar.colorTextSecondary,
  },
  target: {
    maxInlineSize: '100%',
    paddingBlock: '2px',
    paddingInline: '8px',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: cssVar.borderRadiusSM,
    fontSize: '12px',
    lineHeight: 1.5,
    backgroundColor: cssVar.colorFillQuaternary,
  },
  targetsCluster: {
    display: 'flex',
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: '120px',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: '8px',
    minInlineSize: 0,
  },
  targetsFlowRow: {
    display: 'flex',
    alignItems: 'flex-start',
    gap: '8px',
    minInlineSize: 0,
  },
  text: { flex: '1', minInlineSize: 0 },
  unconditionalLead: {
    display: 'inline-flex',
    flex: 'none',
    alignItems: 'center',
    gap: '8px',
    fontSize: '12px',
    lineHeight: 1.5,
    color: cssVar.colorTextSecondary,
    whiteSpace: 'nowrap',
  },
  unconditionalRow: {
    display: 'flex',
    flex: '1',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: '8px',
    minInlineSize: 0,
  },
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
      <Flexbox gap={8}>
        <Flexbox horizontal align={'center'} gap={8} justify={'space-between'} wrap={'wrap'}>
          <Text weight={600}>{t('webhook.route.title')}</Text>
          <Flexbox horizontal align={'center'} gap={8}>
            <Button
              icon={PlusIcon}
              size={'small'}
              variant={'outline'}
              onClick={openEmptyDefaultEditor}
            >
              {t('webhook.route.add')}
            </Button>
            <Button icon={PlusIcon} size={'small'} variant={'outline'} onClick={() => openEditor()}>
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
  const atLimit = conditionals.length >= MAX_INBOUND_WEBHOOK_CONDITIONAL_BRANCHES;
  const anyDeliverableActive =
    (isPersisted && Boolean(props.item.hiddenRouteCount)) ||
    branches.some(
      (b) =>
        (pending[b.id] ?? b.enabled) &&
        (b.targets.some((t) => t.enabled !== false) || Boolean(b.hiddenTargetCount)),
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
          ...(target.enabled === false ? { enabled: false } : {}),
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

  const renderTargetPill = (target: InboundWebhookBranchTargetItem, branchEnabled: boolean) => {
    const enabled = branchEnabled && target.enabled !== false;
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
        />
        {!canLink ? (
          <Text
            ellipsis
            style={{ fontSize: 'inherit' }}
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
        {branchEnabled && target.enabled === false && (
          <span {...stylex.props(styles.muted)}>({t('webhook.route.pausedTag')})</span>
        )}
        {hasCustom && (
          <Icon
            className={stylex.props(styles.formatMark).className}
            icon={FileTextIcon}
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

    const stepBadge = !branch.fallback ? (
      <span
        {...stylex.props(
          condIndex === 0 ? styles.badgeFirst : styles.badgeElse,
          !enabled && styles.badgePaused,
        )}
      >
        {condIndex === 0
          ? t('webhook.branch.badge.first', { count: 1 })
          : t('webhook.branch.badge.elseIf', { count: condIndex + 1 })}
      </span>
    ) : hasConditionalBranches ? (
      <span {...stylex.props(styles.badgeElse, !enabled && styles.badgePaused)}>
        <Icon icon={CornerDownRightIcon} />
        <span>{t('webhook.route.mode.fallback')}</span>
      </span>
    ) : null;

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
            />
          </button>
        );
      }
      const fallbackCaption = hasConditionalBranches
        ? t('webhook.branch.otherwiseHint')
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
            <span
              {...stylex.props(
                hasConditionalBranches ? styles.fallbackCaption : styles.hint,
                !enabled && styles.linkPaused,
              )}
            >
              {fallbackCaption}
            </span>
            <Icon
              className={stylex.props(styles.icon).className}
              icon={isOpen ? ChevronDownIcon : ChevronRightIcon}
            />
          </button>
        );
      }
      return (
        <Flexbox
          horizontal
          align={'center'}
          gap={8}
          style={{ minWidth: 0 }}
          title={hasConditionalBranches ? t('webhook.route.mode.fallbackHint') : undefined}
        >
          {stepBadge}
          <span
            {...stylex.props(
              hasConditionalBranches ? styles.fallbackCaption : styles.hint,
              !enabled && styles.linkPaused,
            )}
          >
            {fallbackCaption}
          </span>
        </Flexbox>
      );
    };

    const targetChips = (
      <div {...stylex.props(styles.targetsCluster)}>
        {branch.targets.map((target) => renderTargetPill(target, enabled))}
        {branch.hiddenTargetCount ? (
          <span {...stylex.props(styles.silentTarget)}>
            {t('webhook.branch.hiddenTargets', { count: branch.hiddenTargetCount })}
          </span>
        ) : null}
        {branch.targets.length === 0 && !branch.hiddenTargetCount && (
          <span {...stylex.props(styles.silentTarget)}>
            <Icon icon={BanIcon} />
            <span>{t('webhook.branch.silentTarget')}</span>
          </span>
        )}
        {!graph && pausedTag}
      </div>
    );

    const branchControls = canEdit && (
      <div {...stylex.props(styles.branchControls)}>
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
      </div>
    );

    const singleUnconditionalGraph = graph && !hasConditionalBranches && !canExpandDetails;

    return (
      <div key={branch.id} {...stylex.props(!graph && styles.row)}>
        {graph ? (
          singleUnconditionalGraph ? (
            <Flexbox horizontal align={'center'} gap={12}>
              <div {...stylex.props(styles.unconditionalRow)}>
                <span {...stylex.props(styles.unconditionalLead, !enabled && styles.linkPaused)}>
                  <span>{t('webhook.route.mode.always')}</span>
                  <span {...stylex.props(styles.flowArrow)}>
                    <Icon icon={ArrowRightIcon} />
                  </span>
                </span>
                {targetChips}
                {pausedTag}
              </div>
              {branchControls}
            </Flexbox>
          ) : (
            <div {...stylex.props(styles.branchStack)}>
              <Flexbox horizontal align={'center'} gap={12}>
                <Flexbox horizontal align={'center'} gap={8} style={{ flex: 1, minWidth: 0 }}>
                  {renderConditionSummary()}
                  {pausedTag}
                </Flexbox>
                {branchControls}
              </Flexbox>
              <div {...stylex.props(styles.targetsFlowRow)}>
                <span {...stylex.props(styles.flowArrow)}>
                  <Icon icon={ArrowRightIcon} />
                </span>
                {targetChips}
              </div>
            </div>
          )
        ) : (
          <Flexbox horizontal align={'center'} gap={8}>
            <div {...stylex.props(styles.text, styles.draftText)}>
              <Flexbox horizontal align={'center'} gap={8} wrap={'wrap'}>
                {stepBadge}
                {targetChips}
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
            </div>
            {branchControls}
          </Flexbox>
        )}
        {canExpandDetails && (
          <div
            aria-hidden={!isOpen}
            {...stylex.props(styles.detailReveal, isOpen && styles.detailRevealOpen)}
          >
            <div {...stylex.props(styles.detailRevealClip)}>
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
            </div>
          </div>
        )}
      </div>
    );
  };

  return (
    <Flexbox gap={graph ? 8 : 4}>
      <Flexbox horizontal align={'center'} gap={12} justify={'space-between'}>
        <div {...stylex.props(styles.headerTitleGroup)}>
          <Text className={stylex.props(styles.headerTitleText).className} weight={600}>
            {t(graph ? 'webhook.details.routes' : 'webhook.route.title')}
          </Text>
          {graph && hasConditionalBranches && (
            <span {...stylex.props(styles.muted)}>{t('webhook.branch.flowOrderHint')}</span>
          )}
        </div>
        {canAdd &&
          (atLimit ? (
            <span {...stylex.props(styles.muted)}>
              {t('webhook.route.limit', { count: MAX_INBOUND_WEBHOOK_CONDITIONAL_BRANCHES })}
            </span>
          ) : (
            <Button icon={PlusIcon} size={'small'} variant={'outline'} onClick={() => openEditor()}>
              {t('webhook.branch.add')}
            </Button>
          ))}
      </Flexbox>
      {graph ? (
        <RouteGraph
          task={props.task}
          branches={shown.map((branch) => ({
            content: renderBranch(branch),
            id: branch.id,
            paused:
              !(pending[branch.id] ?? branch.enabled) ||
              (branch.targets.length === 0 && !branch.hiddenTargetCount),
            separated: visibleConditionals.length > 0 && branch === fallbacks[0],
          }))}
        />
      ) : (
        <Flexbox>{shown.map(renderBranch)}</Flexbox>
      )}
      {hasFoldedBranches && (
        <Flexbox horizontal {...stylex.props(styles.row)}>
          <Button
            aria-expanded={expanded}
            size={'small'}
            variant={'text'}
            onClick={() => setExpanded((current) => !current)}
          >
            {expanded
              ? t('webhook.route.showLess')
              : t('webhook.route.showAll', { count: branches.length })}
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
