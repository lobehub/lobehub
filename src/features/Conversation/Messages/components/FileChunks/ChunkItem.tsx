import { type ChatFileChunk } from '@lobechat/types';
import { isTranscriptVideo } from '@lobechat/utils/isChunkingUnsupported';
import { Center, Flexbox, Text, Tooltip } from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import { memo } from 'react';

import FileIcon from '@/components/FileIcon';
import { ICON_SIZE } from '@/const/iconSize';
import { readVideoTimestamp } from '@/features/FileViewer/videoTimestamp';
import { VideoTimestampButton } from '@/features/FileViewer/VideoTimestampButton';
import { useIsDark } from '@/hooks/useIsDark';

import { useOpenConversationFilePreview } from '../../../hooks/useOpenConversationFilePreview';
import { styles } from './style';

export interface ChunkItemProps extends ChatFileChunk {
  index: number;
}

const ChunkItem = memo<ChunkItemProps>(
  ({ id, fileId, similarity, text, filename, fileType, startTime }) => {
    const isDarkMode = useIsDark();
    const openFilePreview = useOpenConversationFilePreview();
    const cue = isTranscriptVideo(fileType)
      ? readVideoTimestamp(text, startTime ?? undefined)
      : undefined;
    const citation = { chunkId: id, chunkText: text, fileId };

    return (
      <Flexbox
        horizontal
        align={'center'}
        gap={4}
        key={id}
        className={
          stylex.props(styles.container, isDarkMode ? styles.containerDark : styles.containerLight)
            .className
        }
        onClick={(e) => {
          e.stopPropagation();
          openFilePreview(citation);
        }}
      >
        <FileIcon fileName={filename} fileType={fileType} size={ICON_SIZE.sm} variant={'raw'} />
        <Flexbox horizontal gap={12} justify={'space-between'} style={{ maxWidth: 200 }}>
          <Text ellipsis>{filename}</Text>
          {similarity && (
            <Tooltip title={similarity}>
              <Center className={stylex.props(styles.badge).className}>
                {similarity.toFixed(1)}
              </Center>
            </Tooltip>
          )}
        </Flexbox>
        {cue && (
          <VideoTimestampButton
            cue={cue}
            source={'citation'}
            onSeek={(startTime) => openFilePreview({ ...citation, videoSeek: { startTime } })}
          />
        )}
      </Flexbox>
    );
  },
);

export default ChunkItem;
