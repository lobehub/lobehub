'use client';

import { ActionIcon, createModal, cssVar, Divider, Flexbox, Skeleton, useTheme } from '@lobehub/ui';
import { t as i18nT } from 'i18next';
import { ArrowLeftIcon, DownloadIcon, InfoIcon } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import ShareButton from '@/business/client/features/FileShare/ShareButton';
import FileViewerSkeleton from '@/components/Skeleton/FileViewer';
import CloseOnNavigate from '@/features/AgentWebhook/CloseOnNavigate';
import NavHeader from '@/features/NavHeader';
import { PageAgentProvider } from '@/features/PageEditor/PageAgentProvider';
import FileUsageSection from '@/features/ResourceManager/components/FileUsage/FileUsageSection';
import FileDetailComponent from '@/features/ResourceManager/FileDetail';
import { useResourceManagerStore } from '@/features/ResourceManager/store';
import { fileManagerSelectors, useFileStore } from '@/store/file';
import { useDensityTokens, useHeaderActionSize } from '@/styles/density';
import { downloadFile } from '@/utils/client/downloadFile';
import { isMobileSurface } from '@/utils/mobileSurface';

import FileContent from './FileContent';

interface FileEditorProps {
  onBack?: () => void;
}

const FileDetailSkeleton = () => (
  <Flexbox gap={16}>
    <Skeleton.Text rows={5} width={['80%', '60%', '40%', '70%', '70%']} />
    <Skeleton.Text rows={2} width={['50%', '60%']} />
  </Flexbox>
);

const FileDetailModalContent = memo(() => {
  const currentViewItemId = useResourceManagerStore((s) => s.currentViewItemId);
  const fromStore = useFileStore(fileManagerSelectors.getFileById(currentViewItemId));
  const useFetchKnowledgeItem = useFileStore((s) => s.useFetchKnowledgeItem);
  const { data: fromQuery } = useFetchKnowledgeItem(!fromStore ? currentViewItemId : undefined);
  const fileDetail = fromStore ?? fromQuery;
  return (
    <Flexbox style={{ minHeight: 260 }}>
      {fileDetail ? (
        <>
          {/* A link here leaves the modal open over the place it opens; close it. */}
          <CloseOnNavigate>
            <FileUsageSection fileId={fileDetail.fileId ?? fileDetail.id} />
          </CloseOnNavigate>
          <Divider style={{ marginBlock: 24 }} />
          <FileDetailComponent {...fileDetail} showDownloadButton={false} showTitle={false} />
        </>
      ) : (
        <FileDetailSkeleton />
      )}
    </Flexbox>
  );
});

FileDetailModalContent.displayName = 'FileDetailModalContent';

const openFileDetailModal = () =>
  createModal({
    content: <FileDetailModalContent />,
    footer: null,
    maskClosable: true,
    title: i18nT('detail.basic.title', { ns: 'file' }),
    width: 400,
  });

const FileEditorCanvas = memo<FileEditorProps>(({ onBack }) => {
  const { t } = useTranslation(['common', 'file']);
  const theme = useTheme();
  const { controlHeight, fontSize } = useDensityTokens();
  const headerActionSize = useHeaderActionSize(true);

  const currentViewItemId = useResourceManagerStore((s) => s.currentViewItemId);

  const fromStore = useFileStore(fileManagerSelectors.getFileById(currentViewItemId));
  const useFetchKnowledgeItem = useFileStore((s) => s.useFetchKnowledgeItem);
  const { data: fromFetch } = useFetchKnowledgeItem(!fromStore ? currentViewItemId : undefined);
  const fileDetail = fromStore ?? fromFetch;

  return (
    <Flexbox horizontal height={'100%'} style={{ minHeight: 0 }} width={'100%'}>
      <Flexbox flex={1} height={'100%'} style={{ minHeight: 0 }}>
        <NavHeader
          // The page's own back leads to its list; mobile drops the shell's
          // history back so there is one.
          showTogglePanelButton={!isMobileSurface()}
          left={
            <Flexbox
              horizontal
              align={'center'}
              gap={12}
              style={{ minHeight: controlHeight, minWidth: 0, overflow: 'hidden' }}
            >
              <ActionIcon
                icon={ArrowLeftIcon}
                size={headerActionSize}
                title={t('back')}
                onClick={onBack}
              />
              <span
                title={fileDetail?.name}
                style={{
                  color: theme.colorText,
                  fontSize,
                  fontWeight: 500,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {fileDetail?.name}
              </span>
            </Flexbox>
          }
          right={
            <Flexbox horizontal gap={8}>
              {fileDetail && <ShareButton fileId={fileDetail.fileId ?? fileDetail.id} />}
              {fileDetail?.url && (
                <ActionIcon
                  icon={DownloadIcon}
                  size={headerActionSize}
                  title={t('download', { ns: 'common' })}
                  onClick={() => {
                    if (fileDetail?.url && fileDetail?.name) {
                      downloadFile(fileDetail.url, fileDetail.name);
                    }
                  }}
                />
              )}
              <ActionIcon icon={InfoIcon} size={headerActionSize} onClick={openFileDetailModal} />
            </Flexbox>
          }
          style={{
            borderBottom: `1px solid ${cssVar.colorBorderSecondary}`,
          }}
          styles={{
            left: { flex: 1, minWidth: 0, overflow: 'hidden', padding: 0 },
          }}
        />
        <Flexbox flex={1} style={{ minHeight: 0, overflow: 'hidden' }}>
          <FileContent fileId={currentViewItemId} onClose={onBack} />
        </Flexbox>
      </Flexbox>
    </Flexbox>
  );
});

FileEditorCanvas.displayName = 'FileEditorCanvas';

/**
 * View or Edit a file
 *
 * It's a un-reusable component for business logic only.
 * So we depend on context, not props.
 */
const FileEditor = memo<FileEditorProps>(({ onBack }) => {
  return (
    <PageAgentProvider fallback={<FileViewerSkeleton />}>
      <FileEditorCanvas onBack={onBack} />
    </PageAgentProvider>
  );
});

FileEditor.displayName = 'FileEditor';

export default FileEditor;
