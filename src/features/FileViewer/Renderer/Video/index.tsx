'use client';

import { Center, createStaticStyles } from '@lobehub/ui';
import { memo, type ReactEventHandler } from 'react';

import { type VideoSeek } from '../../videoTimestamp';
import { useVideoSeek, type VideoResume } from './useVideoSeek';

const styles = createStaticStyles(({ css, cssVar }) => ({
  container: css`
    padding: ${cssVar.paddingSM};
    border-radius: ${cssVar.borderRadiusLG};
    background: ${cssVar.colorBgContainer};
  `,
  video: css`
    max-width: 100%;
    max-height: 100%;
    border-radius: ${cssVar.borderRadius};

    object-fit: contain;
    box-shadow: ${cssVar.boxShadowTertiary};

    &::-webkit-media-controls-panel {
      background: linear-gradient(to bottom, transparent 0%, rgb(0 0 0 / 30%) 100%);
    }

    &:focus {
      outline: 2px solid ${cssVar.colorPrimary};
      outline-offset: 2px;
    }
  `,
}));

interface VideoViewerProps {
  fileId: string;
  onMediaError?: ReactEventHandler<HTMLVideoElement>;
  resume?: VideoResume;
  seek?: VideoSeek;
  url: string | null;
}

const VideoViewer = memo<VideoViewerProps>(({ fileId, seek, url, onMediaError, resume }) => {
  const ref = useVideoSeek(fileId, url, seek, resume);
  if (!url) return null;

  return (
    <Center className={styles.container} height={'100%'} width={'100%'}>
      <video
        controls
        className={styles.video}
        height={'100%'}
        ref={ref}
        src={url}
        width={'100%'}
        onError={onMediaError}
      />
    </Center>
  );
});

export default VideoViewer;
