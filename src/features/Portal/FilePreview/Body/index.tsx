import { Flexbox, Icon, Markdown, Tabs } from '@lobehub/ui';
import { BoltIcon, FileIcon } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import AsyncError from '@/components/AsyncError';
import FileNotFound from '@/features/FileNotFound';
import FileViewer from '@/features/FileViewer';
import FileLoading from '@/features/FileViewer/FileLoading';
import ImageEditTools from '@/features/FileViewer/ImageEditTools';
import type { HtmlPublishRenderProps } from '@/features/FileViewer/Renderer/HTML';
import {
  PublishHtmlArtifactLiveBar,
  PublishHtmlArtifactProvider,
  PublishHtmlArtifactTrigger,
} from '@/features/Portal/LocalFile/PublishHtmlArtifactButton';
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
  const previewFileId = useChatStore(chatPortalSelectors.previewFileId);
  const previewFileName = useChatStore(chatPortalSelectors.previewFileName);
  const previewFilePath = useChatStore(chatPortalSelectors.previewFilePath);
  const previewFileSandboxTopicId = useChatStore(chatPortalSelectors.previewFileSandboxTopicId);
  const chunkText = useChatStore(chatPortalSelectors.chunkText);
  const activeTopicId = useChatStore((s) => s.activeTopicId);
  const { t } = useTranslation('portal');

  const topicKey = activeTopicId ?? NO_TOPIC_KEY;
  const [tabByTopic, setTabByTopic] = useState<Record<string, FilePreviewTab>>({});
  const tab = tabByTopic[topicKey] ?? getDefaultTab(chunkText);
  const { data, Editor, error, fromSource, isLoading, Loading, mutate } = usePreviewFileItem();

  useEffect(() => {
    setTabByTopic((prev) => ({ ...prev, [topicKey]: getDefaultTab(chunkText) }));
  }, [chunkText, previewFileId, topicKey]);

  const canPublishHtml = !fromSource && Boolean(previewFilePath && previewFileSandboxTopicId);
  const renderHtmlPublish = useMemo(
    () =>
      canPublishHtml
        ? ({ children, content }: HtmlPublishRenderProps) => (
            <PublishHtmlArtifactProvider
              content={content}
              filePath={previewFilePath!}
              sandboxTopicId={previewFileSandboxTopicId!}
              topicId={activeTopicId}
              workingDirectory={''}
            >
              {children({
                liveBar: <PublishHtmlArtifactLiveBar />,
                trigger: <PublishHtmlArtifactTrigger />,
              })}
            </PublishHtmlArtifactProvider>
          )
        : undefined,
    [activeTopicId, canPublishHtml, previewFilePath, previewFileSandboxTopicId],
  );

  if (isLoading)
    return Loading ? (
      <Loading />
    ) : (
      // The insets of the viewer below, so the drawing stays put when it takes over.
      <Flexbox height={'100%'} paddingBlock={'8px 12px'} paddingInline={4}>
        <FileLoading fileName={data?.name ?? previewFileName} fileType={data?.fileType} />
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
      renderHtmlPublish={renderHtmlPublish}
      showChunkHighlights={!fromSource}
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
