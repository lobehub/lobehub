import { type ChatImageItem } from '@lobechat/types';
import { Button, Flexbox, Text } from '@lobehub/ui';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { useChatStore } from '@/store/chat';

import { shouldShowPendingUploadStatus } from './pendingUploadStatus';

interface PendingUploadActionsProps {
  /** The message's images, which each show their own upload progress. */
  imageList?: ChatImageItem[];
  messageId: string;
}

/**
 * Status and actions of a message sent while its attachments were still uploading. A failed
 * upload (or send) leaves it to retry or discard. While uploading, images show their progress on
 * themselves, so this appears only for attachments that cannot (e.g. documents). Voice messages
 * show the same state in their player instead.
 */
const PendingUploadActions = memo<PendingUploadActionsProps>(({ imageList, messageId }) => {
  const { t } = useTranslation('chat');
  const [uploadState, cancel, retry] = useChatStore((s) => [
    s.voiceMessageUploadMap[messageId],
    s.cancelVoiceMessage,
    s.retryVoiceMessage,
  ]);

  if (!uploadState || !shouldShowPendingUploadStatus(uploadState, imageList)) return null;

  const failed = uploadState.status === 'failed';

  return (
    <Flexbox horizontal align={'center'} gap={8} justify={'flex-end'} wrap={'wrap'}>
      <Text fontSize={12} type={failed ? 'danger' : 'secondary'}>
        {failed
          ? t(
              uploadState.error === 'upload'
                ? 'pendingUpload.status.uploadFailed'
                : 'pendingUpload.status.sendFailed',
            )
          : t('pendingUpload.status.uploading', { progress: uploadState.progress })}
      </Text>
      {failed && (
        <Button size={'small'} onClick={() => retry(messageId)}>
          {t('pendingUpload.retry')}
        </Button>
      )}
      <Button size={'small'} type={'text'} onClick={() => void cancel(messageId)}>
        {t(failed ? 'pendingUpload.discard' : 'pendingUpload.cancel')}
      </Button>
    </Flexbox>
  );
});

export default PendingUploadActions;
