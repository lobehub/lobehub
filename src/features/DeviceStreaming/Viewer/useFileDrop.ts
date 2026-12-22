import { useEffect, useRef, useState } from 'react';

import { getElectronLocalFilePath } from '@/utils/electron/localFilePath';

export interface DroppedFile {
  name: string;
  path: string | null;
}

const hasFiles = (event: DragEvent) => event.dataTransfer?.types.includes('Files') ?? false;

/** Whether files are being dragged over the window; dropping them calls `onDrop`. */
export const useFileDrop = (onDrop: (files: DroppedFile[]) => void) => {
  const [dragging, setDragging] = useState(false);
  const onDropRef = useRef(onDrop);
  onDropRef.current = onDrop;

  useEffect(() => {
    // The whole window takes the drop: a file let go outside a drop target navigates to it.
    const onDragOver = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      event.dataTransfer!.dropEffect = 'copy';
      setDragging(true);
    };
    const onDragLeave = (event: DragEvent) => {
      if (!event.relatedTarget) setDragging(false);
    };
    const onDropFiles = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      setDragging(false);
      onDropRef.current(
        [...event.dataTransfer!.files].map((file) => ({
          name: file.name,
          path: getElectronLocalFilePath(file),
        })),
      );
    };
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('dragleave', onDragLeave);
    window.addEventListener('drop', onDropFiles);
    return () => {
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('dragleave', onDragLeave);
      window.removeEventListener('drop', onDropFiles);
    };
  }, []);

  return dragging;
};
