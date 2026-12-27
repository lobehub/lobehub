'use client';

import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { useClientDataSWR } from '@/libs/swr';
import { artboardService } from '@/services/artboard';

import { StaticBoardProvider, useBoard } from '../BoardContext';
import { ReadonlyCapabilities } from '../Canvas/ReadonlyCapabilities';
import { EmptyThumb, Thumb, thumbStyles } from '../Verify/Thumb';

const MAX_THUMBS = 4;

const styles = stylex.create({
  grid: {
    display: 'grid',
    gap: 8,
    gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
  },
  loading: {
    backgroundColor: cssVar.colorFillTertiary,
  },
});

const Frames = () => {
  const { t } = useTranslation('file');
  const { boards } = useBoard();
  const shown = boards.slice(0, MAX_THUMBS);
  if (shown.length === 0) return <EmptyThumb>{t('docs.artboards.detail.previewEmpty')}</EmptyThumb>;
  return (
    <ReadonlyCapabilities>
      <div {...stylex.props(styles.grid)}>
        {shown.map((board) => (
          <Thumb board={board} key={board.id} />
        ))}
      </div>
    </ReadonlyCapabilities>
  );
};

/** The first frames of a board's first page, live-rendered at thumbnail scale. */
const Preview = memo<{ artboardId: string; revision: number }>(({ artboardId, revision }) => {
  const { data, error } = useClientDataSWR(['artboard-preview', artboardId, revision], () =>
    artboardService.get(artboardId),
  );
  if (error) return null;
  if (!data) return <div aria-busy {...stylex.props(thumbStyles.box, styles.loading)} />;
  return (
    <StaticBoardProvider artboard={data.artboard} fileBaseUrl={data.fileBaseUrl}>
      <Frames />
    </StaticBoardProvider>
  );
});

Preview.displayName = 'ArtboardPreview';

export default Preview;
