'use client';

import { AGENT_CHAT_URL, DEFAULT_USER_AVATAR_URL, GROUP_CHAT_URL } from '@lobechat/const';
import type { SidebarAgentItem } from '@lobechat/types';
import { agentDisplayName, agentSecondaryDisplayName } from '@lobechat/types';
import {
  Avatar,
  Block,
  Center,
  ContextMenuTrigger,
  // oxlint-disable-next-line stylex-migration/no-emotion-styles -- FluentEmoji img inside lobe-ui Avatar / AgentGroupAvatar has no slot
  createStaticStyles,
  type DropdownItem,
  Text,
} from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { memo, type ReactNode, useCallback, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import PrivateLockIcon from '@/components/PrivateLockIcon';
import WorkspaceLink from '@/features/Workspace/WorkspaceLink';
import { densityTokens } from '@/styles/density.stylex';
import { sx } from '@/styles/sx';

import AgentCover from './AgentCover';
import AgentPendant from './AgentPendant';
import type { AgentRowAuthor } from './AgentRow';
import ItemActions from './ItemActions';
import { agentGrid } from './layout.stylex';
import { cardMarker } from './markers.stylex';
import { resolveAgentBadge } from './resolveAgentBadge';
import SidebarItemAvatar from './SidebarItemAvatar';
import { useAgentCoverColor } from './useAgentCoverColor';

// Badge-wall layout: cover → avatar → name → role chip → two-line description,
// centered, with the owner in the bottom-left corner. Every row has a fixed
// height, so the avatar, the name baseline and the description's first line
// line up across a row. The avatar straddles the cover's bottom edge.
const COVER_HEIGHT = 80;
const AVATAR_SIZE = 56;

const styles = stylex.create({
  card: {
    position: 'relative',

    overflow: 'hidden',
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',

    paddingBlockStart: COVER_HEIGHT - AVATAR_SIZE / 2,
    paddingBlockEnd: 16,
    paddingInline: densityTokens['--lobe-density-content-gap'],

    textAlign: 'center',

    transition: 'transform 0.18s, box-shadow 0.18s, border-color 0.18s',
    transform: { 'default': null, ':hover': 'translateY(-1px)' },
    boxShadow: { 'default': null, ':hover': cssVar.boxShadowTertiary },
  },
  cover: {
    position: 'absolute',
    insetBlockStart: 0,
    insetInline: 0,
  },
  avatarRing: {
    position: 'relative',

    overflow: 'hidden',
    display: 'inline-flex',

    borderWidth: 3,
    borderStyle: 'solid',
    borderColor: cssVar.colorBgContainer,
    borderRadius: '50%',

    // Neutral face plate for emoji avatars without a background color;
    // images and colored avatars paint over it. The fill is translucent, so it
    // sits on an opaque card-color base: a cover image would show through it.
    // The shorthand's second layer is the colour, so the image list keeps an empty `none` layer.
    backgroundImage: `linear-gradient(${cssVar.colorFillTertiary}, ${cssVar.colorFillTertiary}), none`,
    backgroundColor: cssVar.colorBgContainer,
    backgroundClip: 'padding-box',
  },
  // Group avatars are a square member grid; a circle would clip its corners.
  avatarRingGroup: {
    borderRadius: cssVar.borderRadiusLG,
  },
  nameRow: {
    width: '100%',
    marginBlockStart: 8,
  },
  name: {
    minWidth: 0,

    fontSize: densityTokens['--lobe-density-font-size'],
    fontWeight: 600,
    lineHeight: '22px',
  },
  roleRow: {
    display: 'flex',
    justifyContent: 'center',

    width: '100%',
    height: 22,
    marginBlockStart: 4,
  },
  role: {
    overflow: 'hidden',

    maxWidth: '100%',
    paddingInline: 8,
    borderRadius: 999,

    fontSize: 12,
    lineHeight: '22px',
    color: cssVar.colorTextSecondary,
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',

    backgroundColor: cssVar.colorFillTertiary,
    backgroundImage: 'none',
  },
  description: {
    overflow: 'hidden',
    display: '-webkit-box',
    WebkitBoxOrient: 'vertical',
    WebkitLineClamp: 2,

    width: '100%',
    height: 36,
    marginBlockStart: 8,

    fontSize: 12,
    lineHeight: '18px',
    color: cssVar.colorTextSecondary,
    overflowWrap: 'anywhere',
  },
  // Pinned to the bottom-left corner: auto top margin takes up whatever height
  // the grid row adds, so the owner sits on the same line across a row.
  owner: {
    display: 'flex',
    gap: 6,
    alignItems: 'center',
    alignSelf: 'stretch',

    minWidth: 0,
    marginBlockStart: 'auto',
    paddingBlockStart: densityTokens['--lobe-density-content-gap'],

    fontSize: 12,
    lineHeight: '16px',
    color: cssVar.colorTextTertiary,
  },
  ownerName: {
    overflow: 'hidden',
    minWidth: 0,
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  // Columns come from the content width: as many 260px+ badges as fit, so a
  // ~1300px page shows four and an ultra-wide one six, instead of a fixed four
  // stretching each badge. Shares the min width with SidebarAgentsSection so
  // the two grids line up.
  grid: {
    display: 'grid',
    gridTemplateColumns: `repeat(auto-fill, minmax(min(${agentGrid.minColumn}, 100%), 1fr))`,
    gap: densityTokens['--lobe-density-content-gap'],

    width: '100%',
    minWidth: 0,
  },
  // Top-right "…" slot, a SIBLING of the card link (absolutely positioned
  // over it) — nesting an interactive menu trigger inside the <a> would put
  // a button inside a link in the accessibility tree. It fades in on hover /
  // focus so the wall stays clean, and is always shown on touch screens.
  actions: {
    position: 'absolute',
    insetBlockStart: 8,
    insetInlineEnd: 8,

    borderRadius: cssVar.borderRadiusSM,

    opacity: {
      'default': 0,
      '@media (hover: none)': 1,
      [stylex.when.ancestor(':hover', cardMarker)]: 1,
      [stylex.when.ancestor(':focus-within', cardMarker)]: 1,
    },
    backgroundColor: `color-mix(in srgb, ${cssVar.colorBgContainer} 85%, transparent)`,
    backgroundImage: 'none',

    transition: 'opacity 0.15s',
  },
  link: {
    display: 'block',
    minWidth: 0,
    height: '100%',
    color: 'inherit',
  },
  wrapper: {
    position: 'relative',
    minWidth: 0,
    height: '100%',
  },
});

const fallback = createStaticStyles(({ css }) => ({
  // Colored avatars already shrink their emoji (emojiScaleWithBackground);
  // plain ones would fill the whole circle, so give them the same breathing room.
  avatarPlain: css`
    & img.lobe-fluent-emoji {
      transform: scale(0.72);
    }
  `,
}));

/** Badge-wall grid wrapper. */
export const AgentCardGrid = memo<{ children: ReactNode }>(({ children }) => (
  <div {...stylex.props(styles.grid)}>{children}</div>
));

AgentCardGrid.displayName = 'AgentCardGrid';

interface AgentCardProps {
  item: SidebarAgentItem;
  /** Mark the item as private; only useful where shared ones list beside it. */
  lock?: boolean;
  /** Toggle whether this item appears in the caller's sidebar. */
  onToggleSidebar?: (item: SidebarAgentItem) => void;
  /** Who owns the agent; shown in the bottom-left corner when given. */
  owner?: AgentRowAuthor | null;
  /** Whether the caller removed this item from their sidebar (default listed). */
  sidebarHidden?: boolean;
}

const AgentCard = memo<AgentCardProps>(({ item, lock, onToggleSidebar, owner, sidebarHidden }) => {
  const { t } = useTranslation('common');
  const { description, id, type } = item;
  // Groups have no personal name, so this resolves to their title.
  const displayTitle = agentDisplayName(item, t('agentViewAll.untitled'));
  const roleTag = agentSecondaryDisplayName(item);
  const badge = resolveAgentBadge(item);
  const coverColor = useAgentCoverColor(item, badge.cover, !!badge.coverImage);
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);

  // Right-click support — same bridge as AgentRow: the hook-bearing menu
  // mounts on the card's pointer-enter and hands its items back via ref.
  const [menuActivated, setMenuActivated] = useState(false);
  const activateMenu = useCallback(() => setMenuActivated(true), []);
  const menuItemsRef = useRef<(() => DropdownItem[]) | null>(null);
  const handleMenuReady = useCallback((getItems: () => DropdownItem[]) => {
    menuItemsRef.current = getItems;
  }, []);
  const getContextMenuItems = useCallback(() => menuItemsRef.current?.() ?? [], []);

  return (
    <ContextMenuTrigger items={getContextMenuItems}>
      <div {...stylex.props(cardMarker, styles.wrapper)}>
        <WorkspaceLink
          aria-label={displayTitle}
          className={stylex.props(styles.link).className}
          ref={setAnchor}
          to={type === 'group' ? GROUP_CHAT_URL(id) : AGENT_CHAT_URL(id, false)}
          onPointerEnter={activateMenu}
        >
          <Block
            clickable
            className={stylex.props(styles.card).className}
            height={'100%'}
            variant={'outlined'}
          >
            <div {...stylex.props(styles.cover)}>
              <AgentCover
                agentId={id}
                color={coverColor}
                height={COVER_HEIGHT}
                image={badge.coverImage}
              />
            </div>
            <AgentPendant bottom={badge.bottom} top={badge.top}>
              <span
                {...sx(
                  styles.avatarRing,
                  type === 'group' && styles.avatarRingGroup,
                  !badge.cover && fallback.avatarPlain,
                )}
              >
                <SidebarItemAvatar item={item} shape={'circle'} size={AVATAR_SIZE - 6} />
              </span>
            </AgentPendant>
            <Center horizontal className={stylex.props(styles.nameRow).className} gap={6}>
              <Text ellipsis className={stylex.props(styles.name).className}>
                {displayTitle}
              </Text>
              {lock && <PrivateLockIcon />}
            </Center>
            <div {...stylex.props(styles.roleRow)}>
              {roleTag ? (
                <span {...stylex.props(styles.role)} title={roleTag}>
                  {roleTag}
                </span>
              ) : null}
            </div>
            <div {...stylex.props(styles.description)}>{description}</div>
            {owner?.name ? (
              <div {...stylex.props(styles.owner)}>
                <Avatar
                  avatar={owner.avatar || DEFAULT_USER_AVATAR_URL}
                  shape={'circle'}
                  size={16}
                />
                <span {...stylex.props(styles.ownerName)} title={owner.name}>
                  {owner.name}
                </span>
              </div>
            ) : null}
          </Block>
        </WorkspaceLink>
        <span data-card-actions {...stylex.props(styles.actions)}>
          {/* Visible "…" trigger AND right-click open the same menu — the
              context menu alone proved undiscoverable (the sidebar toggle
              folds into it via includeSidebarToggle). Rendered as a SIBLING
              of the link (not inside it) so the menu button isn't a nested
              interactive control within the card's <a>. */}
          <ItemActions
            includeSidebarToggle
            anchor={anchor}
            forceActivated={menuActivated}
            item={item}
            sidebarHidden={sidebarHidden}
            onMenuReady={handleMenuReady}
            onToggleSidebar={onToggleSidebar}
          />
        </span>
      </div>
    </ContextMenuTrigger>
  );
});

AgentCard.displayName = 'AgentCard';

export default AgentCard;
