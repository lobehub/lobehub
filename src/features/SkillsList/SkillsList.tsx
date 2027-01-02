import { EMPTY_ARRAY } from '@lobechat/const';
import {
  ActionIcon,
  // oxlint-disable-next-line stylex-migration/no-emotion-styles -- the row reveal rule needs :has() on the row ahead of a [data-skill-row-reveal] descendant, which a marker would turn into a universal selector after :has()
  createStaticStyles,
  type DropdownItem,
  DropdownMenu,
  Flexbox,
  Icon,
  Text,
  Tooltip,
} from '@lobehub/ui';
import { SkillsIcon } from '@lobehub/ui/icons';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { ChevronRightIcon, EyeIcon, FileIcon, FolderIcon, MoreHorizontalIcon } from 'lucide-react';
import type React from 'react';
import { memo, useCallback, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { ICON_SIZE } from '@/const/iconSize';
import { useDensityTokens } from '@/styles/density';
import { sidebarRow } from '@/styles/density.stylex';
import { sx } from '@/styles/sx';

export interface SkillListItem {
  /** A short tag after the name, e.g. the version; shown with the row actions on hover. */
  badge?: string;
  description?: string;
  /**
   * Optional file tree for skills that bundle markdown/script assets. When
   * empty or omitted the row stays atomic (no chevron, no expansion).
   */
  files?: string[];
  id: string;
  name: string;
  /** Filesystem skill scope when the row comes from a device scan. */
  scope?: 'device' | 'project';
}

interface SkillsListProps {
  /** The row whose page is open, lit like the current document in the document tree. */
  activeSkillId?: string;
  /** The WorkingSidebar row system. */
  compact?: boolean;
  items: SkillListItem[];
  onOpenFile?: (item: SkillListItem, relativePath: string) => void;
  onOpenSkill?: (item: SkillListItem) => void;
  /** Select into the conversation instead of browsing the skill's files. */
  onSelectSkill?: (item: SkillListItem) => void;
  onSkillContextMenu?: (item: SkillListItem, event: React.MouseEvent) => void;
  /**
   * When provided, each skill row becomes draggable and this fires on dragstart.
   * The handler is expected to write the drag payload onto `event.dataTransfer`
   * (see `writeSkillDragData`), letting the chat input resolve it on drop.
   */
  onSkillDragStart?: (item: SkillListItem, event: React.DragEvent) => void;
  /** The pointer moved onto a skill's row, e.g. to warm what opening it reads. */
  onSkillHover?: (item: SkillListItem) => void;
  /** Trailing content of a row, e.g. a source tag, a version or a row menu. */
  renderSkillExtra?: (item: SkillListItem) => React.ReactNode;
}

const COMPACT_CHEVRON_SLOT = 16;

interface SkillRowActionsProps {
  /** The row's "more" menu; the button is left out when there is nothing to put in it. */
  menuItems?: DropdownItem[];
  /** Opens the skill's preview. */
  onPreview?: () => void;
}

/**
 * The trailing buttons every skill row shares, for `renderSkillExtra`: a
 * preview eye and a "more" menu holding the row's other actions (delete and
 * the like). Shown while the row is hovered or focused on pointer devices,
 * always on touch; clicks stay off the row so they never select or open it.
 */
export const SkillRowActions = memo<SkillRowActionsProps>(({ menuItems, onPreview }) => {
  const { t } = useTranslation('chat');
  if (!onPreview && !menuItems?.length) return null;

  return (
    // lobe-design-ignore LOBE-DIV-CLICK: not a control; keeps button clicks off the row
    <span
      data-skill-row-reveal
      style={{ alignItems: 'center', display: 'inline-flex', flex: 'none' }}
      onClick={(event) => event.stopPropagation()}
    >
      {onPreview && (
        <ActionIcon
          aria-label={t('agentOwnedSkill.action.preview')}
          icon={EyeIcon}
          size={'small'}
          title={t('agentOwnedSkill.action.preview')}
          onClick={onPreview}
        />
      )}
      {!!menuItems?.length && (
        <DropdownMenu items={menuItems} placement={'bottomRight'}>
          <ActionIcon
            aria-label={t('agentOwnedSkill.action.more')}
            icon={MoreHorizontalIcon}
            size={'small'}
            title={t('agentOwnedSkill.action.more')}
          />
        </DropdownMenu>
      )}
    </span>
  );
});

SkillRowActions.displayName = 'SkillRowActions';

const styles = stylex.create({
  chevron: {
    flexShrink: 0,
    color: cssVar.colorTextTertiary,
    transitionProperty: 'transform',
    transitionDuration: cssVar.motionDurationFast,
    transitionTimingFunction: cssVar.motionEaseInOut,
  },
  chevronExpanded: {
    transform: 'rotate(90deg)',
  },
  childItem: {
    cursor: 'pointer',

    height: '26px',
    paddingInlineEnd: '8px',
    borderRadius: '6px',

    fontSize: '12px',
    color: {
      'default': cssVar.colorTextSecondary,
      ':hover': cssVar.colorText,
    },

    backgroundColor: {
      'default': null,
      ':hover': cssVar.colorFillTertiary,
    },
  },
  childItemIcon: {
    flexShrink: 0,
    color: cssVar.colorTextTertiary,
  },
  description: {
    maxWidth: '320px',
    fontSize: '12px',
    lineHeight: 1.5,
    color: cssVar.colorTextSecondary,
  },
  item: {
    cursor: 'pointer',

    height: '28px',
    paddingInlineStart: '4px',
    paddingInlineEnd: '8px',
    borderRadius: '6px',

    fontSize: '13px',
    color: {
      'default': cssVar.colorTextSecondary,
      ':hover': cssVar.colorText,
    },

    backgroundColor: {
      'default': null,
      ':hover': cssVar.colorFillTertiary,
    },
  },
  itemActive: {
    color: cssVar.colorText,
    backgroundColor: {
      'default': cssVar.colorFillSecondary,
      ':hover': cssVar.colorFillSecondary,
    },
  },
  badge: {
    flex: 'none',
    fontSize: '12px',
    color: cssVar.colorTextTertiary,
  },
  itemIcon: {
    flexShrink: 0,
    color: cssVar.colorTextTertiary,
  },
  compactItem: {
    height: 'auto',
    minHeight: sidebarRow.controlHeight,
    paddingInlineStart: sidebarRow.paddingInline,
    paddingInlineEnd: sidebarRow.paddingInline,
  },
  compactChildItem: {
    height: 'auto',
    minHeight: sidebarRow.controlHeight,
    paddingInlineEnd: sidebarRow.paddingInline,
    fontSize: sidebarRow.textFontSize,
  },
  compactIconBox: {
    display: 'flex',
    flexShrink: 0,
    alignItems: 'center',
    justifyContent: 'center',

    width: sidebarRow.iconBox,
    height: sidebarRow.iconBox,

    color: cssVar.colorTextTertiary,
  },
  compactChevronSlot: {
    display: 'flex',
    flexShrink: 0,
    alignItems: 'center',
    justifyContent: 'center',

    // COMPACT_CHEVRON_SLOT
    width: '16px',
    height: sidebarRow.textLineHeight,
  },
  treeChevronSlot: {
    display: 'flex',
    flexShrink: 0,
    alignItems: 'center',
    justifyContent: 'center',

    width: '14px',
    height: '14px',
  },
});

const fallback = createStaticStyles(({ css, cssVar }) => ({
  item: css`
    /*
     * The badge and row actions only show on hover or keyboard focus, and stay
     * while the row's menu is open. Keyboard focus only (:focus-visible): the
     * menu hands focus back to its trigger on close, which must not pin a row
     * the pointer has left.
     */
    @media (hover: hover) {
      & [data-skill-row-reveal] {
        opacity: 0;
        transition: opacity ${cssVar.motionDurationFast} ${cssVar.motionEaseInOut};
      }

      &:hover [data-skill-row-reveal],
      &:focus-visible [data-skill-row-reveal],
      &:has(:focus-visible) [data-skill-row-reveal],
      &:has([aria-expanded='true']) [data-skill-row-reveal] {
        opacity: 1;
      }
    }
  `,
}));

interface TreeNode {
  children: TreeNode[];
  isDirectory: boolean;
  name: string;
  path: string;
}

const buildSkillTree = (paths: string[]): TreeNode[] => {
  const root: TreeNode = { children: [], isDirectory: true, name: '', path: '' };

  for (const fullPath of paths) {
    const parts = fullPath.split('/').filter(Boolean);
    let current = root;
    let accumPath = '';

    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      accumPath = accumPath ? `${accumPath}/${part}` : part;
      const isDirectory = i < parts.length - 1;

      let child = current.children.find((c) => c.name === part);
      if (!child) {
        child = { children: [], isDirectory, name: part, path: accumPath };
        current.children.push(child);
      }
      current = child;
    }
  }

  const sortNode = (node: TreeNode) => {
    node.children.sort((a, b) => {
      if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
    for (const child of node.children) sortNode(child);
  };
  sortNode(root);

  return root.children;
};

const TREE_BASE_INSET = 24;
const TREE_DEPTH_INDENT = 14;
const COMPACT_TREE_DEPTH_INDENT = 12;

interface TreeRowProps {
  compact?: boolean;
  depth: number;
  expanded: Set<string>;
  node: TreeNode;
  onOpenFile: (relativePath: string) => void;
  onToggleFolder: (folderPath: string) => void;
}

const TreeRow = memo<TreeRowProps>(
  ({ compact, depth, expanded, node, onOpenFile, onToggleFolder }) => {
    const density = useDensityTokens();
    const isOpen = expanded.has(node.path);
    const paddingInlineStart = compact
      ? density.paddingInline +
        COMPACT_CHEVRON_SLOT +
        density.gap +
        depth * COMPACT_TREE_DEPTH_INDENT
      : TREE_BASE_INSET + depth * TREE_DEPTH_INDENT;
    const rowClassName = stylex.props(
      styles.childItem,
      compact && styles.compactChildItem,
    ).className;
    const iconSize = compact ? density.iconSize : 12;
    const rowGap = compact ? density.gap : 6;
    const labelStyle = {
      color: 'inherit',
      flex: 1,
      fontSize: compact ? density.fontSize : 12,
      minWidth: 0,
    };
    const renderIcon = (icon: typeof FileIcon) =>
      compact ? (
        <span {...stylex.props(styles.compactIconBox)}>
          <Icon icon={icon} size={iconSize} />
        </span>
      ) : (
        <Icon
          className={stylex.props(styles.childItemIcon).className}
          icon={icon}
          size={iconSize}
        />
      );

    if (node.isDirectory) {
      return (
        <>
          <Flexbox
            horizontal
            align={'center'}
            className={rowClassName}
            gap={rowGap}
            style={{ paddingInlineStart }}
            onClick={() => onToggleFolder(node.path)}
          >
            <span {...stylex.props(compact ? styles.compactChevronSlot : styles.treeChevronSlot)}>
              <Icon
                className={stylex.props(styles.chevron, isOpen && styles.chevronExpanded).className}
                icon={ChevronRightIcon}
                size={ICON_SIZE.xs}
              />
            </span>
            {renderIcon(FolderIcon)}
            <Text ellipsis style={labelStyle}>
              {node.name}
            </Text>
          </Flexbox>
          {isOpen &&
            node.children.map((child) => (
              <TreeRow
                compact={compact}
                depth={depth + 1}
                expanded={expanded}
                key={child.path}
                node={child}
                onOpenFile={onOpenFile}
                onToggleFolder={onToggleFolder}
              />
            ))}
        </>
      );
    }

    return (
      <Flexbox
        horizontal
        align={'center'}
        className={rowClassName}
        gap={rowGap}
        style={{ paddingInlineStart }}
        title={node.path}
        onClick={() => onOpenFile(node.path)}
      >
        <span {...stylex.props(compact ? styles.compactChevronSlot : styles.treeChevronSlot)} />
        {renderIcon(FileIcon)}
        <Text ellipsis style={labelStyle}>
          {node.name}
        </Text>
      </Flexbox>
    );
  },
);

TreeRow.displayName = 'SkillsListTreeRow';

interface SkillRowProps {
  active?: boolean;
  compact?: boolean;
  expanded: boolean;
  item: SkillListItem;
  onOpenFile?: (item: SkillListItem, relativePath: string) => void;
  onOpenSkill?: (item: SkillListItem) => void;
  onSelectSkill?: (item: SkillListItem) => void;
  onSkillContextMenu?: (item: SkillListItem, event: React.MouseEvent) => void;
  onSkillDragStart?: (item: SkillListItem, event: React.DragEvent) => void;
  onSkillHover?: (item: SkillListItem) => void;
  onToggle: (id: string) => void;
  renderSkillExtra?: (item: SkillListItem) => React.ReactNode;
  reserveChevronSlot: boolean;
}

// Rows receive the list-level handlers plus `item` (instead of pre-bound
// closures) so a parent re-render with unchanged data keeps every row's props
// referentially equal and the memo actually bails out.
const SkillRow = memo<SkillRowProps>(
  ({
    active,
    compact,
    expanded,
    item,
    onOpenFile,
    onOpenSkill,
    onSelectSkill,
    onSkillContextMenu,
    onSkillDragStart,
    onSkillHover,
    onToggle,
    renderSkillExtra,
    reserveChevronSlot,
  }) => {
    const density = useDensityTokens();
    const slotStyle = {
      flexShrink: 0,
      height: compact ? density.lineHeight : 20,
      width: compact ? COMPACT_CHEVRON_SLOT : 20,
    };
    const activateSkill = onSelectSkill ?? onOpenSkill;
    const files = onSelectSkill ? EMPTY_ARRAY : (item.files ?? EMPTY_ARRAY);
    const hasFiles = files.length > 0;
    const tree = useMemo(() => buildSkillTree(files), [files]);
    const [expandedFolders, setExpandedFolders] = useState<Set<string>>(() => new Set());

    const toggleFolder = useCallback((folderPath: string) => {
      setExpandedFolders((prev) => {
        const next = new Set(prev);
        if (next.has(folderPath)) next.delete(folderPath);
        else next.add(folderPath);
        return next;
      });
    }, []);

    const openFile = useCallback(
      (relativePath: string) => onOpenFile?.(item, relativePath),
      [item, onOpenFile],
    );

    const nameNode = (
      <Text ellipsis style={{ color: 'inherit', minWidth: 0 }}>
        {item.name}
      </Text>
    );

    const row = (
      <Flexbox
        horizontal
        align={'center'}
        aria-current={active ? 'page' : undefined}
        draggable={!!onSkillDragStart}
        gap={compact ? density.gap : 6}
        role={activateSkill ? 'button' : undefined}
        tabIndex={activateSkill ? 0 : undefined}
        className={
          sx(styles.item, compact && styles.compactItem, active && styles.itemActive, fallback.item)
            .className
        }
        onClick={activateSkill ? () => activateSkill(item) : undefined}
        onContextMenu={onSkillContextMenu ? (event) => onSkillContextMenu(item, event) : undefined}
        onDragStart={onSkillDragStart ? (event) => onSkillDragStart(item, event) : undefined}
        onMouseEnter={onSkillHover ? () => onSkillHover(item) : undefined}
        onKeyDown={(event) => {
          if (!activateSkill || event.target !== event.currentTarget) return;
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            activateSkill(item);
          }
        }}
      >
        {hasFiles ? (
          <Flexbox
            align={'center'}
            justify={'center'}
            style={{ ...slotStyle, cursor: 'pointer' }}
            onClick={(e) => {
              e.stopPropagation();
              onToggle(item.id);
            }}
          >
            <Icon
              className={stylex.props(styles.chevron, expanded && styles.chevronExpanded).className}
              icon={ChevronRightIcon}
            />
          </Flexbox>
        ) : !onSelectSkill && reserveChevronSlot ? (
          <span style={slotStyle} />
        ) : null}
        {compact ? (
          <span {...stylex.props(styles.compactIconBox)}>
            <Icon icon={SkillsIcon} size={density.iconSize} />
          </span>
        ) : (
          <Icon className={stylex.props(styles.itemIcon).className} icon={SkillsIcon} />
        )}
        <Flexbox horizontal align={'center'} flex={1} gap={6} style={{ minWidth: 0 }}>
          {item.description ? (
            <Tooltip
              placement={'left'}
              title={<span {...stylex.props(styles.description)}>{item.description}</span>}
            >
              {nameNode}
            </Tooltip>
          ) : (
            nameNode
          )}
          {item.badge && (
            <span data-skill-row-reveal {...stylex.props(styles.badge)}>
              {item.badge}
            </span>
          )}
        </Flexbox>
        {renderSkillExtra?.(item)}
      </Flexbox>
    );

    return (
      <>
        {row}
        {expanded &&
          hasFiles &&
          onOpenFile &&
          tree.map((node) => (
            <TreeRow
              compact={compact}
              depth={0}
              expanded={expandedFolders}
              key={node.path}
              node={node}
              onOpenFile={openFile}
              onToggleFolder={toggleFolder}
            />
          ))}
      </>
    );
  },
);

SkillRow.displayName = 'SkillsListSkillRow';

const SkillsList = memo<SkillsListProps>(
  ({
    activeSkillId,
    compact,
    items,
    onOpenFile,
    onOpenSkill,
    onSelectSkill,
    onSkillContextMenu,
    onSkillDragStart,
    onSkillHover,
    renderSkillExtra,
  }) => {
    const [expanded, setExpanded] = useState<Set<string>>(() => new Set());

    const toggle = useCallback((id: string) => {
      setExpanded((prev) => {
        const next = new Set(prev);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return next;
      });
    }, []);

    const reserveChevronSlot = useMemo(
      () => items.some((item) => (item.files?.length ?? 0) > 0),
      [items],
    );

    return (
      <Flexbox gap={compact ? 1 : 2}>
        {items.map((item) => (
          <SkillRow
            active={!!activeSkillId && activeSkillId === item.id}
            compact={compact}
            expanded={expanded.has(item.id)}
            item={item}
            key={item.id}
            renderSkillExtra={renderSkillExtra}
            reserveChevronSlot={reserveChevronSlot}
            onOpenFile={onOpenFile}
            onOpenSkill={onOpenSkill}
            onSelectSkill={onSelectSkill}
            onSkillContextMenu={onSkillContextMenu}
            onSkillDragStart={onSkillDragStart}
            onSkillHover={onSkillHover}
            onToggle={toggle}
          />
        ))}
      </Flexbox>
    );
  },
);

SkillsList.displayName = 'SkillsList';

export default SkillsList;
