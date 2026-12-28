import { Flexbox, Icon, Markdown, Tabs } from '@lobehub/ui';
import { BoltIcon, FileIcon } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import AsyncError from '@/components/AsyncError';
import FileNotFound from '@/features/FileNotFound';
import FileViewer from '@/features/FileViewer';
import FileLoading from '@/features/FileViewer/FileLoading';
import ImageEditTools from '@/features/FileViewer/ImageEditTools';
import { normalizeAsyncError } from '@/libs/swr/normalizeError';
import { useChatStore } from '@/store/chat';
import { chatPortalSelectors } from '@/store/chat/selectors';

import { usePreviewFileItem } from '../usePreviewFileItem';

enum FilePreviewTab {
  Chunk = 'chunk',
  File = 'file',
}

const NO_TOPIC_KEY = '__no_topic__';

const getDefaultTab = (chunkText?: string) =>
  chunkText ? FilePreviewTab.Chunk : FilePreviewTab.File;

const FilePreview = () => {
  const file = useChatStore(chatPortalSelectors.currentFile);
  const { chunkText, videoSeek } = file ?? {};
  const activeTopicId = useChatStore((s) => s.activeTopicId);
  const { t } = useTranslation('portal');

  const topicKey = activeTopicId ?? NO_TOPIC_KEY;
  const [selection, setSelection] = useState<{
    file: typeof file;
    tab: FilePreviewTab;
    topicKey: string;
  }>();
  const initialTab = videoSeek ? FilePreviewTab.File : getDefaultTab(chunkText);
  const tab =
    selection && selection.topicKey === topicKey && selection.file === file
      ? selection.tab
      : initialTab;
  const { data, Editor, error, fromSource, isLoading, Loading, mutate } = usePreviewFileItem();

  if (isLoading)
    return Loading ? (
      <Loading />
    ) : (
      // The insets of the viewer below, so the drawing stays put when it takes over.
      <Flexbox height={'100%'} paddingBlock={'8px 12px'} paddingInline={4}>
        <FileLoading fileName={data?.name ?? file?.name} fileType={data?.fileType} />
      </Flexbox>
    );
  // The backend answers a deleted / access-revoked file with 404 (and a
  // resolved-nothing on some list paths) — both are terminal, not retryable.
  // Other failures offer Reload.
  if (error && normalizeAsyncError(error).status !== 404) {
    return <AsyncError error={error} variant={'page'} onRetry={() => void mutate?.()} />;
  }
  if (error || !data) return <FileNotFound />;

  const showChunk = tab === FilePreviewTab.Chunk && !!chunkText;
  const viewer = (
    // Image editing and chunk highlights act on the viewer's own library file.
    <FileViewer
      {...data}
      imageTools={fromSource ? undefined : <ImageEditTools />}
      showChunkHighlights={!fromSource}
      videoSeek={videoSeek}
    />
  );
  // An editor has its own toolbar and scrolling, so it takes the whole panel.
  if (Editor && !chunkText) return <Editor fallback={viewer} />;

  return (
    <Flexbox
      height={'100%'}
      paddingBlock={'0 4px'}
      paddingInline={4}
      style={{ borderRadius: 4, overflow: 'hidden' }}
    >
      {chunkText && (
        <Tabs
          activeKey={tab}
          items={[
            {
              icon: <Icon icon={BoltIcon} />,
              key: FilePreviewTab.Chunk,
              label: t('FilePreview.tabs.chunk'),
            },
            {
              icon: <Icon icon={FileIcon} />,
              key: FilePreviewTab.File,
              label: t('FilePreview.tabs.file'),
            },
          ]}
          styles={{
            list: { display: 'flex', width: '100%' },
            tab: { flex: 1 },
          }}
          onChange={(key) => setSelection({ file, tab: key as FilePreviewTab, topicKey })}
        />
      )}

      {showChunk ? (
        <Markdown style={{ overflow: 'scroll', paddingInline: 8 }}>{chunkText}</Markdown>
      ) : (
        <Flexbox flex={1} paddingBlock={8} style={{ overflow: 'scroll' }}>
          {viewer}
        </Flexbox>
      )}
    </Flexbox>
  );
};

export default FilePreview;
