'use client';

import { Spin, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import dayjs from 'dayjs';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import AgentAvatar from '@/components/AgentAvatar';
import { usableBackground } from '@/components/Avatar/fallback';
import { resolveAgentBackground } from '@/features/AgentProfileArtwork/utils';
import AgentCover from '@/features/AgentViewAll/AgentCover';
import { useAgentCoverColor } from '@/features/AgentViewAll/useAgentCoverColor';
import { densityTokens } from '@/styles/density.stylex';
import type { AgentKnowledgeSpaceItem } from '@/types/knowledgeBase';

import { libraryCardStyles } from './LibraryCard';

const COVER_HEIGHT = 56;
const AVATAR_SIZE = 40;
/** Room between the avatar and the band it overlaps. */
const AVATAR_RING = 3;

/**
 * Brought to one strength first: picked backgrounds are near-white while generated
 * characters are vivid, and a page of cards needs all of its bands equally quiet.
 */
const quiet = (color: string) =>
  `color-mix(in oklab, oklch(from ${color} 0.7 min(0.15, calc(c * 6)) h) 45%, ${cssVar.colorBgContainer})`;

const styles = stylex.create({
  // Straddles the band. Opaque, or the band shows through a cut-out avatar.
  avatar: {
    position: 'relative',
    display: 'inline-flex',
    alignSelf: 'flex-start',
    marginBlockStart: `${-(AVATAR_SIZE / 2 + AVATAR_RING)}px`,
    marginInlineStart: `${-AVATAR_RING}px`,
    padding: `${AVATAR_RING}px`,
    borderRadius: cssVar.borderRadiusLG,
    backgroundColor: cssVar.colorBgContainer,
  },
  body: {
    display: 'flex',
    flex: '1',
    flexDirection: 'column',
    width: '100%',
    minWidth: 0,
    paddingBlockEnd: densityTokens['--lobe-density-space-lg'],
    paddingInline: densityTokens['--lobe-density-space-lg'],
  },
  description: {
    overflow: 'hidden',
    fontSize: '12px',
    lineHeight: '18px',
    color: cssVar.colorTextSecondary,
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  // On the same line across a row, whether or not a card has a description.
  footer: {
    display: 'flex',
    gap: '8px',
    alignItems: 'center',
    justifyContent: 'space-between',
    height: '20px',
    marginBlockStart: 'auto',
  },
  text: {
    display: 'flex',
    flexDirection: 'column',
    gap: '2px',
    minWidth: 0,
    // Two lines, so cards keep one height from row to row.
    minHeight: '42px',
    marginBlockStart: '6px',
    marginBlockEnd: '12px',
  },
});

interface AgentSpaceCardProps {
  onOpen: (space: AgentKnowledgeSpaceItem) => unknown;
  /** The library is being prepared and opens when it is ready. */
  opening: boolean;
  space: AgentKnowledgeSpaceItem;
}

/** An agent's library: a band in the agent's color, whose it is and how much it holds. */
const AgentSpaceCard = memo<AgentSpaceCardProps>(({ onOpen, opening, space }) => {
  const { t } = useTranslation('file');
  const name = space.title || t('docs.library.agentSpaces.untitled');
  // `backgroundColor` holds either the avatar's color or the agent's cover image.
  const coverImage = resolveAgentBackground(space.backgroundColor);
  const background = coverImage ? undefined : usableBackground(space.backgroundColor);
  const coverColor = useAgentCoverColor(
    { avatar: space.avatar, id: space.agentId },
    background,
    Boolean(coverImage),
  );

  return (
    <button
      aria-busy={opening}
      type={'button'}
      {...stylex.props(libraryCardStyles.card)}
      onClick={() => onOpen(space)}
    >
      <AgentCover
        agentId={space.agentId}
        color={coverColor && quiet(coverColor)}
        height={COVER_HEIGHT}
        image={coverImage}
      />
      <div {...stylex.props(styles.body)}>
        <span {...stylex.props(styles.avatar)}>
          <AgentAvatar
            agentId={space.agentId}
            avatar={space.avatar}
            background={background}
            name={name}
            size={AVATAR_SIZE}
          />
        </span>
        <div {...stylex.props(styles.text)}>
          <span title={name} {...stylex.props(libraryCardStyles.name)}>
            {name}
          </span>
          {space.description && (
            <span title={space.description} {...stylex.props(styles.description)}>
              {space.description}
            </span>
          )}
        </div>
        <div {...stylex.props(styles.footer)}>
          <Text fontSize={12} style={{ flex: 'none' }} type={'secondary'}>
            {space.itemCount > 0
              ? t('docs.library.agentSpaces.items', { count: space.itemCount })
              : t('docs.library.agentSpaces.noItems')}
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
        </div>
      </div>
    </button>
  );
});

AgentSpaceCard.displayName = 'AgentSpaceCard';

export default AgentSpaceCard;
