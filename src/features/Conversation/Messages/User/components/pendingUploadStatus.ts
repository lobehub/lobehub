import { type ChatImageItem } from '@lobechat/types';

import { type VoiceMessageUploadState } from '@/store/chat/slices/voiceMessage/initialState';

/**
 * Whether a message shows a status line for its pending attachments. Images show their upload
 * progress on themselves, so while uploading only other attachments need the line. A failure
 * always shows it, since it carries retry and discard.
 */
export const shouldShowPendingUploadStatus = (
  uploadState: VoiceMessageUploadState | undefined,
  imageList: Pick<ChatImageItem, 'id'>[] = [],
) => {
  if (uploadState?.kind !== 'attachments' || uploadState.status === 'sending') return false;
  if (uploadState.status === 'failed') return true;

  const imageIds = new Set(imageList.map((image) => image.id));
  return Object.entries(uploadState.items ?? {}).some(
    ([id, item]) => item.status === 'uploading' && !imageIds.has(id),
  );
};
