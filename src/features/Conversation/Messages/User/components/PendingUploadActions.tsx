import { type ChatImageItem } from '@lobechat/types';
import { ActionIconGroup, Flexbox, Icon, Progress, Tooltip } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { CircleAlert, RotateCcw, Trash, X } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { ICON_SIZE } from '@/const/iconSize';
import { useChatStore } from '@/store/chat';

import { revealStyles } from '../../../ChatItem/revealStyles';
import { getPendingUploadIndicator } from './pendingUploadStatus';

/** Height of the action bar a sent message has in the same place. */
const ACTION_ROW_HEIGHT = 28;

interface PendingUploadActionsProps {
  imageList?: ChatImageItem[];
  messageId: string;
}

/**
 * Actions of a message sent while its attachments were still uploading: cancel while they
 * upload, retry or discard once something failed. They take the place the message's action bar
 * has after it is sent, so no state changes the height of the bubble or of the row. Voice
 * messages show the same actions in their player instead.
 */
const PendingUploadActions = memo<PendingUploadActionsProps>(({ imageList, messageId }) => {
  const { t } = useTranslation('chat');
  const [uploadState, cancel, retry] = useChatStore((s) => [
    s.voiceMessageUploadMap[messageId],
    s.cancelVoiceMessage,
    s.retryVoiceMessage,
  ]);

  if (uploadState?.kind !== 'attachments') return null;

  const indicator = getPendingUploadIndicator(uploadState, imageList);
  const failedLabel = t(
    uploadState.error === 'upload'
      ? 'pendingUpload.status.uploadFailed'
      : 'pendingUpload.status.sendFailed',
  );
  const uploadingLabel = t('pendingUpload.status.uploading', { progress: uploadState.progress });

  // Keep space for the error indicator and both recovery actions next to inline time.
  return (
    <Flexbox
      horizontal
      align={'center'}
      gap={4}
      height={ACTION_ROW_HEIGHT}
      justify={'flex-end'}
      width={72}
    >
      {indicator === 'failed' && (
        <Tooltip title={failedLabel}>
          <Icon
            aria-label={failedLabel}
            color={cssVar.colorError}
            icon={CircleAlert}
            role={'img'}
            size={ICON_SIZE.md}
          />
        </Tooltip>
      )}
      {uploadState.status === 'uploading' && (
        <div {...stylex.props(revealStyles.menubar)}>
          <ActionIconGroup
            items={[{ icon: X, key: 'cancel', label: t('pendingUpload.cancel') }]}
            onActionClick={() => void cancel(messageId)}
          />
        </div>
      )}
      {indicator === 'uploading' && (
        <Tooltip title={uploadingLabel}>
          <Progress
            aria-label={uploadingLabel}
            percent={uploadState.progress}
            showInfo={false}
            size={16}
            type={'circle'}
          />
        </Tooltip>
      )}
      {uploadState.status === 'failed' && (
        <ActionIconGroup
          items={[
            { icon: RotateCcw, key: 'retry', label: t('pendingUpload.retry') },
            { icon: Trash, key: 'discard', label: t('pendingUpload.discard') },
          ]}
          onActionClick={({ key }) => {
            if (key === 'retry') retry(messageId);
            else void cancel(messageId);
          }}
        />
      )}
    </Flexbox>
  );
});

export default PendingUploadActions;
