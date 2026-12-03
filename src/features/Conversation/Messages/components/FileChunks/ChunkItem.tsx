import { type ChatFileChunk } from '@lobechat/types';
import { Center, Flexbox, Text, Tooltip } from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import { memo } from 'react';

import FileIcon from '@/components/FileIcon';
import { ICON_SIZE } from '@/const/iconSize';
import { useIsDark } from '@/hooks/useIsDark';

import { useOpenConversationFilePreview } from '../../../hooks/useOpenConversationFilePreview';
import { styles } from './style';

export interface ChunkItemProps extends ChatFileChunk {
  index: number;
}

const ChunkItem = memo<ChunkItemProps>(({ id, fileId, similarity, text, filename, fileType }) => {
  const isDarkMode = useIsDark();
  const openFilePreview = useOpenConversationFilePreview();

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
        openFilePreview({ chunkId: id, chunkText: text, fileId });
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
    </Flexbox>
  );
});

export default ChunkItem;
