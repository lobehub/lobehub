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

const COVER_HEIGHT = 116;

const styles = stylex.create({
  // The agent's own color, brought to one strength first: picked backgrounds are
  // near-white while generated characters are vivid, and both have to read as a
  // calm tint on the card in either theme.
  cover: (color: string) => ({
    backgroundColor: `color-mix(in oklab, oklch(from ${color} 0.72 min(0.14, calc(c * 5)) h) 16%, ${cssVar.colorBgContainer})`,
  }),
  coverFrame: {
    overflow: 'hidden',
    flex: 'none',
    width: '100%',
    height: COVER_HEIGHT,
    paddingBlockStart: '16px',
    paddingBlockEnd: '12px',
    paddingInline: '16px',
    backgroundColor: cssVar.colorFillTertiary,
    backgroundPosition: 'center',
    backgroundSize: 'cover',
  },
  description: {
    overflow: 'hidden',
    fontSize: '12px',
    lineHeight: '18px',
    color: cssVar.colorTextSecondary,
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  // More than one item: a second sheet shows behind the top edge.
  pile: {
    '::before': {
      position: 'absolute',
      insetBlockStart: '-6px',
      insetInline: '10px',
      height: '6px',
      borderStartStartRadius: cssVar.borderRadiusSM,
      borderStartEndRadius: cssVar.borderRadiusSM,
      backgroundColor: cssVar.colorBgContainer,
      content: '""',
      opacity: 0.6,
    },
  },
  sheet: {
    position: 'relative',
    display: 'flex',
    flexDirection: 'column',
    gap: '4px',
    height: '100%',
    paddingBlock: '8px',
    paddingInline: '12px',
    borderRadius: cssVar.borderRadius,
    backgroundColor: cssVar.colorBgContainer,
    boxShadow: cssVar.boxShadowTertiary,
  },
  sheetTitle: {
    overflow: 'hidden',
    flex: 'none',
    fontSize: '12px',
    lineHeight: '20px',
    color: { 'default': cssVar.colorTextTertiary, ':first-child': cssVar.colorText },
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

/** An agent's library: the latest pages in it, then whose it is and how much it holds. */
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
  const cover = stylex.props(styles.coverFrame, coverColor ? styles.cover(coverColor) : null);

  return (
    <button
      aria-busy={opening}
      type={'button'}
      {...stylex.props(libraryCardStyles.card)}
      onClick={() => onOpen(space)}
    >
      <div
        className={cover.className}
        style={{
          ...cover.style,
          ...(coverImage && { backgroundImage: `url(${JSON.stringify(coverImage)})` }),
        }}
      >
        <div {...stylex.props(styles.sheet, space.itemCount > 1 && styles.pile)}>
          {space.recentTitles.map((title, index) => (
            <span key={index} {...stylex.props(styles.sheetTitle)}>
              {title}
            </span>
          ))}
        </div>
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
