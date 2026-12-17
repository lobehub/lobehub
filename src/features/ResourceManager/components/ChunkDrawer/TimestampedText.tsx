import { Flexbox } from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import { createContext, use } from 'react';

import { readVideoTimestamp } from '@/features/FileViewer/videoTimestamp';
import VideoTimestampButton from '@/features/FileViewer/VideoTimestampButton';
import type { ChunkMetadata } from '@/types/chunk';

const styles = stylex.create({ text: { overflowWrap: 'anywhere', whiteSpace: 'pre-line' } });

export const VideoSeekContext = createContext<((time: number) => void) | undefined>(undefined);

const TimestampedText = ({
  metadata,
  text,
}: {
  metadata: ChunkMetadata | null;
  text: string | null;
}) => {
  const seek = use(VideoSeekContext);
  const cue = readVideoTimestamp(text, metadata?.startTime);
  if (!seek || !cue) return text;

  return (
    <Flexbox align={'flex-start'} gap={6}>
      <VideoTimestampButton cue={cue} source={'library'} onSeek={seek} />
      <div className={stylex.props(styles.text).className}>{cue.text}</div>
    </Flexbox>
  );
};

export default TimestampedText;
