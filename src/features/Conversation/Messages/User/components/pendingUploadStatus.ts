import { type ChatImageItem } from '@lobechat/types';

import { type VoiceMessageUploadState } from '@/store/chat/slices/voiceMessage/initialState';

/**
 * What the action row marks for a pending message. Images draw their own upload progress and
 * failure, so the row only marks what no image shows: another attachment uploading, or a
 * failure without a failed image (a document, or the send itself).
 */
export const getPendingUploadIndicator = (
  { items = {}, status }: VoiceMessageUploadState,
  imageList: Pick<ChatImageItem, 'id'>[] = [],
): 'failed' | 'uploading' | undefined => {
  const imageIds = new Set(imageList.map((image) => image.id));
  const entries = Object.entries(items);

  if (status === 'failed') {
    const shownOnImage = entries.some(([id, item]) => item.status === 'failed' && imageIds.has(id));
    return shownOnImage ? undefined : 'failed';
  }

  if (status !== 'uploading') return;

  return entries.some(([id, item]) => item.status === 'uploading' && !imageIds.has(id))
    ? 'uploading'
    : undefined;
};
