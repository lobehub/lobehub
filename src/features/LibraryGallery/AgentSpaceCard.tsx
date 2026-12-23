'use client';

import { Flexbox, Icon, Spin, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import dayjs from 'dayjs';
import { FileTextIcon } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import AgentAvatar from '@/components/AgentAvatar';
import { usableBackground } from '@/components/Avatar/fallback';
import { ICON_SIZE } from '@/const/iconSize';
import { resolveAgentBackground } from '@/features/AgentProfileArtwork/utils';
import { useAgentCoverColor } from '@/features/AgentViewAll/useAgentCoverColor';
import { useDensity } from '@/styles/density';
import type { AgentKnowledgeSpaceItem } from '@/types/knowledgeBase';

import { libraryCardStyles } from './LibraryCard';
import { agentSpaceCardMarker } from './markers.stylex';

const COVER_HEIGHT = 136;

const styles = stylex.create({
  // Brought to one strength first: picked backgrounds are near-white while
  // generated characters are vivid, and both have to carry the same layers.
  ink: (color: string) => ({
    '--agent-space-ink': `oklch(from ${color} 0.7 min(0.15, calc(c * 6)) h)`,
  }),
  // The agent's color fades from the cover to the front sheet.
  // Ruled like a dotted notebook. The sheets stand in it and are cut off by its bottom edge.
  cover: {
    'overflow': 'hidden',
    'display': 'flex',
    'flex': 'none',
    'flexDirection': 'column',
    'justifyContent': 'flex-end',
    'width': '100%',
    'height': COVER_HEIGHT,
    'borderBlockEndWidth': '1px',
    'borderBlockEndStyle': 'solid',
    'borderBlockEndColor': `color-mix(in oklab, var(--agent-space-ink) 24%, ${cssVar.colorBgContainer})`,
    '--agent-space-ink': cssVar.gray,
    'backgroundColor': `color-mix(in oklab, var(--agent-space-ink) 36%, ${cssVar.colorBgContainer})`,
    'backgroundImage': `radial-gradient(color-mix(in srgb, ${cssVar.colorBgContainer} 50%, transparent) 1px, transparent 1.5px)`,
    'backgroundPosition': 'center',
    'backgroundSize': '10px 10px',
  },
  coverImage: { backgroundSize: 'cover' },
  description: {
    overflow: 'hidden',
    fontSize: '12px',
    lineHeight: '18px',
    color: cssVar.colorTextSecondary,
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  excerpt: {
    overflow: 'hidden',
    display: '-webkit-box',
    WebkitBoxOrient: 'vertical',
    WebkitLineClamp: 2,
    fontSize: '12px',
    lineHeight: '18px',
    color: cssVar.colorTextSecondary,
  },
  sheet: {
    position: 'relative',
    flex: 'none',
    borderStartStartRadius: cssVar.borderRadius,
    borderStartEndRadius: cssVar.borderRadius,
    boxShadow: cssVar.boxShadowTertiary,
    transitionProperty: 'transform',
    transitionDuration: '0.2s',
    transitionTimingFunction: cssVar.motionEaseInOut,
  },
  // A sheet behind shows its title strip and continues under the one in front.
  sheetBehind: {
    overflow: 'hidden',
    height: '36px',
    marginBlockEnd: '-8px',
    paddingInline: '12px',
    fontSize: '12px',
    lineHeight: '28px',
    color: `color-mix(in oklab, var(--agent-space-ink) 35%, ${cssVar.colorText})`,
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  sheetFront: {
    display: 'flex',
    flexDirection: 'column',
    gap: '2px',
    marginInline: '12px',
    paddingBlock: '8px',
    paddingInline: '12px',
    backgroundColor: `color-mix(in oklab, var(--agent-space-ink) 5%, ${cssVar.colorBgContainer})`,
  },
  sheetMiddle: {
    marginInline: '20px',
    backgroundColor: `color-mix(in oklab, var(--agent-space-ink) 14%, ${cssVar.colorBgContainer})`,
    transform: {
      default: null,
      [stylex.when.ancestor(':hover', agentSpaceCardMarker)]: 'translateY(-2px)',
    },
  },
  sheetBack: {
    marginInline: '28px',
    backgroundColor: `color-mix(in oklab, var(--agent-space-ink) 24%, ${cssVar.colorBgContainer})`,
    transform: {
      default: null,
      [stylex.when.ancestor(':hover', agentSpaceCardMarker)]: 'translateY(-4px)',
    },
  },
  title: {
    overflow: 'hidden',
    fontSize: '13px',
    fontWeight: 600,
    lineHeight: '20px',
    color: cssVar.colorText,
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
});

interface AgentSpaceCardProps {
  onOpen: (space: AgentKnowledgeSpaceItem) => void;
  /** The library is being prepared and opens when it is ready. */
  opening: boolean;
  space: AgentKnowledgeSpaceItem;
}

/** An agent's library: its latest pages stacked newest in front, then whose it is and how much it holds. */
const AgentSpaceCard = memo<AgentSpaceCardProps>(({ onOpen, opening, space }) => {
  const { t } = useTranslation('file');
  const { tokens } = useDensity();
  const name = space.title || t('docs.library.agentSpaces.untitled');
  // `backgroundColor` holds either the avatar's color or the agent's cover image.
  const coverImage = resolveAgentBackground(space.backgroundColor);
  const background = coverImage ? undefined : usableBackground(space.backgroundColor);
  const coverColor = useAgentCoverColor(
    { avatar: space.avatar, id: space.agentId },
    background,
    Boolean(coverImage),
  );
  const cover = stylex.props(
    styles.cover,
    coverColor ? styles.ink(coverColor) : null,
    coverImage ? styles.coverImage : null,
  );
  const [front, middle, back] = space.recentItems;

  return (
    <button
      aria-busy={opening}
      type={'button'}
      {...stylex.props(libraryCardStyles.card, agentSpaceCardMarker)}
      onClick={() => onOpen(space)}
    >
      <div
        className={cover.className}
        style={{
          ...cover.style,
          ...(coverImage && { backgroundImage: `url(${JSON.stringify(coverImage)})` }),
        }}
      >
        {back && (
          <div {...stylex.props(styles.sheet, styles.sheetBehind, styles.sheetBack)}>
            {back.title}
          </div>
        )}
        {middle && (
          <div {...stylex.props(styles.sheet, styles.sheetBehind, styles.sheetMiddle)}>
            {middle.title}
          </div>
        )}
        {front && (
          <div {...stylex.props(styles.sheet, styles.sheetFront)}>
            <span {...stylex.props(styles.title)}>{front.title}</span>
            {space.excerpt && <span {...stylex.props(styles.excerpt)}>{space.excerpt}</span>}
          </div>
        )}
      </div>
      <Flexbox gap={12} padding={tokens.spaceLg} width={'100%'}>
        <Flexbox horizontal align={'center'} gap={10} height={40}>
          <AgentAvatar
            agentId={space.agentId}
            avatar={space.avatar}
            background={background}
            name={name}
            size={36}
          />
          <Flexbox flex={1} style={{ minWidth: 0 }}>
            <span {...stylex.props(libraryCardStyles.name)}>{name}</span>
            {space.description && (
              <span title={space.description} {...stylex.props(styles.description)}>
                {space.description}
              </span>
            )}
          </Flexbox>
        </Flexbox>
        <Flexbox horizontal align={'center'} gap={8} height={20} justify={'space-between'}>
          <Text
            fontSize={12}
            style={{ alignItems: 'center', display: 'inline-flex', flex: 'none', gap: 4 }}
            type={'secondary'}
          >
            <Icon icon={FileTextIcon} size={ICON_SIZE.xs} />
            {t('docs.library.agentSpaces.items', { count: space.itemCount })}
          </Text>
          {opening ? (
            <Spin size={'small'} />
          ) : (
            space.updatedAt && (
              <Text ellipsis fontSize={12} type={'secondary'}>
                {t('docs.library.updatedAt', { time: dayjs(space.updatedAt).fromNow() })}
              </Text>
            )
          )}
        </Flexbox>
      </Flexbox>
    </button>
  );
});

AgentSpaceCard.displayName = 'AgentSpaceCard';

export default AgentSpaceCard;
