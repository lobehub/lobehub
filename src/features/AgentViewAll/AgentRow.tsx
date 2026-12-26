'use client';

import { AGENT_CHAT_URL, DEFAULT_USER_AVATAR_URL, GROUP_CHAT_URL } from '@lobechat/const';
import type { SidebarAgentItem } from '@lobechat/types';
import { agentDisplayName, agentSecondaryDisplayName } from '@lobechat/types';
import {
  ActionIcon,
  Avatar,
  ContextMenuTrigger,
  createStaticStyles,
  cssVar,
  cx,
  type DropdownItem,
  Flexbox,
  Text,
  Tooltip,
} from '@lobehub/ui';
import dayjs from 'dayjs';
import { EyeIcon, EyeOffIcon } from 'lucide-react';
import { memo, type MouseEvent, useCallback, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import PrivateLockIcon from '@/components/PrivateLockIcon';
import WorkspaceLink from '@/features/Workspace/WorkspaceLink';
import { useDensity } from '@/styles/density';
import { densityVars } from '@/styles/densityVars';

import ItemActions from './ItemActions';
import LabelTags from './LabelTags';
import SidebarItemAvatar from './SidebarItemAvatar';

/** Fixed action-column width (sidebar-eye toggle + "…" menu) so rows stay aligned. */
export const ACTION_COL_WIDTH = 64;

/** Author avatar slot — reserved even when the author is unknown. */
const AUTHOR_COL_WIDTH = 20;

/** Name and role column widths, shared by every row so the columns line up. */
export const NAME_COL_WIDTH = 240;
export const ROLE_COL_WIDTH = 200;

const styles = createStaticStyles(({ css, cssVar }) => ({
  /**
   * Fills the rest of the identity link and truncates to one line. Its minimum
   * makes the name and role columns give up width first on mid-size screens;
   * only a row too narrow for all three drops it.
   */
  description: css`
    flex: 1 1 0;
    min-width: 180px;
    color: ${cssVar.colorTextTertiary};

    @container agent-row (width < 600px) {
      display: none;
    }
  `,
  // The link spans the identity columns (name, role, description) but not the
  // whole row — a management list is for scanning and acting, and a full-row
  // link turns clicks on the author / timestamp / action columns into a
  // navigation.
  identity: css`
    cursor: pointer;

    display: flex;
    flex: 1;
    gap: ${densityVars.contentGap};
    align-items: center;

    min-width: 0;

    color: inherit;

    &:hover .agent-row-title {
      text-decoration: underline;
    }
  `,
  name: css`
    flex: 0 1 ${NAME_COL_WIDTH}px;
    min-width: 0;

    /* Without the description, name and role share the space 3:2. */
    @container agent-row (width < 600px) {
      flex: 3 1 0;
    }
  `,
  /** Reserved even when empty so every row's description starts at the same x. */
  role: css`
    flex: 0 1 ${ROLE_COL_WIDTH}px;
    min-width: 0;
    color: ${cssVar.colorTextSecondary};

    @container agent-row (width < 600px) {
      flex: 2 1 0;
    }
  `,
  row: css`
    container: agent-row / inline-size;

    padding-block: 8px;
    padding-inline: ${densityVars.contentGap};
    border-radius: ${cssVar.borderRadiusLG};

    color: inherit;

    &:hover {
      background: ${cssVar.colorFillTertiary};
    }
  `,
  /** Compact density: 6px block padding + 24px avatar → 36px rows, 13px text. */
  rowCompact: css`
    padding-block: 6px;
    font-size: 13px;
  `,
  /**
   * Reserved width, right-aligned: "3 天前" and "2026-07-22" differ by ~30px,
   * and a content-sized column puts the author avatar and the label pills at a
   * different x on every row. `min-width` (not `width`) so an unusually long
   * relative string — en's "a few seconds ago" — grows instead of truncating.
   */
  updatedAt: css`
    flex: none;

    min-width: 88px;

    color: ${cssVar.colorTextQuaternary};
    text-align: end;
    white-space: nowrap;
  `,
}));

/** < 7 days → relative time; older → plain date (mirrors TopicSelector). */
export const formatUpdatedAt = (updatedAt: Date | number | string) =>
  dayjs().diff(dayjs(updatedAt), 'd') < 7
    ? dayjs(updatedAt).fromNow()
    : dayjs(updatedAt).format('YYYY-MM-DD');

export interface AgentRowAuthor {
  avatar?: string | null;
  name?: string | null;
}

interface AgentRowProps {
  /** Creator profile; rendered only when `showAuthor` is set. */
  author?: AgentRowAuthor | null;
  item: SidebarAgentItem;
  /**
   * Toggle whether this item appears in the caller's sidebar. A membership
   * action, deliberately distinct from the sidebar's own 置顶 pin
   * (`agents.pinned`) — that stays untouched.
   */
  onToggleSidebar?: (item: SidebarAgentItem) => void;
  /** Whether to render the author column (workspace mode). */
  showAuthor?: boolean;
  /** Whether the caller removed this item from their sidebar (default listed). */
  sidebarHidden?: boolean;
}

const AgentRow = memo<AgentRowProps>(
  ({ author, item, onToggleSidebar, showAuthor, sidebarHidden }) => {
    const { t } = useTranslation('common');
    const { description, id, type, updatedAt } = item;
    // Groups have no personal name, so this resolves to their title.
    const displayTitle = agentDisplayName(item, t('agentViewAll.untitled'));
    const role = agentSecondaryDisplayName(item);
    // The author column shows while shared rows are listed, which is also when a
    // private row needs telling apart.
    const showLock = showAuthor && item.visibility === 'private';
    const [anchor, setAnchor] = useState<HTMLElement | null>(null);
    const { compact, tokens } = useDensity();

    // Right-click support (Task-List-style): the hook-bearing menu mounts on
    // the ROW's pointer-enter (which always precedes a right-click) and hands
    // its filtered items back via ref for the ContextMenuTrigger.
    const [menuActivated, setMenuActivated] = useState(false);
    const activateMenu = useCallback(() => setMenuActivated(true), []);
    const menuItemsRef = useRef<(() => DropdownItem[]) | null>(null);
    const handleMenuReady = useCallback((getItems: () => DropdownItem[]) => {
      menuItemsRef.current = getItems;
    }, []);
    const getContextMenuItems = useCallback(() => menuItemsRef.current?.() ?? [], []);

    const handleToggleSidebar = useCallback(
      (e: MouseEvent) => {
        e.stopPropagation();
        onToggleSidebar?.(item);
      },
      [item, onToggleSidebar],
    );

    return (
      <ContextMenuTrigger items={getContextMenuItems}>
        <Flexbox
          horizontal
          align={'center'}
          className={cx(styles.row, compact && styles.rowCompact)}
          gap={12}
          ref={setAnchor}
          onPointerEnter={activateMenu}
        >
          <WorkspaceLink
            aria-label={displayTitle}
            className={styles.identity}
            to={type === 'group' ? GROUP_CHAT_URL(id) : AGENT_CHAT_URL(id, false)}
          >
            <SidebarItemAvatar item={item} size={tokens.headerAvatarSize} />
            {/* Three single-line columns: who the agent is, the role it plays,
              and what it is responsible for. */}
            <Flexbox horizontal align={'center'} className={styles.name} gap={6}>
              <Text ellipsis className={'agent-row-title'} weight={500}>
                {displayTitle}
              </Text>
              {/* Outside the ellipsis so a long name can't push it out of view. */}
              {showLock && <PrivateLockIcon />}
            </Flexbox>
            <Text ellipsis className={styles.role} title={role}>
              {role}
            </Text>
            <Text ellipsis className={styles.description} title={description ?? undefined}>
              {description}
            </Text>
          </WorkspaceLink>
          {/* Trailing cluster (Task-list-style): label pills + author avatar +
            update time as one tight right-aligned group. */}
          <Flexbox
            horizontal
            align={'center'}
            flex={'none'}
            gap={8}
            justify={'flex-end'}
            style={{ maxWidth: 420, overflow: 'hidden' }}
          >
            <LabelTags labels={item.labels} />
            {showAuthor && (
              // The slot is reserved even without an author, so an unknown
              // author doesn't shift the row's label pills sideways.
              <Flexbox flex={'none'} style={{ width: AUTHOR_COL_WIDTH }}>
                {author && (
                  <Tooltip title={author.name}>
                    <Avatar
                      avatar={author.avatar || DEFAULT_USER_AVATAR_URL}
                      size={AUTHOR_COL_WIDTH}
                    />
                  </Tooltip>
                )}
              </Flexbox>
            )}
            <Text
              className={styles.updatedAt}
              fontSize={12}
              title={updatedAt ? dayjs(updatedAt).format('YYYY-MM-DD HH:mm') : undefined}
            >
              {updatedAt ? formatUpdatedAt(updatedAt) : '–'}
            </Text>
          </Flexbox>
          <Flexbox
            horizontal
            align={'center'}
            flex={'none'}
            gap={4}
            style={{ width: ACTION_COL_WIDTH }}
          >
            {onToggleSidebar && (
              <ActionIcon
                color={cssVar.colorTextSecondary}
                icon={sidebarHidden ? EyeOffIcon : EyeIcon}
                size={'small'}
                // Hidden agents read as faded, mirroring the customize-sidebar
                // modal's 0.5-opacity treatment of hidden rows.
                style={{ opacity: sidebarHidden ? 0.5 : undefined }}
                title={
                  sidebarHidden
                    ? t('agentViewAll.addToSidebar')
                    : t('agentViewAll.removeFromSidebar')
                }
                onClick={handleToggleSidebar}
              />
            )}
            {/* Visible "…" trigger AND right-click open the same menu — the
              context menu alone proved undiscoverable (users assumed rows had
              no actions). The menu carries the sidebar toggle too; the eye
              icon stays as the fast single-click path. */}
            <ItemActions
              anchor={anchor}
              forceActivated={menuActivated}
              includeSidebarToggle={Boolean(onToggleSidebar)}
              item={item}
              sidebarHidden={sidebarHidden}
              onMenuReady={handleMenuReady}
              onToggleSidebar={onToggleSidebar}
            />
          </Flexbox>
        </Flexbox>
      </ContextMenuTrigger>
    );
  },
);

AgentRow.displayName = 'AgentRow';

export default AgentRow;
