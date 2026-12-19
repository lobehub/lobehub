import { Button } from '@lobehub/ui';
import { Play } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { useAnalytics } from '@/libs/analytics/client';

import { type VideoSeek } from './videoTimestamp';

interface VideoTimestampButtonProps {
  cue: VideoSeek & { label: string };
  onSeek: (startTime: number) => void;
  source: 'answer' | 'citation' | 'library';
}

const VideoTimestampButton = ({ cue, onSeek, source }: VideoTimestampButtonProps) => {
  const { analytics } = useAnalytics();
  const { t } = useTranslation('file');
  return (
    <Button
      aria-label={t('preview.playAt', { time: cue.label })}
      icon={Play}
      size={'small'}
      variant={'secondary'}
      onClick={(event) => {
        event.stopPropagation();
        onSeek(cue.startTime);
        analytics?.track({
          name: 'video_timestamp_click',
          properties: { source, spm: 'video.timestamp.' + source + '.clicked' },
        });
      }}
    >
      {cue.label}
    </Button>
  );
};

export default VideoTimestampButton;
