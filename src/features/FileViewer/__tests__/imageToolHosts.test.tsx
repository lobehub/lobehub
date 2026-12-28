/**
 * @vitest-environment happy-dom
 */
import { fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import * as fileEditor from '@/business/client/hooks/useBusinessFileEditor';
import type { FileListItem } from '@/types/files';

/** Records what each host hands to the shared viewer. */
const viewerProps = vi.hoisted(() => [] as Array<Record<string, unknown>>);

vi.mock('@/features/FileViewer', () => ({
  default: (props: { imageTools?: ReactNode } & Record<string, unknown>) => {
    viewerProps.push(props);
    return <div data-testid={'file-viewer'}>{props.imageTools}</div>;
  },
}));
vi.mock('@/features/FileViewer/ImageEditTools', () => ({
  default: () => <div data-testid={'image-edit-tools'} />,
}));

const file: FileListItem = {
  chunkCount: null,
  chunkingError: null,
  createdAt: new Date(),
  embeddingError: null,
  fileId: 'file_img',
  fileType: 'image/png',
  finishEmbedding: false,
  id: 'docs_img',
  name: 'sunset.png',
  size: 10,
  sourceType: 'file',
  updatedAt: new Date(),
  url: 'https://s3/sunset.png',
};

vi.mock('@/store/file', () => ({
  fileManagerSelectors: { getFileById: () => () => file },
  useFileStore: (selector: (s: unknown) => unknown) =>
    selector({
      useFetchKnowledgeItem: () =>
        isFetching
          ? { isLoading: true }
          : {
              data: openCitation.mock.lastCall
                ? { ...file, fileType: 'video/mp4', id: 'file_video', name: 'lecture.mp4' }
                : file,
            },
    }),
}));

let isFetching = false;
const openCitation = vi.hoisted(() => vi.fn());
vi.mock('@/features/Conversation/hooks/useOpenConversationFilePreview', () => ({
  useOpenConversationFilePreview: () => openCitation,
}));

vi.mock('@/store/chat', () => ({
  useChatStore: (selector: (s: unknown) => unknown) => selector({ activeTopicId: 'tpc_1' }),
}));
vi.mock('@/store/chat/selectors', () => ({
  chatPortalSelectors: {
    currentFile: () => openCitation.mock.lastCall?.[0] ?? { fileId: 'file_img' },
  },
}));

describe('image tool hosts', () => {
  it('resource detail panel mounts the editing tools on the real file id', async () => {
    const { default: FilePreview } =
      await import('@/features/ResourceManager/components/Explorer/FileDetailPanel/FilePreview');
    viewerProps.length = 0;
    render(<FilePreview file={file} />);

    expect(screen.getByTestId('image-edit-tools')).toBeInTheDocument();
    expect(viewerProps.at(-1)).toMatchObject({ id: 'file_img' });
  });

  it('full-screen resource editor mounts the tools and forwards close', async () => {
    const { default: FileContent } =
      await import('@/features/ResourceManager/components/Editor/FileContent');
    const onClose = vi.fn();
    viewerProps.length = 0;
    render(<FileContent fileId={'file_img'} onClose={onClose} />);

    expect(screen.getByTestId('image-edit-tools')).toBeInTheDocument();
    expect(viewerProps.at(-1)).toMatchObject({ onClose });
  });

  it('conversation portal file preview mounts the tools', async () => {
    const { default: PortalFilePreview } = await import('@/features/Portal/FilePreview/Body');
    viewerProps.length = 0;
    render(<PortalFilePreview />);

    expect(screen.getByTestId('image-edit-tools')).toBeInTheDocument();
    expect(viewerProps.at(-1)).toMatchObject({ id: 'docs_img', name: 'sunset.png' });
  });
});

describe('conversation file preview', () => {
  afterEach(() => {
    isFetching = false;
    openCitation.mockClear();
    vi.restoreAllMocks();
  });

  it('drops the work card loader when a citation opens the original video', async () => {
    const { default: PortalFilePreview } = await import('@/features/Portal/FilePreview/Body');
    vi.spyOn(fileEditor, 'useBusinessFileEditor').mockReturnValue({
      isLoading: true,
      Loading: () => <div>Loading slides</div>,
    });
    isFetching = true;
    openCitation({ fileId: 'file_slides', name: 'deck.pptx' });
    const { rerender } = render(<PortalFilePreview />);
    expect(screen.getByText('Loading slides')).toBeInTheDocument();

    openCitation({ fileId: 'file_video', name: 'lecture.mp4', videoSeek: { startTime: 0 } });
    rerender(<PortalFilePreview />);
    expect(screen.queryByText('Loading slides')).toBeNull();
    expect(await screen.findByRole('status')).toBeInTheDocument();
    expect(screen.queryByTestId('file-viewer')).toBeNull();

    isFetching = false;
    rerender(<PortalFilePreview />);
    expect(screen.getByTestId('file-viewer')).toBeInTheDocument();
    expect(viewerProps.at(-1)).toMatchObject({ name: 'lecture.mp4', videoSeek: { startTime: 0 } });
  });

  it('switches from the editor to the player for an answer timestamp without a transcript', async () => {
    const { default: PortalFilePreview } = await import('@/features/Portal/FilePreview/Body');
    vi.spyOn(fileEditor, 'useBusinessFileEditor').mockReturnValue({
      editor: {
        Editor: () => <div>Video editor</div>,
        file: { fileId: 'edited', name: 'edited.mp4', url: '/edited.mp4' },
        revalidate: vi.fn(),
      },
      isLoading: false,
    });
    openCitation({ fileId: 'file_video' });
    const { rerender } = render(<PortalFilePreview />);
    expect(screen.getByText('Video editor')).toBeInTheDocument();

    openCitation({ fileId: 'file_video', videoSeek: { startTime: 42 } });
    rerender(<PortalFilePreview />);
    expect(screen.getByTestId('file-viewer')).toBeInTheDocument();
    expect(viewerProps.at(-1)).toMatchObject({ name: 'lecture.mp4', videoSeek: { startTime: 42 } });
  });

  it('opens the player at the citation and keeps its transcript available', async () => {
    const { default: ChunkItem } =
      await import('@/features/Conversation/Messages/components/FileChunks/ChunkItem');
    const { default: PortalFilePreview } = await import('@/features/Portal/FilePreview/Body');
    const video = { ...file, fileType: 'video/mp4', id: 'file_video', name: 'lecture.mp4' };
    const text = '[00:02:02–00:02:25] Example';
    const chunk = {
      startTime: 122.7,
      fileId: video.id,
      fileType: video.fileType,
      fileUrl: '/lecture.mp4',
      filename: video.name,
      id: 'chunk',
      index: 1,
      text,
    };
    const { rerender } = render(<ChunkItem {...chunk} fileType={'text/plain'} />);
    expect(screen.queryByText('00:02:02–00:02:25')).toBeNull();
    rerender(<ChunkItem {...chunk} />);
    fireEvent.click(screen.getByText('00:02:02–00:02:25'));
    expect(openCitation).toHaveBeenCalledTimes(1);
    expect(openCitation).toHaveBeenCalledWith({
      chunkId: 'chunk',
      chunkText: text,
      fileId: video.id,
      videoSeek: { startTime: 122.7 },
    });
    render(<PortalFilePreview />);
    expect(viewerProps.at(-1)).toMatchObject({ videoSeek: { startTime: 122.7 } });
  });
});
