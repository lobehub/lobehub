/**
 * @vitest-environment happy-dom
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { type ReactNode, useEffect } from 'react';
import { describe, expect, it, vi } from 'vitest';

import type { FileListItem } from '@/types/files';

import FileViewer from './index';
import { useImageStage } from './Renderer/Image/context';

const baseFile: FileListItem = {
  chunkCount: null,
  chunkingError: null,
  createdAt: new Date(),
  embeddingError: null,
  fileType: 'image/png',
  finishEmbedding: false,
  id: 'file_img',
  name: 'sunset.png',
  size: 10,
  sourceType: 'file',
  updatedAt: new Date(),
  url: 'https://s3/sunset.png',
};

const Tools = () => <div data-file-id={useImageStage().fileId} data-testid={'tools'} />;

const loadImage = () => {
  const img = document.querySelector('img')!;
  Object.defineProperty(img, 'naturalWidth', { configurable: true, value: 400 });
  Object.defineProperty(img, 'naturalHeight', { configurable: true, value: 300 });
  fireEvent.load(img);
};

describe('FileViewer image entry', () => {
  it('routes images to the image viewer with the host tools and close action', () => {
    const onClose = vi.fn();
    render(<FileViewer {...baseFile} imageTools={<Tools />} onClose={onClose} />);
    loadImage();

    expect(screen.getByTestId('image-viewer')).toHaveAttribute('aria-label', 'sunset.png');
    expect(screen.getByTestId('tools')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'imageViewer.close' }));
    expect(onClose).toHaveBeenCalled();
  });

  // Regression: a document-coalesced item's `id` is `docs_*`; the tools must
  // work on the persisted `file_*` behind it.
  it('gives the tools the backing file id of a document item', () => {
    render(
      <FileViewer {...baseFile} fileId={'file_backing'} id={'docs_item'} imageTools={<Tools />} />,
    );
    loadImage();

    expect(screen.getByTestId('tools')).toHaveAttribute('data-file-id', 'file_backing');
  });

  // Regression: the `/f/:id` proxy redirects to storage without CORS, so a
  // blob download would only open the inline preview.
  it('downloads a proxied file through the attachment route', () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    render(<FileViewer {...baseFile} url={'https://app.lobehub.com/f/file_img'} />);
    loadImage();

    fireEvent.click(screen.getByRole('button', { name: 'imageViewer.download' }));

    expect(open).toHaveBeenCalledWith(
      'https://app.lobehub.com/f/file_img?download=1',
      '_blank',
      'noopener,noreferrer',
    );
    open.mockRestore();
  });

  it('keeps read-only hosts (no tools) free of editing UI', () => {
    render(<FileViewer {...baseFile} />);
    loadImage();

    expect(screen.getByTestId('image-viewer')).toBeInTheDocument();
    expect(screen.queryByTestId('tools')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'imageViewer.download' })).toBeInTheDocument();
  });

  it('matches images by extension when the MIME type is generic', () => {
    render(<FileViewer {...baseFile} fileType={'application/octet-stream'} name={'photo.webp'} />);
    expect(screen.getByTestId('image-viewer')).toBeInTheDocument();
  });

  it('does not render image tools for non-image files', () => {
    render(
      <FileViewer
        {...baseFile}
        fileType={'video/mp4'}
        imageTools={<Tools />}
        name={'clip.mp4'}
        url={'https://s3/clip.mp4'}
      />,
    );

    expect(screen.queryByTestId('image-viewer')).not.toBeInTheDocument();
    expect(screen.queryByTestId('tools')).not.toBeInTheDocument();
  });
});

describe('FileViewer video entry', () => {
  it('seeks when the loading sketch clears and reuses the player for the next timestamp', async () => {
    const file = { ...baseFile, fileType: 'video/mp4', name: 'clip.mp4', url: '/clip.mp4' };
    const { container, rerender } = render(<FileViewer {...file} videoSeek={{ startTime: 32 }} />);
    const video = container.querySelector('video')!;
    const play = vi.spyOn(video, 'play').mockResolvedValue(undefined);

    expect(await screen.findByRole('status')).toBeInTheDocument();
    expect(play).not.toHaveBeenCalled();
    Object.defineProperty(video, 'readyState', { value: 1 });
    Object.defineProperty(video, 'duration', { value: 120 });
    fireEvent.loadedMetadata(video);

    expect(screen.queryByRole('status')).toBeNull();
    expect(video.currentTime).toBe(30);
    expect(play).toHaveBeenCalledTimes(1);

    rerender(<FileViewer {...file} videoSeek={{ startTime: 62 }} />);
    expect(container.querySelector('video')).toBe(video);
    expect(video.currentTime).toBe(60);
    expect(play).toHaveBeenCalledTimes(2);
  });
});

const { useChunkHighlights } = vi.hoisted(() => ({ useChunkHighlights: vi.fn(() => []) }));
vi.mock('./Renderer/PDF/useChunkHighlights', () => ({ useChunkHighlights }));
vi.mock('./Renderer/PDF/HighlightLayer', () => ({ default: () => null }));
vi.mock('@/libs/pdfjs', () => ({
  Document: ({
    children,
    onLoadSuccess,
  }: {
    children: ReactNode;
    onLoadSuccess: (pdf: { numPages: number }) => void;
  }) => {
    useEffect(() => {
      onLoadSuccess({ numPages: 179 });
    }, [onLoadSuccess]);
    return <div>{children}</div>;
  },
  Page: ({ pageNumber }: { pageNumber: number }) => <div data-page-number={pageNumber} />,
  pdfjs: { version: 'test' },
}));

describe('FileViewer PDF entry', () => {
  it.each([
    { host: 'library', showChunkHighlights: undefined },
    { host: 'share', showChunkHighlights: false },
  ])('renders visible PDF pages in the $host viewer', async ({ showChunkHighlights }) => {
    useChunkHighlights.mockClear();
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(private callback: ResizeObserverCallback) {}
        observe(target: Element) {
          Object.defineProperty(target, 'offsetParent', {
            configurable: true,
            value: document.body,
          });
          this.callback(
            [{ target, contentRect: new DOMRect(0, 0, 900, 800) } as ResizeObserverEntry],
            this,
          );
        }
        disconnect() {}
        unobserve() {}
      },
    );
    try {
      const { container } = render(
        <FileViewer
          {...baseFile}
          fileType="application/pdf"
          name="example.pdf"
          showChunkHighlights={showChunkHighlights}
          url="/example.pdf"
        />,
      );
      await waitFor(() => expect(container.querySelector('[data-page-number="1"]')).toBeTruthy());
      expect(container.querySelectorAll('[data-page-number]').length).toBeLessThan(6);
      // Even a disabled query hook requires a tRPC provider, which a share does not mount.
      if (showChunkHighlights === false) expect(useChunkHighlights).not.toHaveBeenCalled();
      else expect(useChunkHighlights).toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
