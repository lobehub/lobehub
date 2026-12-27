import { useEffect, useRef, useState } from 'react';

import { getElectronLocalFilePath } from '@/utils/electron/localFilePath';

export interface DroppedFile {
  name: string;
  path: string | null;
}

const hasFiles = (event: DragEvent) => event.dataTransfer?.types.includes('Files') ?? false;

/**
 * Whether files are being dragged over the window; dropping them calls `onDrop` with where they were
 * let go, and `onHover` follows where they are until then (undefined once gone), in client
 * coordinates.
 */
export const useFileDrop = (
  onDrop: (files: DroppedFile[], at: { x: number; y: number }) => void,
  onHover?: (at: { x: number; y: number } | undefined) => void,
) => {
  const [dragging, setDragging] = useState(false);
  const onDropRef = useRef(onDrop);
  onDropRef.current = onDrop;
  const onHoverRef = useRef(onHover);
  onHoverRef.current = onHover;

  useEffect(() => {
    // The whole window takes the drop: a file let go outside a drop target navigates to it.
    const onDragOver = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      event.dataTransfer!.dropEffect = 'copy';
      setDragging(true);
      onHoverRef.current?.({ x: event.clientX, y: event.clientY });
    };
    const onDragLeave = (event: DragEvent) => {
      if (event.relatedTarget) return;
      setDragging(false);
      onHoverRef.current?.(undefined);
    };
    const onDropFiles = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      setDragging(false);
      onHoverRef.current?.(undefined);
      onDropRef.current(
        [...event.dataTransfer!.files].map((file) => ({
          name: file.name,
          path: getElectronLocalFilePath(file),
        })),
        { x: event.clientX, y: event.clientY },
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
