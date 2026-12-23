'use client';

import type { ArtboardBoardView, WorkSummaryItem } from '@lobechat/types';
import { Flexbox, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { memo, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { StaticBoardProvider } from '@/features/Artboard/BoardContext';
import { ReadonlyCapabilities } from '@/features/Artboard/Canvas/ReadonlyCapabilities';
import { useAgentRunningInTopic } from '@/features/Artboard/data/agentRunning';
import { useArtboard } from '@/features/Artboard/data/useArtboard';
import { useArtboardFeature } from '@/features/Artboard/useArtboardFeature';
import { EmptyThumb, Thumb } from '@/features/Artboard/Verify/Thumb';
import { sx } from '@/styles/sx';

import { summarizeArtboard } from './artboardSummary';

const NARROW = '@container (max-width: 400px)';

const styles = stylex.create({
  // The card is as wide as its thumbnails need, so one screen is not blown up to the full column.
  card: {
    backgroundColor: cssVar.colorBgElevated,
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: cssVar.borderRadiusLG,
    borderStyle: 'solid',
    borderWidth: 1,
    containerType: 'inline-size',
    overflow: 'hidden',
    padding: 8,
    width: '100%',
  },
  cardOne: { maxWidth: 320 },
  cardTwo: { maxWidth: 480 },
  cardThree: { maxWidth: 640 },
  clickable: {
    backgroundColor: {
      ':hover': cssVar.colorFillQuaternary,
      'default': cssVar.colorBgElevated,
    },
    cursor: 'pointer',
  },
  info: {
    paddingBlockEnd: 4,
    paddingBlockStart: 12,
    paddingInline: 4,
  },
  pending: { color: cssVar.colorText },
  ratio: (aspectRatio: number) => ({ aspectRatio }),
  strip: {
    display: 'grid',
    gap: 8,
    gridAutoColumns: 'minmax(0, 1fr)',
    gridAutoFlow: 'column',
  },
  // Three across are too small to read on a phone.
  third: {
    display: { [NARROW]: 'none', default: null },
  },
  thumb: {
    backgroundColor: cssVar.colorFillQuaternary,
    borderRadius: 4,
  },
  title: {
    backgroundColor: 'transparent',
    borderRadius: 4,
    borderWidth: 0,
    color: cssVar.colorText,
    cursor: 'inherit',
    flex: '1',
    fontFamily: 'inherit',
    fontSize: 14,
    fontWeight: 500,
    lineHeight: '22px',
    minWidth: 0,
    // The app's focus ring would cover the line below.
    outlineOffset: -2,
    overflow: 'hidden',
    padding: 0,
    textAlign: 'start',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
});

const WIDTHS = [styles.cardOne, styles.cardTwo, styles.cardThree];

interface BoardThumbProps {
  agentRunning: boolean;
  aspectRatio: number;
  board: ArtboardBoardView;
}

const BoardThumb = ({ agentRunning, aspectRatio, board }: BoardThumbProps) => {
  const { t } = useTranslation('project');
  const xstyle = [styles.thumb, styles.ratio(aspectRatio)];
  if (!board.source?.hash)
    return (
      <EmptyThumb xstyle={xstyle}>
        {agentRunning ? t('artboard.board.generating') : t('artboard.board.sourceMissing')}
      </EmptyThumb>
    );
  return <Thumb board={board} xstyle={xstyle} />;
};

interface ArtboardWorkCardProps {
  actions?: ReactNode;
  className?: string;
  /** Shown when the board cannot be read: the flag is off, it is private, or loading failed. */
  fallback: ReactNode;
  item: WorkSummaryItem;
  onOpen?: () => void;
  title: string;
  usage?: ReactNode;
}

/** An artboard under a reply: its first screens, drawn live, then what is still to be decided. */
const ArtboardWorkCard = memo<ArtboardWorkCardProps>(
  ({ actions, className, fallback, item, onOpen, title, usage }) => {
    const { t } = useTranslation('project');
    const { enabled } = useArtboardFeature();
    const { data, error } = useArtboard(item.resourceId ?? undefined);
    const agentRunning = useAgentRunningInTopic(data?.artboard.topicId ?? null);

    if (!enabled || !item.resourceId || (error && !data)) return fallback;

    const summary = data && summarizeArtboard(data.artboard.content);
    // Nothing drawn yet: an empty strip would say less than the plain card.
    if (summary && summary.shown.length === 0) return fallback;

    return (
      <div
        {...sx(
          styles.card,
          WIDTHS[(summary?.shown.length ?? WIDTHS.length) - 1],
          onOpen && styles.clickable,
          className,
        )}
        aria-busy={!summary}
        aria-label={title}
        role={'group'}
        onClick={onOpen}
      >
        {/* The frames are pictures here: neither Tab nor a screen reader should enter them. */}
        <div inert {...stylex.props(styles.strip)}>
          {summary ? (
            <StaticBoardProvider artboard={data.artboard} fileBaseUrl={data.fileBaseUrl}>
              <ReadonlyCapabilities>
                {summary.shown.map((board, index) => (
                  <div key={board.id} {...stylex.props(index === 2 && styles.third)}>
                    <BoardThumb
                      agentRunning={agentRunning}
                      aspectRatio={summary.aspectRatio}
                      board={board}
                    />
                  </div>
                ))}
              </ReadonlyCapabilities>
            </StaticBoardProvider>
          ) : (
            WIDTHS.map((_, index) => (
              <div key={index} {...stylex.props(index === 2 && styles.third)}>
                <EmptyThumb xstyle={styles.thumb} />
              </div>
            ))
          )}
        </div>
        <Flexbox {...stylex.props(styles.info)}>
          <Flexbox horizontal align={'center'} gap={8}>
            {/* Its click bubbles to the card, which gives the card a keyboard way in. */}
            <button
              disabled={!onOpen}
              title={title}
              type={'button'}
              {...stylex.props(styles.title)}
            >
              {data?.artboard.title || title}
            </button>
            {usage}
            {actions}
          </Flexbox>
          <Text ellipsis fontSize={12} type={'secondary'}>
            {summary
              ? t('artboard.card.boards', { count: summary.boardCount })
              : t('artboard.title')}
            {summary && summary.pendingCount > 0 && (
              <>
                {' · '}
                <span {...stylex.props(styles.pending)}>
                  {t('artboard.card.pending', { count: summary.pendingCount })}
                </span>
              </>
            )}
          </Text>
        </Flexbox>
      </div>
    );
  },
);

ArtboardWorkCard.displayName = 'ArtboardWorkCard';

export default ArtboardWorkCard;
