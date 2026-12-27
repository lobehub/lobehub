import { isTranscriptVideo } from '@lobechat/utils/isChunkingUnsupported';
import { cssVar, Drawer, Flexbox } from '@lobehub/ui';
import { memo, useCallback, useState } from 'react';

import dynamic from '@/libs/next/dynamic';
import { useFileStore } from '@/store/file';

import Content from './Content';
import { VideoSeekContext } from './TimestampedText';
import { useChunkFile } from './useChunkFile';

const FileViewer = dynamic(() => import('@/features/FileViewer'), { ssr: false });

/**
 * Showing the chunk info of a file
 */
const ChunkDrawer = memo(() => {
  const [fileId, open, closeChunkDrawer] = useFileStore((s) => [
    s.chunkDetailId,
    !!s.chunkDetailId,
    s.closeChunkDrawer,
  ]);
  const file = useChunkFile(fileId);

  const [seek, setSeek] = useState<{ fileId: string; startTime: number }>();
  const onSeek = useCallback(
    (startTime: number) => {
      if (fileId) setSeek({ fileId, startTime });
    },
    [fileId],
  );
  const isVideo = isTranscriptVideo(file?.fileType);

  return (
    <Drawer
      open={open}
      title={file?.name}
      width={isVideo ? 980 : 736}
      styles={{
        bodyContent: { height: '100%', padding: 0 },
      }}
      onClose={() => {
        setSeek(undefined);
        closeChunkDrawer();
      }}
    >
      <Flexbox horizontal height={'100%'} style={{ overflow: 'hidden' }}>
        {file && (
          <Flexbox flex={2} style={{ overflow: 'scroll' }}>
            <FileViewer
              {...file}
              id={file.fileId ?? file.id}
              videoSeek={seek?.fileId === fileId ? seek : undefined}
            />
          </Flexbox>
        )}
        <Flexbox flex={1} style={{ borderInlineStart: `1px solid ${cssVar.colorSplit}` }}>
          <VideoSeekContext value={isVideo ? onSeek : undefined}>
            <Content />
          </VideoSeekContext>
        </Flexbox>
      </Flexbox>
    </Drawer>
  );
});

export default ChunkDrawer;
