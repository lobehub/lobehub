'use client';

import { getModelFormat } from '@lobechat/utils/modelPreview';
import { Center } from '@lobehub/ui';
import type { CSSProperties, JSXElementConstructor, ReactNode } from 'react';
import { lazy, memo, Suspense, useCallback, useEffect, useState } from 'react';

import AsyncError from '@/components/AsyncError';
import PdfPageSkeleton from '@/components/Skeleton/PdfPage';
import { type FileListItem } from '@/types/files';

import { getFileKind } from './fileKind';
import FileLoading from './FileLoading';
import NotSupport from './NotSupport';
import AudioViewer from './Renderer/Audio';
import CodeViewer from './Renderer/Code';
import HTMLViewer, { type HtmlPublishRenderProps } from './Renderer/HTML';
import ImageViewer from './Renderer/Image';
import MarkdownViewer from './Renderer/Markdown';
import MSDocViewer from './Renderer/MSDoc';
import type { PDFViewerProps } from './Renderer/PDF';
import { preloadPDFRenderer } from './Renderer/PDF/loader';
import VideoViewer from './Renderer/Video';

const ModelViewer = lazy(() => import('./Renderer/Model'));

interface FileViewerProps extends FileListItem {
  className?: string;
  /**
   * Editing tools for image files (`ImageEditTools`). Only hosts that show a
   * persisted library file mount them; omit for read-only previews.
   */
  imageTools?: ReactNode;
  /** Host close action, surfaced in the image viewer's top bar. */
  onClose?: () => void;
  /**
   * Optional publish capability slot for HTML files. Hosts that hold publishable
   * file/sandbox context wrap the renderer shell and supply live bar + trigger slots.
   */
  renderHtmlPublish?: (props: HtmlPublishRenderProps) => ReactNode;
  /** Forwarded to the PDF renderer; see {@link PDFViewerProps.showChunkHighlights}. */
  showChunkHighlights?: boolean;
  style?: CSSProperties;
}

type PDFRenderer = JSXElementConstructor<PDFViewerProps>;

type PDFRendererState =
  | { status: 'idle' | 'loading' }
  | { error: unknown; status: 'error' }
  | { Renderer: PDFRenderer; status: 'ready' };

const usePDFRenderer = (enabled: boolean) => {
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<PDFRendererState>({ status: 'idle' });

  useEffect(() => {
    if (!enabled) return;

    let active = true;
    setState({ status: 'loading' });

    void preloadPDFRenderer().then(
      ({ default: Renderer }) => {
        if (active) setState({ Renderer, status: 'ready' });
      },
      (error: unknown) => {
        if (active) setState({ error, status: 'error' });
      },
    );

    return () => {
      active = false;
    };
  }, [attempt, enabled]);

  const retry = useCallback(() => setAttempt((value) => value + 1), []);

  return { retry, state };
};

/**
 * Preview any file type.
 */
const FileViewer = memo<FileViewerProps>((props) => {
  const {
    id,
    style,
    fileType,
    url,
    name,
    imageTools,
    onClose,
    renderHtmlPublish,
    showChunkHighlights,
  } = props;
  const kind = getFileKind({ fileName: name, fileType, path: url });
  const { retry: retryPDFRenderer, state: pdfRendererState } = usePDFRenderer(kind === 'pdf');

  switch (kind) {
    case 'pdf': {
      if (pdfRendererState.status === 'error')
        return (
          <Center height={'100%'} width={'100%'}>
            <AsyncError
              error={pdfRendererState.error}
              variant={'block'}
              onRetry={retryPDFRenderer}
            />
          </Center>
        );

      if (pdfRendererState.status === 'ready') {
        const { Renderer } = pdfRendererState;
        return <Renderer fileId={id} showChunkHighlights={showChunkHighlights} url={url} />;
      }

      return <PdfPageSkeleton />;
    }
    case 'model': {
      const format = getModelFormat(name, fileType);
      if (!format || !url) return <NotSupport fileName={name} style={style} url={url} />;

      return (
        <Suspense fallback={<FileLoading fileName={name} fileType={fileType} />}>
          <ModelViewer
            fallback={(tooLarge) => <NotSupport fileName={name} tooLarge={tooLarge} url={url} />}
            format={format}
            source={url}
          />
        </Suspense>
      );
    }
    case 'image': {
      return (
        <ImageViewer
          // A document-coalesced item carries a `docs_*` id; the tools need the
          // persisted file behind it.
          fileId={props.fileId ?? id}
          key={url}
          name={name}
          tools={imageTools}
          url={url}
          onClose={onClose}
        />
      );
    }
    case 'audio': {
      return <AudioViewer fileId={id} fileName={name} key={url} url={url} />;
    }
    case 'video': {
      return <VideoViewer fileId={id} key={url} url={url} />;
    }
    case 'archive': {
      return <NotSupport fileName={name} style={style} url={url} />;
    }
    case 'office': {
      return <MSDocViewer fileId={id} fileName={name} fileType={fileType} url={url} />;
    }
    case 'html': {
      return (
        <HTMLViewer
          fileId={id}
          fileName={name}
          key={url ?? id}
          renderHtmlPublish={renderHtmlPublish}
          url={url}
        />
      );
    }
    case 'markdown': {
      return <MarkdownViewer fileId={id} url={url} />;
    }
    default: {
      return <CodeViewer fileId={id} fileName={name} key={url} url={url} />;
    }
  }
});

export default FileViewer;
