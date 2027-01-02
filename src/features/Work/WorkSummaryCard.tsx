'use client';

import type { WorkSummaryItem } from '@lobechat/types';
import { formatUsageValue } from '@lobechat/utils';
import { Center, Flexbox, Icon as LobeIcon, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { CircleDollarSignIcon, CoinsIcon, GitBranchIcon } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import WorkCardActions from '@/business/client/features/WorkCardActions';
import { ICON_SIZE } from '@/const/iconSize';
import { openArtboard } from '@/features/Artboard/openArtboard';
import { openCollectionModal } from '@/features/CollectionModal/loader';
import { useChatStore } from '@/store/chat';
import { mcpAppSelectors, useMcpAppStore } from '@/store/mcpApp/store';
import { useDensityTokens } from '@/styles/density';
import { densityTokens, sidebarRow } from '@/styles/density.stylex';
import { sx } from '@/styles/sx';
import { getWorkVersionTotalTokens } from '@/utils/workCumulativeUsage';
import { formatWorkVersionCost } from '@/utils/workVersionCost';

import ArtboardWorkCard from './ArtboardWorkCard';
import CanvasWorkCard from './CanvasWorkCard';
import CollectionFan from './CollectionFan';
import {
  getCollectionCoverUrl,
  getCollectionFanUrls,
  getCollectionImageCount,
  getLinkKindIcon,
  getWorkTypeDescriptor,
  type WorkBranch,
  type WorkIcon,
} from './descriptors';
import FileWorkActions from './FileWorkActions';
import { openExternalWork } from './openExternalWork';
import { useResourceDeletedPrompt } from './useResourceDeletedPrompt';

const styles = stylex.create({
  card: {
    overflow: 'hidden',
    width: '100%',
    paddingBlock: densityTokens['--lobe-density-content-gap'],
    paddingInline: densityTokens['--lobe-density-content-gap'],
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: cssVar.borderRadiusLG,
    backgroundColor: cssVar.colorBgElevated,
    backgroundImage: 'none',
  },
  clickable: {
    cursor: 'pointer',
    backgroundColor: { 'default': cssVar.colorBgElevated, ':hover': cssVar.colorFillQuaternary },
  },
  branch: {
    flexGrow: '1',
    flexShrink: '1',
    flexBasis: '0',
    minWidth: 0,
    fontSize: 12,
    color: cssVar.colorTextTertiary,
  },
  cost: {
    flexShrink: 0,
    fontFamily: cssVar.fontFamilyCode,
    fontSize: 12,
    color: cssVar.colorTextTertiary,
  },
  description: {
    flexGrow: '1',
    flexShrink: '1',
    flexBasis: '0',
    minWidth: 0,
    fontSize: 12,
    color: cssVar.colorTextTertiary,
  },
  dot: {
    flexShrink: 0,
    fontSize: 12,
    color: cssVar.colorTextQuaternary,
  },
  identifier: {
    // The short resource key keeps its width; the branch / description truncates first.
    flexGrow: '0',
    flexShrink: '0',
    flexBasis: 'auto',
    maxWidth: '60%',
    fontFamily: cssVar.fontFamilyCode,
    fontSize: 12,
    color: cssVar.colorTextTertiary,
  },
  identifierIcon: {
    flexShrink: 0,
  },
  cover: {
    flexShrink: 0,
    display: 'block',
    borderRadius: 4,
    objectFit: 'cover',
  },
  coverFill: {
    display: 'block',
    width: '100%',
    height: '100%',
    objectFit: 'cover',
  },
  icon: {
    overflow: 'hidden',
    flexShrink: 0,
    width: 36,
    height: 36,
    borderRadius: 8,
    color: cssVar.colorTextSecondary,
    backgroundColor: cssVar.colorFillTertiary,
    backgroundImage: 'none',
  },
  iconTile: {
    backgroundColor: 'transparent',
    backgroundImage: 'none',
  },
  inlineBranch: {
    flexGrow: '1',
    flexShrink: '1',
    flexBasis: '0',
    minWidth: 0,
    fontSize: 11,
    color: cssVar.colorTextTertiary,
  },
  inline: {
    overflow: 'hidden',
    width: '100%',
    paddingBlock: 8,
    paddingInline: 8,
    borderRadius: 6,
    transitionProperty: 'background-color',
    transitionDuration: '0.12s',
    transitionTimingFunction: 'ease',
  },
  inlineClickable: {
    cursor: 'pointer',
    backgroundColor: { 'default': null, ':hover': cssVar.colorFillTertiary },
    backgroundImage: { 'default': null, ':hover': 'none' },
  },
  inlineCost: {
    flexShrink: 0,
    fontFamily: cssVar.fontFamilyCode,
    fontSize: 11,
    color: cssVar.colorTextTertiary,
  },
  inlineDescription: {
    flexGrow: '1',
    flexShrink: '1',
    flexBasis: '0',
    minWidth: 0,
    fontSize: 11,
    color: cssVar.colorTextTertiary,
  },
  inlineDot: {
    flexShrink: 0,
    fontSize: 11,
    color: cssVar.colorTextQuaternary,
  },
  inlineIdentifier: {
    // The short resource key keeps its width; the long description truncates first.
    flexGrow: '0',
    flexShrink: '0',
    flexBasis: 'auto',
    maxWidth: '70%',
    fontFamily: cssVar.fontFamilyCode,
    fontSize: 11,
    color: cssVar.colorTextTertiary,
  },
  meta: {
    minWidth: 0,
    lineHeight: 1.4,
  },
  /** Monospace text inside an identifier / branch group, truncating within it. */
  metaText: {
    minWidth: 0,
    fontFamily: cssVar.fontFamilyCode,
    fontSize: 'inherit',
    color: 'inherit',
  },
  inlineIcon: {
    flexShrink: 0,
    color: cssVar.colorTextSecondary,
  },
  inlineTitle: {
    minWidth: 0,
    fontSize: 13,
    fontWeight: 500,
  },
  title: {
    minWidth: 0,
    fontSize: 15,
    fontWeight: 500,
    lineHeight: 1.35,
  },
  row: {
    overflow: 'hidden',
    width: '100%',
    paddingBlock: 5,
    paddingInline: sidebarRow.paddingInline,
    borderRadius: sidebarRow.radius,
  },
  rowClickable: {
    cursor: 'pointer',
    backgroundColor: { 'default': null, ':hover': cssVar.colorFillTertiary },
    backgroundImage: { 'default': null, ':hover': 'none' },
  },
  rowIcon: {
    flexShrink: 0,
    width: sidebarRow.iconBox,
    height: sidebarRow.textLineHeight,
    color: cssVar.colorTextTertiary,
  },
  rowTitle: {
    minWidth: 0,
    fontSize: sidebarRow.textFontSize,
    lineHeight: sidebarRow.textLineHeight,
    color: cssVar.colorText,
  },
  rowMeta: {
    minWidth: 0,
    fontSize: sidebarRow.metaFontSize,
    lineHeight: '18px',
    color: cssVar.colorTextTertiary,
  },
});

interface WorkMetaLineProps {
  branch: WorkBranch | null;
  description: string | null;
  /** `null` when the title already fell back to it. */
  identifier: string | null;
  /** Brand mark before the identifier (GitHub), see `getIdentifierIcon`. */
  identifierIcon: WorkIcon | null;
  variant: 'card' | 'inline';
}

/**
 * The second line of both variants: the resource key, then the PR's head
 * branch, or the description when no branch is known. Keeping the key here
 * leaves the first line to the title, so a long `owner/repo#n` can't squeeze it.
 */
const WorkMetaLine = ({
  branch,
  description,
  identifier,
  identifierIcon: IdentifierIcon,
  variant,
}: WorkMetaLineProps) => {
  const inline = variant === 'inline';
  const detail = branch ? branch.head : description;
  if (!identifier && !detail) return null;

  return (
    <Flexbox horizontal align={'center'} className={stylex.props(styles.meta).className} gap={4}>
      {identifier && (
        <Flexbox
          horizontal
          align={'center'}
          className={stylex.props(inline ? styles.inlineIdentifier : styles.identifier).className}
          gap={3}
          title={identifier}
        >
          {IdentifierIcon && (
            <IdentifierIcon
              className={stylex.props(styles.identifierIcon).className}
              size={inline ? ICON_SIZE.xxs : ICON_SIZE.xs}
            />
          )}
          <Text ellipsis className={stylex.props(styles.metaText).className}>
            {identifier}
          </Text>
        </Flexbox>
      )}
      {identifier && detail && (
        <span {...stylex.props(inline ? styles.inlineDot : styles.dot)}>·</span>
      )}
      {branch ? (
        <Flexbox
          horizontal
          align={'center'}
          className={stylex.props(inline ? styles.inlineBranch : styles.branch).className}
          gap={3}
          title={branch.base ? `${branch.head} → ${branch.base}` : branch.head}
        >
          <LobeIcon icon={GitBranchIcon} />
          <Text ellipsis className={stylex.props(styles.metaText).className}>
            {branch.head}
          </Text>
        </Flexbox>
      ) : (
        description && (
          <Text
            ellipsis
            title={description}
            className={
              stylex.props(inline ? styles.inlineDescription : styles.description).className
            }
          >
            {description}
          </Text>
        )
      )}
    </Flexbox>
  );
};

interface WorkSummaryCardProps {
  className?: string;
  item: WorkSummaryItem;
  /**
   * Override the click target. The default opens the chat portal (task detail /
   * document), which only renders inside the conversation UI; surfaces without
   * that portal (e.g. the resource page's 产物 gallery) pass their own
   * navigation here. Only ever receives a clickable, non-orphaned item — the
   * card still gates clickability on external-url presence and routes
   * resource-deleted items to the deleted notice before reaching this.
   */
  onOpen?: (item: WorkSummaryItem) => void;
  /**
   * Draw an artboard's first screens on its `card`. It loads the board as the
   * signed-in user, unless an `ArtboardSourceContext` around it reads it another way.
   */
  previewArtboard?: boolean;
  /**
   * Show business actions in the title row of the `card` variant, and download
   * and preview on a file. Only the conversation's own
   * message cards pass it; other surfaces (galleries, sidebars, share visitors)
   * keep the card action-free.
   */
  showActions?: boolean;
  /**
   * `card` (default) renders the elevated 36×36 icon-box layout used across the
   * chat portal and the works gallery. `inline` renders a flat row (17px icon,
   * 6px hover fill) for the WorkingSidebar Overview, so a shared card doesn't
   * dictate the flat sidebar's visual vocabulary. `row` is the WorkingSidebar
   * two-line row: the row-text title, then the meta line and usage.
   */
  variant?: 'card' | 'inline' | 'row';
}

const WorkSummaryCard = memo<WorkSummaryCardProps>(
  ({ className, item, onOpen, previewArtboard, showActions, variant = 'card' }) => {
    const { t } = useTranslation('chat');
    const { t: tTopic } = useTranslation('topic');
    const density = useDensityTokens();
    const openCanvas = useChatStore((s) => s.openCanvas);
    const openDocument = useChatStore((s) => s.openDocument);
    const openFilePreview = useChatStore((s) => s.openFilePreview);
    const openTaskDetail = useChatStore((s) => s.openTaskDetail);
    const promptResourceDeleted = useResourceDeletedPrompt();
    const linkAppIcon = useMcpAppStore(
      (s) =>
        mcpAppSelectors.linkApp(
          item.resourceType === 'link' && !getLinkKindIcon(item) ? item.url : undefined,
        )(s)?.icon,
    );
    const cost = formatWorkVersionCost(item.totalCost);
    const totalTokens = getWorkVersionTotalTokens(item.event.cumulativeUsage);
    const usage = cost
      ? { icon: CircleDollarSignIcon, value: cost.slice(1) }
      : totalTokens
        ? { icon: CoinsIcon, value: formatUsageValue(totalTokens) }
        : null;
    const usageTitle = cost
      ? t('workingPanel.works.totalCost', { cost })
      : totalTokens
        ? `${totalTokens.toLocaleString()} ${t('opStatusTray.tokens')}`
        : undefined;

    const descriptor = getWorkTypeDescriptor(item);
    const Icon = descriptor.getIcon(item);
    const isTileIcon = descriptor.isTileIcon?.(item) ?? false;
    const stateLabelKey = descriptor.getStateLabelKey?.(item);
    const stateLabel = stateLabelKey ? tTopic(stateLabelKey) : undefined;
    const title =
      descriptor.getTitle(item)?.trim() ||
      descriptor.getIdentifier(item) ||
      item.resourceId ||
      item.id;
    // Mirrors WorkVersionHistoryCard's label: surface the resource identifier
    // (e.g. `QA-1989`, `owner/repo#2`) on the card itself, unless the title
    // already fell back to it.
    const identifier = descriptor.getIdentifier(item);
    // A collection shows its cover in place of the icon and its image count in the identifier slot.
    const coverUrl = item.type === 'collection' ? getCollectionCoverUrl(item) : null;
    const imageCount = item.type === 'collection' ? getCollectionImageCount(item) : null;
    // The card fans a multi-image collection so it reads as a set; smaller rows keep the cover alone.
    const fanUrls = item.type === 'collection' ? getCollectionFanUrls(item) : [];
    const metaIdentifier =
      imageCount !== null
        ? t('workingPanel.works.collectionCount', { count: imageCount })
        : identifier && identifier !== title
          ? identifier
          : null;
    const renderIcon = (size: number) =>
      coverUrl ? (
        <img alt="" height={size} src={coverUrl} width={size} {...stylex.props(styles.cover)} />
      ) : linkAppIcon ? (
        <img alt="" height={size} src={linkAppIcon} width={size} />
      ) : (
        <Icon size={size} />
      );
    const identifierIcon = descriptor.getIdentifierIcon?.(item) ?? null;
    const branch = descriptor.getBranch?.(item) ?? null;
    const description = descriptor.getDescription(item);
    const openTarget = descriptor.getOpenTarget(item);
    // The backing resource (task / document) was deleted outside the tool path:
    // the Work lingers as an orphan rendered from its snapshot, and opening the
    // gone resource 404s. The card keeps its normal look and a click explains
    // that the resource is gone and offers to remove the card.
    const resourceDeleted = item.resourceDeleted;
    const clickable = !!openTarget;

    const handleOpen = () => {
      if (resourceDeleted) {
        promptResourceDeleted(item);
        return;
      }
      if (onOpen) {
        onOpen(item);
        return;
      }
      if (!openTarget) return;

      switch (openTarget.kind) {
        case 'artboard': {
          void openArtboard(openTarget.artboardId);
          return;
        }
        case 'canvas': {
          openCanvas(openTarget.canvasId, openTarget.version);
          return;
        }
        case 'document': {
          openDocument(openTarget.documentId, openTarget.agentDocumentId);
          return;
        }
        case 'external': {
          openExternalWork(openTarget.url);
          return;
        }
        case 'filePreview': {
          openFilePreview({
            fileId: openTarget.fileId,
            filePath: openTarget.filePath,
            name: openTarget.name,
            sandboxTopicId: item.originTopicId ?? undefined,
          });
          return;
        }
        case 'collection': {
          void openCollectionModal(openTarget);
          return;
        }
        case 'task': {
          openTaskDetail(openTarget.taskId);
        }
      }
    };

    if (item.type === 'canvas' && variant === 'card') {
      return (
        <CanvasWorkCard
          className={className}
          item={item}
          onOpen={clickable ? handleOpen : undefined}
        />
      );
    }

    if (variant === 'row') {
      return (
        <Flexbox
          horizontal
          align={'flex-start'}
          {...sx(styles.row, clickable && styles.rowClickable, className)}
          gap={density.gap}
          onClick={clickable ? handleOpen : undefined}
        >
          <Center className={stylex.props(styles.rowIcon).className} title={stateLabel}>
            {renderIcon(density.iconSize)}
          </Center>
          <Flexbox flex={1} style={{ minWidth: 0 }}>
            <Text ellipsis className={stylex.props(styles.rowTitle).className} title={title}>
              {title}
            </Text>
            <Flexbox
              horizontal
              align={'center'}
              className={stylex.props(styles.rowMeta).className}
              gap={4}
            >
              <WorkMetaLine
                branch={branch}
                description={description}
                identifier={metaIdentifier}
                identifierIcon={identifierIcon}
                variant={'card'}
              />
              {usage && (
                <Center
                  horizontal
                  className={stylex.props(styles.cost).className}
                  gap={2}
                  title={usageTitle}
                >
                  <LobeIcon icon={usage.icon} />
                  {usage.value}
                </Center>
              )}
            </Flexbox>
          </Flexbox>
        </Flexbox>
      );
    }

    if (variant === 'inline') {
      return (
        <Flexbox
          horizontal
          align={'center'}
          {...sx(styles.inline, clickable && styles.inlineClickable, className)}
          gap={10}
          onClick={clickable ? handleOpen : undefined}
        >
          <Center className={stylex.props(styles.inlineIcon).className} title={stateLabel}>
            {renderIcon(ICON_SIZE.md)}
          </Center>
          <Flexbox flex={1} gap={2} style={{ minWidth: 0 }}>
            <Flexbox horizontal align={'center'} gap={8} style={{ minWidth: 0 }}>
              <Text
                ellipsis
                className={stylex.props(styles.inlineTitle).className}
                style={{ flex: 1 }}
                title={title}
              >
                {title}
              </Text>
              {usage && (
                <Center
                  horizontal
                  className={stylex.props(styles.inlineCost).className}
                  gap={2}
                  title={usageTitle}
                >
                  <LobeIcon icon={usage.icon} />
                  {usage.value}
                </Center>
              )}
            </Flexbox>
            <WorkMetaLine
              branch={branch}
              description={description}
              identifier={metaIdentifier}
              identifierIcon={identifierIcon}
              variant={'inline'}
            />
          </Flexbox>
        </Flexbox>
      );
    }

    const usageLabel = usage && (
      <Center horizontal className={stylex.props(styles.cost).className} gap={2} title={usageTitle}>
        <LobeIcon icon={usage.icon} />
        {usage.value}
      </Center>
    );
    const actions = showActions && <WorkCardActions item={item} />;
    const filePreviewTarget =
      showActions && !resourceDeleted && openTarget?.kind === 'filePreview' ? openTarget : null;
    const card = (
      <Flexbox
        horizontal
        align={'center'}
        {...sx(styles.card, clickable && styles.clickable, className)}
        gap={12}
        onClick={clickable ? handleOpen : undefined}
      >
        {fanUrls.length > 1 ? (
          <CollectionFan urls={fanUrls} />
        ) : (
          <Flexbox
            align={'center'}
            className={stylex.props(styles.icon, isTileIcon && styles.iconTile).className}
            justify={'center'}
            title={stateLabel}
          >
            {(coverUrl ?? linkAppIcon) ? (
              <img alt="" src={coverUrl ?? linkAppIcon} {...stylex.props(styles.coverFill)} />
            ) : isTileIcon ? (
              <Icon className={stylex.props(styles.coverFill).className} />
            ) : (
              <Icon size={ICON_SIZE.lg} />
            )}
          </Flexbox>
        )}
        <Flexbox flex={1} gap={2} style={{ minWidth: 0 }}>
          <Flexbox horizontal align={'center'} gap={8} style={{ minWidth: 0 }}>
            <Text
              ellipsis
              className={stylex.props(styles.title).className}
              style={{ flex: 1 }}
              title={title}
            >
              {title}
            </Text>
            {!filePreviewTarget && usageLabel}
            {!filePreviewTarget && actions}
          </Flexbox>
          <WorkMetaLine
            branch={branch}
            description={description}
            identifier={metaIdentifier}
            identifierIcon={identifierIcon}
            variant={'card'}
          />
        </Flexbox>
        {filePreviewTarget && (
          <Flexbox horizontal align={'center'} flex={'none'} gap={8}>
            {usageLabel}
            {actions}
            <FileWorkActions
              fileId={filePreviewTarget.fileId}
              name={filePreviewTarget.name ?? title}
              onPreview={handleOpen}
            />
          </Flexbox>
        )}
      </Flexbox>
    );

    if (item.type === 'artboard' && previewArtboard && !resourceDeleted)
      return (
        <ArtboardWorkCard
          actions={actions}
          className={className}
          fallback={card}
          item={item}
          title={title}
          usage={item.totalCost === 0 ? null : usageLabel}
          onOpen={clickable ? handleOpen : undefined}
        />
      );

    return card;
  },
);

WorkSummaryCard.displayName = 'WorkSummaryCard';

export default WorkSummaryCard;
