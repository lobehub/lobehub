'use client';

import { Flexbox } from '@lobehub/ui';
import { memo } from 'react';

import FileViewer from '@/features/FileViewer';
import FileLoading from '@/features/FileViewer/FileLoading';
import ImageEditTools from '@/features/FileViewer/ImageEditTools';

import { useFileDetail } from './useFileDetail';

interface FilePreviewerProps {
  fileId?: string;
  onClose?: () => void;
}

const FilePreviewer = memo<FilePreviewerProps>(({ fileId, onClose }) => {
  const { Editor, file, isLoading } = useFileDetail(fileId);

  if (!fileId) return null;
  if (isLoading) return <FileLoading />;
  if (!file) return null;

  const viewer = <FileViewer {...file} imageTools={<ImageEditTools />} onClose={onClose} />;
  // An editor has its own toolbar and scrolling, so it takes the whole page.
  if (Editor) return <Editor fallback={viewer} />;

  return (
    <Flexbox height={'100%'} width={'100%'}>
      <Flexbox flex={1} height={'100%'} style={{ overflow: 'auto' }}>
        {viewer}
      </Flexbox>
    </Flexbox>
  );
});

FilePreviewer.displayName = 'FilePreviewer';

export default FilePreviewer;
