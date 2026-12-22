import { Flexbox, Icon, Markdown, Tabs } from '@lobehub/ui';
import { BoltIcon, FileIcon } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import AsyncError from '@/components/AsyncError';
import Loading from '@/components/Loading/CircleLoading';
import FileNotFound from '@/features/FileNotFound';
import FileViewer from '@/features/FileViewer';
import ImageEditTools from '@/features/FileViewer/ImageEditTools';
import SlidesEditor from '@/features/SlidesEditor';
import { useCanEditOnDevice } from '@/features/SlidesEditor/useSlidesDeck';
import { normalizeAsyncError } from '@/libs/swr/normalizeError';
import { useChatStore } from '@/store/chat';
import { chatPortalSelectors } from '@/store/chat/selectors';

import { usePreviewFileItem } from '../usePreviewFileItem';
import { useDeckPortalWidth } from './useDeckPortalWidth';

enum FilePreviewTab {
  Chunk = 'chunk',
  File = 'file',
}

const NO_TOPIC_KEY = '__no_topic__';

const getDefaultTab = (chunkText?: string) =>
  chunkText ? FilePreviewTab.Chunk : FilePreviewTab.File;

const FilePreview = () => {
  const previewFileId = useChatStore(chatPortalSelectors.previewFileId);
  const chunkText = useChatStore(chatPortalSelectors.chunkText);
  const activeTopicId = useChatStore((s) => s.activeTopicId);
  const { t } = useTranslation('portal');

  const topicKey = activeTopicId ?? NO_TOPIC_KEY;
  const [tabByTopic, setTabByTopic] = useState<Record<string, FilePreviewTab>>({});
  const tab = tabByTopic[topicKey] ?? getDefaultTab(chunkText);
  const { data, deckFileId, error, fromSource, isLoading, mutate } = usePreviewFileItem();
  const canEditOnDevice = useCanEditOnDevice();
  // The editor has its own toolbar and scrolling, so it takes the whole panel.
  const showEditor = !!deckFileId && canEditOnDevice && !chunkText;
  useDeckPortalWidth(showEditor);

  useEffect(() => {
    setTabByTopic((prev) => ({ ...prev, [topicKey]: getDefaultTab(chunkText) }));
  }, [chunkText, previewFileId, topicKey]);

  if (isLoading) return <Loading />;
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
    />
  );
  if (showEditor) {
    return <SlidesEditor fallback={viewer} fileId={deckFileId} />;
  }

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
          onChange={(key) =>
            setTabByTopic((prev) => ({ ...prev, [topicKey]: key as FilePreviewTab }))
          }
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
