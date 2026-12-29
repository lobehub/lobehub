'use client';

import { DEFAULT_BLOCK_ANCHOR_PADDING, EditorProvider } from '@lobehub/editor/react';
import { cssVar, Flexbox } from '@lobehub/ui';
import type { FC, MouseEvent, ReactNode, UIEvent } from 'react';
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import PageEditorSkeleton from '@/components/Skeleton/PageEditor';
import { PAGE_COLUMN_WIDTH } from '@/const/layoutTokens';
import type { ComposerTarget } from '@/features/Conversation/types';
import DiffAllToolbar from '@/features/EditorCanvas/DiffAllToolbar';
import WideScreenContainer from '@/features/WideScreenContainer';
import { useRegisterFilesHotkeys } from '@/hooks/useHotkeys';
import { usePermission } from '@/hooks/usePermission';
import { pageActions } from '@/store/page';
import { isMobileSurface } from '@/utils/mobileSurface';
import { StyleSheet } from '@/utils/styles';

import { focusEditorAtBlankPoint } from './blankAreaClick';
import CollabBlockedBanner from './collab/CollabBlockedBanner';
import { useLoroCollab } from './collab/loroCollab';
import RoomSizeLimitBanner from './collab/RoomSizeLimitBanner';
import { usePageCollabEligible, usePageCollabEnabled } from './collab/usePageCollab';
import { usePageContentTypography } from './contentTypography/usePageContentTypography';
import DocumentComments from './DocumentComments';
import BlockCommentMarker from './DocumentComments/BlockCommentMarker';
import { DocumentCommentsProvider } from './DocumentComments/context';
import DocumentCommentsPanel from './DocumentComments/Gutter';
import { GUTTER_COLUMN_ATTRIBUTE } from './DocumentComments/Gutter/useGutterLayout';
import DocumentLikes from './DocumentLikes';
import EditorCanvas from './EditorCanvas';
import { recallEditorScrollTop, rememberEditorScrollTop } from './editorScrollMemory';
import Header from './Header';
import HtmlPageBody, { useIsHtmlPage } from './HtmlPageBody';
import LockedAlert from './LockedAlert';
import LockStatusBanner from './LockStatusBanner';
import { PageAgentProvider } from './PageAgentProvider';
import { PageEditorProvider } from './PageEditorProvider';
import { PageFindContext, usePageFindBar } from './PageFind';
import PageMetaBar from './PageMetaBar';
import { PageScrollContainerContext } from './pageScrollContainer';
import RightPanel from './RightPanel';
import { usePageAgentPanelControl } from './RightPanel/OverrideContext';
import { usePageEditorStore } from './store';
import TableOfContents from './TableOfContents';
import TitleSection from './TitleSection';
import { usePageBodyInteractions } from './usePageBodyInteractions';
import { usePageEditable } from './usePageEditable';

/**
 * Header slot for PageEditor.
 * - `undefined` (default): render the built-in `<Header />`
 * - `null`: render no header
 * - any other ReactNode: render the provided node in place of the built-in header
 *
 * Custom headers are rendered inside the PageEditor provider tree, so they can
 * call hooks like `usePageEditorStore` and reuse internal pieces such as `useMenu`.
 */
type PageEditorHeader = ReactNode | null;

const getMaxScrollTop = (node: HTMLElement) => Math.max(node.scrollHeight - node.clientHeight, 0);

const shouldRestoreEditorScroll = ({
  isUserInteractingWithEditor,
  maxScrollTop,
  nextScrollTop,
  previousScrollTop,
}: {
  isUserInteractingWithEditor: boolean;
  maxScrollTop: number;
  nextScrollTop: number;
  previousScrollTop: number;
}) =>
  previousScrollTop > 0 &&
  nextScrollTop === 0 &&
  maxScrollTop >= previousScrollTop &&
  !isUserInteractingWithEditor;

const styles = StyleSheet.create({
  artifactContent: {
    minWidth: 0,
    paddingBlock: 24,
    paddingInline: 24,
  },
  bodyViewport: {
    minHeight: 0,
    overflow: 'hidden',
    position: 'relative',
  },
  contentWrapper: {
    containerType: 'inline-size',
    display: 'flex',
    flex: 1,
    minHeight: 0,
    overflowY: 'auto',
    position: 'relative',
  },
  editorContainer: {
    minHeight: 0,
    minWidth: 0,
    overflow: 'hidden',
    position: 'relative',
  },
  editorContent: {
    paddingInline: DEFAULT_BLOCK_ANCHOR_PADDING,
    position: 'relative',
  },
  // Touch has no hover, so no block handle or line comment marker needs the
  // side gutters; on a phone they would take a third of the width.
  editorContentMobile: {
    position: 'relative',
  },
  // One pinned slot for the notices over the body: pinned one by one, they
  // stick at the same top and cover each other once the body scrolls.
  stickyNotices: {
    insetBlockStart: 0,
    position: 'sticky',
    zIndex: 2,
  },
});

interface PageEditorProps {
  /** Composer that receives selections created by the Ask Copilot toolbar item. */
  askCopilotTarget?: ComposerTarget;
  emoji?: string;
  /**
   * When true, the header spans the full editor width above the body and the
   * right panel only fills the body area. Defaults to false (header sits in
   * the left column only, right panel runs floor-to-ceiling).
   */
  fullWidthHeader?: boolean;
  header?: PageEditorHeader;
  knowledgeBaseId?: string;
  /**
   * Make the page title/emoji read-only while keeping the body editable. Set for
   * managed docs whose identity lives elsewhere (e.g. a skill's `SKILL.md`
   * index — see {@link PublicState.metaReadOnly}).
   */
  metaReadOnly?: boolean;
  onBack?: () => void;
  onDelete?: () => void;
  onDocumentIdChange?: (newId: string) => void;
  onEmojiChange?: (emoji: string | undefined) => void;
  onSave?: () => void;
  /** Offered in the header while `reading`. */
  onStartEditing?: () => void;
  onTitleChange?: (title: string) => void;
  pageId?: string;
  /** Open the page for reading. Defaults to false. */
  reading?: boolean;
  /**
   * Render the built-in right panel (page copilot / history). Defaults to true.
   * Set false when an outer layout supplies its own right panel (e.g. the
   * agent-document route keeps the agent working sidebar instead).
   */
  rightPanel?: boolean;
  /**
   * Whether PageEditor should sync its page-copilot agent into the global
   * agent/chat stores. Defaults to true for normal Pages. Set false when the
   * editor is embedded under an existing agent layout that must preserve its
   * own active agent and topic state.
   */
  syncPageAgentActiveState?: boolean;
  title?: string;
}

interface PageEditorCanvasProps {
  askCopilotTarget?: ComposerTarget;
  fullWidthHeader?: boolean;
  header?: PageEditorHeader;
  rightPanel?: boolean;
}

const PageEditorCanvas = memo<PageEditorCanvasProps>((props) => {
  const { askCopilotTarget, header, fullWidthHeader, rightPanel } = props;
  const showRightPanel = rightPanel !== false;
  const mobile = isMobileSurface();
  const editable = usePageEditable();
  const editor = usePageEditorStore((s) => s.editor);
  const documentId = usePageEditorStore((s) => s.documentId);
  const isHtmlPage = useIsHtmlPage(documentId);
  const resizeFrameRef = useRef<number | undefined>(undefined);
  const restoreScrollFrameRef = useRef<number | undefined>(undefined);
  const isRestoringScrollRef = useRef(false);
  const isPointerInsideEditorPaneRef = useRef(false);
  const lastEditorScrollTopRef = useRef(0);
  // Set while a freshly switched-in document is still loading its content and
  // has a remembered offset to return to. Cleared once we land there or the
  // user scrolls on their own.
  const pendingDocumentRestoreRef = useRef(false);
  const activeDocumentIdRef = useRef<string | undefined>(undefined);
  const editorPaneRef = useRef<HTMLDivElement>(null);
  const contentWrapperRef = useRef<HTMLDivElement>(null);
  const editorContentRef = useRef<HTMLDivElement>(null);
  const {
    bar: findBar,
    bodyRootRef,
    openFind,
  } = usePageFindBar({
    disabled: isHtmlPage,
    documentId,
    editor,
    hostRef: editorPaneRef,
    scrollContainerRef: contentWrapperRef,
  });
  const contentTypography = usePageContentTypography();
  const editorContentStyle = useMemo(
    () => ({
      ...(mobile ? styles.editorContentMobile : styles.editorContent),
      ...contentTypography.style,
    }),
    [mobile, contentTypography.style],
  );

  const isUserInteractingWithEditor = useCallback(() => {
    if (isPointerInsideEditorPaneRef.current) return true;

    const activeElement = document.activeElement;
    return !!activeElement && !!editorPaneRef.current?.contains(activeElement);
  }, []);

  const restoreEditorScrollPosition = useCallback(() => {
    const node = contentWrapperRef.current;
    if (!node || typeof window === 'undefined') return;

    const maxScrollTop = getMaxScrollTop(node);
    const targetScrollTop = Math.min(lastEditorScrollTopRef.current, maxScrollTop);

    if (targetScrollTop <= 0 || node.scrollTop === targetScrollTop) return;

    // The remembered offset is only reachable once the document's content has
    // grown tall enough; keep waiting for the next layout change otherwise.
    if (targetScrollTop === lastEditorScrollTopRef.current) {
      pendingDocumentRestoreRef.current = false;
    }

    isRestoringScrollRef.current = true;
    node.scrollTop = targetScrollTop;

    window.requestAnimationFrame(() => {
      isRestoringScrollRef.current = false;
    });
  }, []);

  const scheduleRestoreEditorScrollPosition = useCallback(() => {
    if (typeof window === 'undefined') return;

    if (restoreScrollFrameRef.current) {
      window.cancelAnimationFrame(restoreScrollFrameRef.current);
    }

    restoreScrollFrameRef.current = window.requestAnimationFrame(() => {
      restoreScrollFrameRef.current = undefined;
      restoreEditorScrollPosition();
    });
  }, [restoreEditorScrollPosition]);

  const handleEditorScroll = useCallback(
    (event: UIEvent<HTMLDivElement>) => {
      if (isRestoringScrollRef.current) return;

      const node = event.currentTarget;
      const nextScrollTop = node.scrollTop;
      const previousScrollTop = lastEditorScrollTopRef.current;

      // While a switched-in document is still loading, the browser clamps the
      // offset as content streams in. Those events are layout noise, not the
      // user scrolling — keep aiming for the remembered offset.
      if (pendingDocumentRestoreRef.current) {
        if (nextScrollTop < previousScrollTop && !isUserInteractingWithEditor()) {
          scheduleRestoreEditorScrollPosition();
          return;
        }
        pendingDocumentRestoreRef.current = false;
      }

      if (
        shouldRestoreEditorScroll({
          isUserInteractingWithEditor: isUserInteractingWithEditor(),
          maxScrollTop: getMaxScrollTop(node),
          nextScrollTop,
          previousScrollTop,
        })
      ) {
        scheduleRestoreEditorScrollPosition();
        return;
      }

      lastEditorScrollTopRef.current = nextScrollTop;
      rememberEditorScrollTop(activeDocumentIdRef.current, nextScrollTop);
    },
    [isUserInteractingWithEditor, scheduleRestoreEditorScrollPosition],
  );

  // Every document keeps its own scroll offset. Switching documents in place
  // (ResourceManager renders PageEditor without a key) must not carry the
  // previous document's offset over: a never-opened document starts at the
  // top, a revisited one returns to where the reader left off once its
  // content has loaded.
  useLayoutEffect(() => {
    if (activeDocumentIdRef.current === documentId) return;

    activeDocumentIdRef.current = documentId;

    const rememberedScrollTop = recallEditorScrollTop(documentId);
    lastEditorScrollTopRef.current = rememberedScrollTop;
    pendingDocumentRestoreRef.current = rememberedScrollTop > 0;

    const node = contentWrapperRef.current;
    if (!node) return;

    if (node.scrollTop !== 0) {
      isRestoringScrollRef.current = true;
      node.scrollTop = 0;
      if (typeof window !== 'undefined') {
        window.requestAnimationFrame(() => {
          isRestoringScrollRef.current = false;
        });
      } else {
        isRestoringScrollRef.current = false;
      }
    }

    if (pendingDocumentRestoreRef.current) scheduleRestoreEditorScrollPosition();
  }, [documentId, scheduleRestoreEditorScrollPosition]);

  // Document content arrives asynchronously (SWR); the pane itself doesn't
  // resize when the content grows, so watch the content box to know when the
  // remembered offset becomes reachable.
  useEffect(() => {
    const node = editorContentRef.current;
    if (!node || typeof ResizeObserver === 'undefined') return;

    const observer = new ResizeObserver(() => {
      if (pendingDocumentRestoreRef.current) scheduleRestoreEditorScrollPosition();
    });
    observer.observe(node);

    return () => {
      observer.disconnect();
    };
  }, [scheduleRestoreEditorScrollPosition]);

  const notifyEditorLayoutChange = useCallback(() => {
    if (typeof window === 'undefined') return;

    if (resizeFrameRef.current) {
      window.cancelAnimationFrame(resizeFrameRef.current);
    }

    resizeFrameRef.current = window.requestAnimationFrame(() => {
      resizeFrameRef.current = undefined;
      window.dispatchEvent(new Event('resize'));
      scheduleRestoreEditorScrollPosition();
    });
  }, [scheduleRestoreEditorScrollPosition]);

  useEffect(() => {
    const node = editorPaneRef.current;
    if (!node || typeof ResizeObserver === 'undefined') return;

    const observer = new ResizeObserver(() => notifyEditorLayoutChange());
    observer.observe(node);

    return () => {
      observer.disconnect();
    };
  }, [notifyEditorLayoutChange]);

  useEffect(
    () => () => {
      if (resizeFrameRef.current && typeof window !== 'undefined') {
        window.cancelAnimationFrame(resizeFrameRef.current);
      }
      if (restoreScrollFrameRef.current && typeof window !== 'undefined') {
        window.cancelAnimationFrame(restoreScrollFrameRef.current);
      }
    },
    [],
  );

  // Register Files scope and save document hotkey
  useRegisterFilesHotkeys();

  // ArrowUp / Backspace from the top of the body into the title, and a click
  // below the last block to keep writing.
  usePageBodyInteractions(editor, editorContentRef);

  // A click on the column's blank space (page margins, below the body). Only
  // clicks that land on a layout wrapper of the content count: anything inside
  // it — the title, banners, the line comment marker, likes, comments — is a
  // control of its own and must keep its focus.
  const handleBlankAreaClick = useCallback(
    (event: MouseEvent<HTMLDivElement>) => {
      if (!editable) return;

      const content = editorContentRef.current;
      const target = event.target;
      if (!content || !(target instanceof Node) || !target.contains(content)) return;

      focusEditorAtBlankPoint(editor, event);
    },
    [editable, editor],
  );

  const headerSlot = header === undefined ? <Header /> : header;

  const editorPane = (
    <Flexbox
      flex={1}
      height={'100%'}
      ref={editorPaneRef}
      style={styles.editorContainer}
      onPointerEnter={() => {
        isPointerInsideEditorPaneRef.current = true;
      }}
      onPointerLeave={() => {
        isPointerInsideEditorPaneRef.current = false;
      }}
    >
      {!fullWidthHeader && headerSlot}
      <Flexbox flex={1} style={styles.bodyViewport} width={'100%'}>
        <Flexbox
          horizontal
          height={'100%'}
          ref={contentWrapperRef}
          style={styles.contentWrapper}
          width={'100%'}
          onScroll={handleEditorScroll}
        >
          {isHtmlPage ? (
            // An artifact is a finished, self-styled page: it gets the pane's full
            // width instead of the reading column, and no editable title above it
            // (the header carries the title; the HTML has its own heading).
            <Flexbox flex={1} gap={24} ref={editorContentRef} style={styles.artifactContent}>
              <HtmlPageBody />
              <WideScreenContainer>
                {documentId && <DocumentLikes documentId={documentId} key={documentId} />}
                <DocumentComments />
              </WideScreenContainer>
            </Flexbox>
          ) : (
            <WideScreenContainer
              minWidth={PAGE_COLUMN_WIDTH}
              wrapperStyle={{ cursor: editable ? 'text' : 'default' }}
              onChange={notifyEditorLayoutChange}
              onClick={handleBlankAreaClick}
            >
              <Flexbox
                flex={1}
                lang={contentTypography.lang}
                ref={editorContentRef}
                style={editorContentStyle}
                {...{ [GUTTER_COLUMN_ATTRIBUTE]: true }}
              >
                <TitleSection />
                <PageMetaBar />
                {/* Surfaces local heartbeat health (unstable/lost) for the holder.
                    Suppressed when LockedAlert is showing — see LockStatusBanner. */}
                <LockStatusBanner />
                {/* Prominent in-body notice when another member holds the lock; the
                    compact status badge lives in the Header (EditingIndicator). */}
                <LockedAlert />
                {/* Plan page-size limit past the limit (below it the header shows usage),
                    stacked over the room's notice. A block box, so the banners'
                    margins collapse as they did side by side. */}
                <div style={styles.stickyNotices}>
                  <RoomSizeLimitBanner documentId={documentId} />
                  <CollabBlockedBanner />
                </div>
                <div ref={bodyRootRef} style={{ display: 'contents' }}>
                  <EditorCanvas askCopilotTarget={askCopilotTarget} />
                </div>
                {!mobile && <BlockCommentMarker hostRef={editorContentRef} />}
                {documentId && <DocumentLikes documentId={documentId} key={documentId} />}
                <DocumentComments />
              </Flexbox>
            </WideScreenContainer>
          )}
        </Flexbox>
        {findBar}
        {!isHtmlPage && <TableOfContents editor={editor} scrollRef={contentWrapperRef} />}
        {documentId && <DiffAllToolbar documentId={documentId} editor={editor} />}
      </Flexbox>
    </Flexbox>
  );

  // Comment state is hosted above every surface that reads it: the header's
  // toggle, the list below the body and the panel beside it share one set of
  // caches, and the panel's cards follow the body pane's scroll.
  const withComments = (node: ReactNode) => (
    <PageFindContext value={isHtmlPage ? null : openFind}>
      <PageScrollContainerContext value={contentWrapperRef}>
        <DocumentCommentsProvider
          documentId={documentId}
          paneRef={contentWrapperRef}
          panelAvailable={showRightPanel}
        >
          {node}
        </DocumentCommentsProvider>
      </PageScrollContainerContext>
    </PageFindContext>
  );

  if (fullWidthHeader) {
    return withComments(
      <Flexbox height={'100%'} style={{ backgroundColor: cssVar.colorBgContainer }} width={'100%'}>
        {headerSlot}
        <Flexbox horizontal flex={1} style={{ minHeight: 0 }} width={'100%'}>
          {editorPane}
          {showRightPanel && <DocumentCommentsPanel />}
          {showRightPanel && <RightPanel />}
        </Flexbox>
      </Flexbox>,
    );
  }

  return withComments(
    <Flexbox
      horizontal
      height={'100%'}
      style={{ backgroundColor: cssVar.colorBgContainer }}
      width={'100%'}
    >
      {editorPane}
      {showRightPanel && <DocumentCommentsPanel />}
      {showRightPanel && <RightPanel />}
    </Flexbox>,
  );
});

/**
 * Edit a page
 *
 * A reusable component. Should NOT depend on context.
 */
export const PageEditor: FC<PageEditorProps> = ({
  askCopilotTarget,
  pageId,
  header,
  fullWidthHeader,
  knowledgeBaseId,
  metaReadOnly,
  onDocumentIdChange,
  onEmojiChange,
  onSave,
  onStartEditing,
  onTitleChange,
  onBack,
  title,
  emoji,
  reading = false,
  rightPanel,
  syncPageAgentActiveState,
}) => {
  const { allowed: canEdit } = usePermission('edit_own_content');
  // Resolved like the editor's own panel (a modal overrides the global
  // preference), so the loading skeleton reserves exactly the panel that opens.
  const { expand: panelExpand } = usePageAgentPanelControl();
  const collabEnabled = usePageCollabEnabled();
  // Known once the document loads; a SKILL.md then leaves the room path.
  const collabEligible = usePageCollabEligible(pageId);
  // A room page mounts once Loro loaded; a failed load leaves it on its stored body.
  const loro = useLoroCollab(collabEnabled && collabEligible);
  const inRoom = collabEligible && loro === 'ready';
  const [collabEpoch, setCollabEpoch] = useState(0);
  const handleCollabReset = useCallback(() => setCollabEpoch((epoch) => epoch + 1), []);

  return (
    <PageAgentProvider
      fallback={<PageEditorSkeleton panelOpen={rightPanel !== false && panelExpand} />}
      pageId={pageId}
      syncActiveAgent={syncPageAgentActiveState}
    >
      {/* A collaboration binding lives for the editor kernel's lifetime, so each room gets a
          fresh kernel, and a document that leaves the room path drops the binding. */}
      {loro === 'loading' ? (
        <PageEditorSkeleton panelOpen={rightPanel !== false && panelExpand} />
      ) : (
        <EditorProvider
          key={collabEnabled ? `${pageId}:${inRoom ? collabEpoch : 'stored'}` : undefined}
        >
          <PageEditorProvider
            emoji={emoji}
            knowledgeBaseId={knowledgeBaseId}
            metaReadOnly={metaReadOnly}
            pageId={pageId}
            reading={reading}
            title={title}
            onBack={onBack}
            onCollabReset={collabEnabled ? handleCollabReset : undefined}
            onDocumentIdChange={onDocumentIdChange}
            onStartEditing={onStartEditing}
            onDelete={() => {
              if (!canEdit) return;

              pageActions.deletePage(pageId || '');
            }}
            onEmojiChange={(emoji) => {
              if (!canEdit) return;

              onEmojiChange?.(emoji);
            }}
            onSave={() => {
              if (!canEdit) return;

              onSave?.();
            }}
            onTitleChange={(nextTitle) => {
              if (!canEdit) return;

              onTitleChange?.(nextTitle);
            }}
          >
            <PageEditorCanvas
              askCopilotTarget={askCopilotTarget}
              fullWidthHeader={fullWidthHeader}
              header={header}
              rightPanel={rightPanel}
            />
          </PageEditorProvider>
        </EditorProvider>
      )}
    </PageAgentProvider>
  );
};
