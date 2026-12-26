import isEqual from 'fast-deep-equal';

import { VideoTimestampButton } from '@/features/FileViewer/VideoTimestampButton';

import { useOpenConversationFilePreview } from '../../../hooks/useOpenConversationFilePreview';
import { dataSelectors, useConversationStore } from '../../../store';
import type { MarkdownElement, MarkdownElementProps } from '../type';
import { findVideoCitation, rehypeVideoTimestamp, VIDEO_TIMESTAMP_TAG } from './rehypePlugin';

const VideoTimestamp = ({ children, id, node }: MarkdownElementProps<{ label: string }>) => {
  const label = node.properties.label;
  const open = useOpenConversationFilePreview();
  const citation = useConversationStore(
    (s) =>
      findVideoCitation(
        label,
        id,
        (messageId) => dataSelectors.getDbMessageById(messageId)(s),
        (callId) => dataSelectors.getDbMessageByToolCallId(callId)(s),
      ),
    isEqual,
  );
  if (!citation) return children;
  const { fileId, chunkId, startTime } = citation;
  return (
    <VideoTimestampButton
      cue={{ label, startTime }}
      source={'answer'}
      onSeek={() => open({ chunkId, fileId, videoSeek: { startTime } })}
    />
  );
};

export const videoTimestampPlugin = {
  Component: VideoTimestamp,
  rehypePlugin: rehypeVideoTimestamp,
  scope: 'assistant',
  tag: VIDEO_TIMESTAMP_TAG,
} satisfies MarkdownElement;
