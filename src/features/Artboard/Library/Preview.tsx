'use client';

import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { memo, useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import { useClientDataSWR } from '@/libs/swr';
import { artboardService } from '@/services/artboard';

import { StaticBoardProvider, useBoard } from '../BoardContext';
import BoardFrame from '../Canvas/BoardFrame';
import { boardFileUrl } from '../model';
import { EmptyThumb, Thumb, thumbStyles } from '../Verify/Thumb';
import { type BoardCapabilities, BoardCapabilitiesProvider } from '../Viewport/capabilities';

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
  const { boards, fileBaseUrl } = useBoard();
  // Read-only: the preview draws the frames and offers no picks.
  const capabilities = useMemo<BoardCapabilities>(
    () => ({
      renderCanvas: (item) => {
        const src = boardFileUrl({ fileBaseUrl }, item);
        return src ? <BoardFrame src={src} title={item.title} /> : null;
      },
    }),
    [fileBaseUrl],
  );
  const shown = boards.slice(0, MAX_THUMBS);
  if (shown.length === 0) return <EmptyThumb>{t('docs.artboards.detail.previewEmpty')}</EmptyThumb>;
  return (
    <BoardCapabilitiesProvider value={capabilities}>
      <div {...stylex.props(styles.grid)}>
        {shown.map((board) => (
          <Thumb board={board} key={board.id} />
        ))}
      </div>
    </BoardCapabilitiesProvider>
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
