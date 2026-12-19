import { Center, Spin, Text } from '@lobehub/ui';
import { useTranslation } from 'react-i18next';

import AsyncError from '@/components/AsyncError';

import { type VideoSeek } from '../../videoTimestamp';
import CodeViewer from '../Code';
import VideoViewer from './index';
import { useVideoPreview } from './useVideoPreview';

interface TransportStreamProps {
  fileId: string;
  fileName: string;
  seek?: VideoSeek;
  url: string | null;
}

const TransportStream = ({ fileId, fileName, seek, url }: TransportStreamProps) => {
  const { t } = useTranslation('file');
  const preview = useVideoPreview(fileId, seek);
  if (preview.isLoading || preview.pending)
    return (
      <Center gap={8} height={'100%'} role={'status'}>
        <Spin />
        {preview.pending && <Text type={'secondary'}>{t('preview.preparingVideo')}</Text>}
      </Center>
    );
  if (preview.failed)
    return (
      <AsyncError
        error={preview.error}
        retrying={preview.isFetching}
        title={preview.error ? undefined : t('preview.videoUnavailable')}
        variant={'block'}
        onRetry={preview.retry}
      />
    );
  if (!preview.url) return <CodeViewer fileId={fileId} fileName={fileName} url={url} />;
  return (
    <VideoViewer
      fileId={fileId}
      key={preview.url}
      resume={preview.resume}
      seek={seek}
      url={preview.url}
      onMediaError={({ currentTarget }) => void preview.renew(currentTarget)}
    />
  );
};

export default TransportStream;
