import { FileTypeIcon, MaterialFileTypeIcon } from '@lobehub/ui';
import React, { memo } from 'react';

import { mimeTypeMap } from './config';
import { useIconLoadFallback } from './useIconLoadFallback';

interface FileListProps {
  fileName: string;
  fileType?: string;
  isDirectory?: boolean;
  size?: number;
  variant?: 'raw' | 'file' | 'folder';
}

const FileIcon = memo<FileListProps>(({ fileName, size, variant = 'raw', isDirectory }) => {
  const iconLoad = useIconLoadFallback(fileName);

  if (isDirectory)
    return (
      <MaterialFileTypeIcon
        fallbackUnknownType={false}
        filename={fileName}
        size={size}
        type={'folder'}
        variant={variant}
      />
    );

  // MaterialFileTypeIcon calls `filename.split`, so a missing name would crash the tree.
  if (!fileName)
    return <MaterialFileTypeIcon filename={''} size={size} type={'file'} variant={variant} />;

  const ext = fileName.includes('.') ? fileName.split('.').pop()?.toLowerCase() : undefined;

  // The Material icons are SVGs fetched from a CDN. When that request fails the
  // browser draws a broken image with the filename as alt text, so fall back to
  // the locally drawn file-type icon instead.
  if (iconLoad.failed || (ext && Object.hasOwn(mimeTypeMap, ext)))
    return (
      <FileTypeIcon
        color={ext ? mimeTypeMap[ext] : undefined}
        filetype={ext?.toUpperCase()}
        size={size}
        type={'file'}
      />
    );

  return (
    <MaterialFileTypeIcon
      filename={fileName}
      size={size}
      type={'file'}
      variant={variant}
      onError={iconLoad.onError}
    />
  );
});

export default FileIcon;
