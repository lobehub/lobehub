import { type ChatImageItem } from '@lobechat/types';
import { PreviewGroup } from '@lobehub/ui';
import { memo, useMemo } from 'react';

import GalleyGrid from '@/components/GalleyGrid';
import ImageItem from '@/components/ImageItem';
import { useChatStore } from '@/store/chat';
import { getLocalImagePreview } from '@/utils/localImagePreview';

import { downloadPreviewImage } from '../../components/downloadPreviewImage';

interface FileListProps {
  /** `onError` fires when that picture fails to load. */
  items: (ChatImageItem & { onError?: () => void })[];
  /** The message the images belong to; shows its upload state while it is still being sent. */
  messageId?: string;
}

const ImageFileListViewer = memo<FileListProps>(({ items, messageId }) => {
  const uploadState = useChatStore((s) =>
    messageId ? s.voiceMessageUploadMap[messageId] : undefined,
  );

  // Images this tab just uploaded show from their local copy, so a sent message does not
  // wait for its images to download.
  const { shown, preview } = useMemo(() => {
    const uploadedUrls = new Map<string, string>();
    const shown = items.map((item) => {
      const local = getLocalImagePreview(item.id);
      if (!local) return item;
      uploadedUrls.set(local, item.url);
      return { ...item, url: local };
    });
    // Downloads still go through the uploaded file, which carries its stored name.
    const onDownload = (source: string) => downloadPreviewImage(uploadedUrls.get(source) ?? source);
    return { preview: { onDownload }, shown };
  }, [items]);

  // While the message's images upload, each shows its own progress (or failure).
  const withUploadState = useMemo(() => {
    if (uploadState?.status !== 'uploading' && uploadState?.status !== 'failed') return shown;

    return shown.map((item) => {
      const state = uploadState.items?.[item.id];
      if (!state || state.status === 'done') return item;
      if (state.status === 'failed') return { ...item, uploadFailed: true };
      return uploadState.status === 'uploading'
        ? { ...item, uploadProgress: state.progress }
        : item;
    });
  }, [shown, uploadState]);

  return (
    <PreviewGroup preview={preview}>
      <GalleyGrid items={withUploadState} renderItem={ImageItem} />
    </PreviewGroup>
  );
});

export default ImageFileListViewer;
