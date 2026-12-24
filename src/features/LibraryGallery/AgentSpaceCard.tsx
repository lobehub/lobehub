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
import AgentCover from '@/features/AgentViewAll/AgentCover';
import { useAgentCoverColor } from '@/features/AgentViewAll/useAgentCoverColor';
import { useDensity } from '@/styles/density';
import type { AgentKnowledgeSpaceItem } from '@/types/knowledgeBase';

import { libraryCardStyles } from './LibraryCard';

const COVER_HEIGHT = 72;

/**
 * Brought to one strength first: picked backgrounds are near-white while generated
 * characters are vivid, and a page of cards needs all of its bands equally quiet.
 */
const quiet = (color: string) =>
  `color-mix(in oklab, oklch(from ${color} 0.7 min(0.15, calc(c * 6)) h) 45%, ${cssVar.colorBgContainer})`;

const styles = stylex.create({
  description: {
    overflow: 'hidden',
    fontSize: '12px',
    lineHeight: '18px',
    color: cssVar.colorTextSecondary,
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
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
