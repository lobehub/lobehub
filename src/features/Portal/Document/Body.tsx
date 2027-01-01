'use client';

import { useEditor } from '@lobehub/editor/react';
import { ActionIcon, Button, Flexbox, Text, TextArea } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { CheckIcon, PencilIcon, XIcon } from 'lucide-react';
import type { ChangeEvent, Ref, RefObject } from 'react';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import AsyncError from '@/components/AsyncError';
import { HtmlDocumentFrame } from '@/components/HtmlPreview';
import ArticleSketch from '@/components/Skeleton/Sketch/Article';
import SizeLimitBanner from '@/features/EditorCanvas/SizeLimitBanner';
import FileNotFound from '@/features/FileNotFound';
import { FileDocumentPreview } from '@/features/FileViewer/FileDocumentPreview';
import DocumentLikes from '@/features/PageEditor/DocumentLikes';
import TableOfContents, { TOC_RAIL_GUTTER } from '@/features/PageEditor/TableOfContents';
import WideScreenContainer from '@/features/WideScreenContainer';
import { useDocumentStore } from '@/store/document';
import { densityTokens } from '@/styles/density.stylex';
import { getDocumentRenderMode } from '@/utils/documentRenderMode';
import {
  getSkillMarkdownMetadataError,
  parseSkillMarkdownFrontmatterFields,
} from '@/utils/skillMarkdown';
import { readWrappedMarkdownFile } from '@/utils/wrappedMarkdownFile';

import CommentDock from './Comments/CommentDock';
import DocumentComments from './Comments/DocumentComments';
import { PanelCommentsProvider } from './Comments/PanelComments';
import { useDocumentViewFullPage, useResolvedDocumentId } from './documentViewContext';
import EditorCanvas from './EditorCanvas';
import SkillFrontmatterCard from './SkillFrontmatterCard';
import SourceEditor from './SourceEditor';
import TodoList from './TodoList';

const styles = stylex.create({
  body: { display: 'contents' },
  // An open comment is placed against the text and scrolls with it.
  content: {
    position: 'relative',
    overflow: 'auto',
    flex: '1',
    paddingInline: densityTokens['--lobe-density-card-padding'],
    // What is brought into view stays clear of the comment box's fade.
    scrollPaddingBlockEnd: 28,
  },
  // Width is handled by WideScreenContainer; keep only the scroll host.
  contentFull: { position: 'relative', overflow: 'auto', flex: '1' },
  // The TOC rail is hidden at this width (see TableOfContents).
  contentWithToc: (gutter: number) => ({
    // The editor bleeds tables past the column, which would run under the rail.
    '--lobe-table-bleed': { 'default': null, '@media not all and (max-width: 1024px)': '0px' },
    'paddingInlineEnd': { 'default': null, '@media not all and (max-width: 1024px)': gutter },
  }),
  textArea: { fontFamily: cssVar.fontFamilyCode },
});

interface SkillFrontmatterBlockProps {
  documentId: string;
  frontmatter: string;
}

const SkillFrontmatterBlock = memo<SkillFrontmatterBlockProps>(({ documentId, frontmatter }) => {
  const { t } = useTranslation('editor');
  const currentName = useMemo(
    () => parseSkillMarkdownFrontmatterFields(frontmatter).name,
    [frontmatter],
  );
  const [draft, setDraft] = useState(frontmatter);
  const [error, setError] = useState<string>();
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);

  const [performSave, updateSkillFrontmatter] = useDocumentStore((s) => [
    s.performSave,
    s.updateSkillFrontmatter,
  ]);

  useEffect(() => {
    if (editing) return;
    setDraft(frontmatter);
  }, [editing, frontmatter]);

  const handleEdit = useCallback(() => {
    setDraft(frontmatter);
    setError(undefined);
    setEditing(true);
  }, [frontmatter]);

  const handleCancel = useCallback(() => {
    setDraft(frontmatter);
    setError(undefined);
    setEditing(false);
  }, [frontmatter]);

  const handleSave = useCallback(async () => {
    const nextError = getSkillMarkdownMetadataError(draft, { expectedName: currentName });
    if (nextError) {
      const message =
        nextError.type === 'nameLocked'
          ? t(`skillFrontmatter.invalid.${nextError.type}`, { name: nextError.expectedName })
          : t(`skillFrontmatter.invalid.${nextError.type}`);
      setError(message);
      return;
    }

    setSaving(true);
    try {
      const updated = updateSkillFrontmatter(documentId, draft);
      if (!updated) {
        setError(t('skillFrontmatter.saveFailed'));
        return;
      }

      await performSave(documentId, undefined, { saveSource: 'manual' });
      const latestDocument = useDocumentStore.getState().documents[documentId];
      if (latestDocument?.isDirty) {
        // A size refusal already has its toast and banner; a second, vaguer
        // "save failed" line would only repeat it.
        setError(latestDocument.sizeLimitError ? undefined : t('skillFrontmatter.saveFailed'));
        return;
      }

      setEditing(false);
      setError(undefined);
    } finally {
      setSaving(false);
    }
  }, [currentName, documentId, draft, performSave, t, updateSkillFrontmatter]);

  return (
    <SkillFrontmatterCard
      frontmatter={frontmatter}
      extra={
        editing ? (
          <Flexbox horizontal gap={8}>
            <Button icon={XIcon} size="small" onClick={handleCancel}>
              {t('cancel')}
            </Button>
            <Button
              icon={CheckIcon}
              loading={saving}
              size="small"
              variant="primary"
              onClick={handleSave}
            >
              {t('confirm')}
            </Button>
          </Flexbox>
        ) : (
          <ActionIcon
            icon={PencilIcon}
            size="small"
            title={t('skillFrontmatter.edit')}
            onClick={handleEdit}
          />
        )
      }
    >
      {editing && (
        <Flexbox gap={8} padding={12}>
          {/* Raw YAML is only exposed in edit mode so users can keep advanced frontmatter syntax. */}
          <TextArea
            autoSize={{ maxRows: 12, minRows: 4 }}
            className={stylex.props(styles.textArea).className}
            value={draft}
            variant="borderless"
            onChange={(event: ChangeEvent<HTMLTextAreaElement>) => {
              setDraft(event.target.value);
              setError(undefined);
            }}
          />
          {error && <Text type="danger">{error}</Text>}
        </Flexbox>
      )}
    </SkillFrontmatterCard>
  );
});

interface DocumentBodyProps {
  /** The text itself, without the comments below it. */
  bodyRef?: Ref<HTMLDivElement>;
  /** What the document scrolls in. */
  scrollRef?: RefObject<HTMLDivElement | null>;
}

const DocumentBody = memo<DocumentBodyProps>(({ bodyRef, scrollRef: outerScrollRef }) => {
  const { t } = useTranslation('editor');
  const documentId = useResolvedDocumentId();
  const fullPage = useDocumentViewFullPage();
  // One instance for the body and its comments: each `useEditor` call creates its own.
  const editor = useEditor();
  const [skillFrontmatter, contentFormat] = useDocumentStore((s) =>
    documentId
      ? [s.documents[documentId]?.skillFrontmatter ?? '', s.documents[documentId]?.contentFormat]
      : ['', undefined],
  );
  const isSkillMarkdown = contentFormat === 'skillMarkdown';
  const ownScrollRef = useRef<HTMLDivElement>(null);
  const scrollRef = outerScrollRef ?? ownScrollRef;
  const [tocVisible, setTocVisible] = useState(false);

  const useFetchDocumentDetail = useDocumentStore((s) => s.useFetchDocumentDetail);
  const {
    data: documentMeta,
    error: documentError,
    isHydrated: documentHydrated,
    isLoading: documentLoading,
    mutate: mutateDocumentMeta,
  } = useFetchDocumentDetail(documentId);
  const renderMode = documentMeta
    ? getDocumentRenderMode(documentMeta)
    : { mode: 'editor' as const };
  const markdownFile = useMemo(
    () =>
      documentMeta && renderMode.mode === 'editor' && !isSkillMarkdown
        ? readWrappedMarkdownFile(documentMeta)
        : undefined,
    [documentMeta, isSkillMarkdown, renderMode.mode],
  );

  const editorContent = (
    <>
      {renderMode.mode !== 'file' && documentId && isSkillMarkdown && (
        <SkillFrontmatterBlock documentId={documentId} frontmatter={skillFrontmatter} />
      )}
      {renderMode.mode === 'file' ? (
        <FileDocumentPreview
          fileId={documentMeta?.fileId}
          fileName={documentMeta?.filename ?? documentMeta?.title}
        />
      ) : renderMode.mode === 'html' ? (
        <HtmlDocumentFrame
          content={documentMeta?.content ?? ''}
          title={documentMeta?.title ?? undefined}
        />
      ) : renderMode.mode === 'highlight' && documentId ? (
        <SourceEditor readOnly documentId={documentId} key={documentId} />
      ) : markdownFile ? (
        <>
          {markdownFile.frontmatter && (
            <SkillFrontmatterCard
              frontmatter={markdownFile.frontmatter}
              title={t('documentFrontmatter.title')}
            />
          )}
          <EditorCanvas editor={editor} key={'file'} markdown={markdownFile.body} />
        </>
      ) : (
        <EditorCanvas editor={editor} key={'document'} />
      )}
    </>
  );

  // The persisted row is still being read: paint nothing rather than a skeleton
  // that the cached document replaces a few frames later.
  if (documentLoading)
    return documentHydrated ? <ArticleSketch style={{ paddingInline: 16 }} /> : null;
  // The document is a persisted replica (stale-while-revalidate): a transient
  // refresh failure keeps the cached document on screen. A denial (FORBIDDEN /
  // UNAUTHORIZED) purges the cached row, so it lands here with no data.
  if (documentError && !documentMeta)
    return (
      <AsyncError
        error={documentError}
        variant={'page'}
        onRetry={() => void mutateDocumentMeta()}
      />
    );
  if (!documentMeta) return <FileNotFound />;

  const commentable = renderMode.mode === 'editor';
  const comments = commentable && <DocumentComments bodyEmpty={!documentMeta.content?.trim()} />;

  return (
    <PanelCommentsProvider
      // Beside a conversation the address links to comments on its topic.
      deepLink={fullPage}
      documentId={commentable ? documentId : undefined}
      editor={editor}
      scrollRef={scrollRef}
    >
      <Flexbox flex={1} height={'100%'} style={{ overflow: 'hidden', position: 'relative' }}>
        {/* Above the scroll host, so the plan page-size notice stays in view. */}
        {(renderMode.mode === 'editor' || renderMode.mode === 'highlight') && (
          <Flexbox paddingInline={16}>
            <SizeLimitBanner documentId={documentId} />
          </Flexbox>
        )}
        <div
          ref={scrollRef}
          {...stylex.props(
            fullPage ? styles.contentFull : styles.content,
            !fullPage && tocVisible && styles.contentWithToc(TOC_RAIL_GUTTER),
          )}
        >
          {fullPage && renderMode.mode !== 'file' ? (
            <WideScreenContainer>
              <div {...stylex.props(styles.body)} ref={bodyRef}>
                {editorContent}
              </div>
              {commentable && documentId && (
                <DocumentLikes documentId={documentId} key={documentId} />
              )}
              {comments}
            </WideScreenContainer>
          ) : (
            <>
              {editorContent}
              {comments}
            </>
          )}
        </div>
        {renderMode.mode === 'editor' && (
          <TableOfContents editor={editor} scrollRef={scrollRef} onVisibleChange={setTocVisible} />
        )}
        {renderMode.mode !== 'file' && <TodoList />}
        {commentable && <CommentDock />}
      </Flexbox>
    </PanelCommentsProvider>
  );
});

export default DocumentBody;
