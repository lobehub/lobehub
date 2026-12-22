import { CUSTOM_DOCUMENT_FILE_TYPE } from '@lobechat/const';
import { Notion } from '@lobehub/icons';
import { Center, FileTypeIcon, Flexbox, Icon, Text, Upload } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { ArrowUpIcon, PlusIcon } from 'lucide-react';
import React, { memo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import NavHeader from '@/features/NavHeader';
import { docsPagePath } from '@/features/ResourceHome/paths';
import useNotionImport from '@/features/ResourceManager/components/Header/hooks/useNotionImport';
import { usePermission } from '@/hooks/usePermission';
import { useFileStore } from '@/store/file';
import { pageActions } from '@/store/page';
import { densityTokens } from '@/styles/density.stylex';
import { DocumentSourceType } from '@/types/document';

const ICON_SIZE = 80;

const styles = stylex.create({
  actionTitle: {
    marginBlockStart: '12px',
    fontSize: densityTokens['--lobe-density-page-title-font-size'],
    color: cssVar.colorTextSecondary,
  },
  card: {
    cursor: 'pointer',
    position: 'relative',
    overflow: 'hidden',
    width: '200px',
    height: '140px',
    borderRadius: cssVar.borderRadiusLG,
    fontWeight: 500,
    textAlign: 'center',
    backgroundColor: { 'default': cssVar.colorFillTertiary, ':hover': cssVar.colorFillSecondary },
    backgroundImage: { 'default': 'none', ':hover': 'none' },
    boxShadow: `0 0 0 1px ${cssVar.colorFillTertiary} inset`,
    transition: 'background 0.3s ease-in-out',
  },
  glow: {
    position: 'absolute',
    insetBlockEnd: '-12px',
    insetInlineEnd: '0',
    width: '48px',
    height: '48px',
    opacity: 0.5,
    filter: 'blur(24px)',
  },
  icon: {
    position: 'absolute',
    zIndex: 1,
    insetBlockEnd: '-24px',
    insetInlineEnd: '8px',
    flex: 'none',
  },
});

interface PageExplorerPlaceholderProps {
  hasPages?: boolean;
  knowledgeBaseId?: string;
}

const PageExplorerPlaceholder = memo<PageExplorerPlaceholderProps>(
  ({ hasPages = false, knowledgeBaseId }) => {
    const { t } = useTranslation(['file', 'common']);
    const { allowed: canCreate } = usePermission('create_content');
    const [isUploading, setIsUploading] = useState(false);

    // File operations from FileStore (for uploads and notion import)
    const [createDocument] = useFileStore((s) => [s.createDocument]);

    const notionImport = useNotionImport({
      createDocument,
      currentFolderId: null,
      libraryId: knowledgeBaseId ?? null,
      refetchResources: pageActions.refreshDocuments,
      t,
    });

    // Wrap handleNotionImport to ensure UI updates
    const handleNotionImportWithLocalUpdate = async (
      event: React.ChangeEvent<HTMLInputElement>,
    ) => {
      if (!canCreate) return;

      await notionImport.handleNotionImport(event);
    };

    const handleCreateDocument = async (content: string, title: string) => {
      if (!canCreate) return;

      if (!content) {
        // For empty pages, use createNewPage which handles optimistic updates
        await pageActions.createNewPage(title);
        return;
      }

      // For markdown uploads with content, use optimistic pattern similar to createNewPage
      const tempPageId = pageActions.createOptimisticPage(title);
      // Set selected page to temp ID immediately (with URL update disabled for temp IDs)
      pageActions.setSelectedPageId(tempPageId, false);

      try {
        const newDoc = await createDocument({
          content,
          knowledgeBaseId,
          title,
        });

        // Convert to LobeDocument format
        const realPage = {
          content: newDoc.content || '',
          createdAt: newDoc.createdAt ? new Date(newDoc.createdAt) : new Date(),
          editorData:
            typeof newDoc.editorData === 'string'
              ? JSON.parse(newDoc.editorData)
              : newDoc.editorData || null,
          fileType: CUSTOM_DOCUMENT_FILE_TYPE,
          filename: newDoc.title || title,
          id: newDoc.id,
          metadata: newDoc.metadata || {},
          source: 'document' as const,
          sourceType: DocumentSourceType.EDITOR,
          title: newDoc.title || title,
          totalCharCount: newDoc.content?.length || 0,
          totalLineCount: 0,
          updatedAt: newDoc.updatedAt ? new Date(newDoc.updatedAt) : new Date(),
        };

        // Replace optimistic with real
        pageActions.replaceTempPageWithReal(tempPageId, realPage);
        // Update selected page ID and URL to the real page
        pageActions.setSelectedPageId(newDoc.id);
      } catch (error) {
        console.error('Failed to create page:', error);
        // Remove temp document on error
        pageActions.removeTempPage(tempPageId);
        pageActions.setSelectedPageId(null);
        throw error;
      }
    };

    const handleUploadFile = async (file: File) => {
      if (!canCreate) return;

      try {
        setIsUploading(true);

        const fileExtension = file.name.split('.').pop()?.toLowerCase();

        // For markdown files, read content directly
        if (fileExtension === 'md' || fileExtension === 'markdown') {
          const content = await file.text();
          await handleCreateDocument(content, file.name.replace(/\.md$|\.markdown$/i, ''));
        }
        // For PDF and DOCX files, upload to server and parse
        else if (fileExtension === 'pdf' || fileExtension === 'docx') {
          const fileName = file.name.replace(/\.(pdf|docx)$/i, '');

          // Create optimistic document but don't select it yet
          const tempPageId = pageActions.createOptimisticPage(fileName);

          try {
            // Upload file to server
            const uploadResult = await useFileStore.getState().uploadWithProgress({
              file,
              knowledgeBaseId,
              owner: { type: 'library' },
            });

            if (!uploadResult) {
              throw new Error('Failed to upload file');
            }

            // Parse file as document on server - this creates a clean document from the file
            const { lambdaClient } = await import('@/libs/trpc/client');
            const parsedDocument = await lambdaClient.document.parseDocument.mutate({
              id: uploadResult.id,
            });

            // Convert to LobeDocument format
            const realPage = {
              content: parsedDocument.content || '',
              createdAt: parsedDocument.createdAt ? new Date(parsedDocument.createdAt) : new Date(),
              editorData:
                typeof parsedDocument.editorData === 'string'
                  ? JSON.parse(parsedDocument.editorData)
                  : parsedDocument.editorData || null,
              fileType: parsedDocument.fileType || CUSTOM_DOCUMENT_FILE_TYPE,
              filename: parsedDocument.filename || fileName,
              id: parsedDocument.id,
              metadata: parsedDocument.metadata || {},
              source: parsedDocument.source || 'document',
              sourceType: parsedDocument.sourceType || 'file',
              title: parsedDocument.title || fileName,
              totalCharCount: parsedDocument.totalCharCount || 0,
              totalLineCount: parsedDocument.totalLineCount || 0,
              updatedAt: parsedDocument.updatedAt ? new Date(parsedDocument.updatedAt) : new Date(),
            };

            // Replace optimistic with real document in the store
            pageActions.replaceTempPageWithReal(tempPageId, realPage);

            // Update selected page ID in store (with full ID including prefix)
            pageActions.setSelectedPageId(parsedDocument.id, false);

            // Update URL with stripped ID (without prefix)
            window.history.replaceState({}, '', docsPagePath(parsedDocument.id));
          } catch (error) {
            console.error('Failed to upload and parse file:', error);
            // Remove temp document on error
            pageActions.removeTempPage(tempPageId);
            throw error;
          }
        }
      } catch (error) {
        console.error('Failed to upload file:', error);
      } finally {
        setIsUploading(false);
      }
    };

    return (
      <>
        <NavHeader />
        <Center gap={24} height={'100%'} style={{ paddingBottom: 100 }} width={'100%'}>
          {hasPages && (
            <Flexbox justify={'center'} style={{ textAlign: 'center' }}>
              <Text as={'h4'}>{t('pageEditor.empty.title')}</Text>
              <Text type={'secondary'}>{t('or', { ns: 'common' })}</Text>
            </Flexbox>
          )}
          <Flexbox horizontal gap={12}>
            <Flexbox
              className={stylex.props(styles.card).className}
              padding={16}
              style={canCreate ? undefined : { cursor: 'not-allowed', opacity: 0.5 }}
              onClick={() => handleCreateDocument('', t('pageList.untitled'))}
            >
              <span {...stylex.props(styles.actionTitle)}>
                {t('pageEditor.empty.createNewDocument')}
              </span>
              <div
                className={stylex.props(styles.glow).className}
                style={{ background: cssVar.purple }}
              />
              <FileTypeIcon
                className={stylex.props(styles.icon).className}
                color={cssVar.purple}
                icon={<Icon color={'#fff'} icon={PlusIcon} />}
                size={ICON_SIZE}
                type={'file'}
              />
            </Flexbox>

            {/* Upload Files (PDF, DOCX, Markdown) */}
            <Upload
              accept=".md,.markdown,.pdf,.docx"
              disabled={!canCreate || isUploading}
              multiple={false}
              onFiles={([file]) => handleUploadFile(file)}
            >
              <Flexbox
                className={stylex.props(styles.card).className}
                padding={16}
                style={{
                  cursor: canCreate ? undefined : 'not-allowed',
                  opacity: !canCreate || isUploading ? 0.5 : 1,
                }}
              >
                <span {...stylex.props(styles.actionTitle)}>
                  {isUploading ? 'Uploading...' : t('pageEditor.empty.uploadFiles')}
                </span>
                <div
                  className={stylex.props(styles.glow).className}
                  style={{ background: cssVar.gold }}
                />
                <FileTypeIcon
                  className={stylex.props(styles.icon).className}
                  color={cssVar.gold}
                  icon={<Icon color={'#fff'} icon={ArrowUpIcon} />}
                  size={ICON_SIZE}
                  type={'file'}
                />
              </Flexbox>
            </Upload>

            {/* Import from Notion */}
            <Flexbox
              className={stylex.props(styles.card).className}
              padding={16}
              style={canCreate ? undefined : { cursor: 'not-allowed', opacity: 0.5 }}
              onClick={() => {
                if (!canCreate) return;

                notionImport.handleOpenNotionGuide();
              }}
            >
              <span {...stylex.props(styles.actionTitle)}>
                {t('pageEditor.empty.importNotion')}
              </span>
              <div
                className={stylex.props(styles.glow).className}
                style={{ background: cssVar.geekblue }}
              />
              <FileTypeIcon
                className={stylex.props(styles.icon).className}
                color={cssVar.geekblue}
                icon={<Notion color={'#fff'} />}
                size={ICON_SIZE}
                type={'file'}
              />
            </Flexbox>
          </Flexbox>
        </Center>
        <input
          accept=".zip"
          ref={notionImport.notionInputRef}
          style={{ display: 'none' }}
          type="file"
          onChange={handleNotionImportWithLocalUpdate}
        />
      </>
    );
  },
);

export default PageExplorerPlaceholder;
