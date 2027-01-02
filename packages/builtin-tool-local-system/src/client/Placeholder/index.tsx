'use client';

import { ToolResult, ToolResultLoadingRows } from '@lobechat/shared-tool-ui/tool-result';
import { memo } from 'react';

/** Files on their way, while a folder is read or a search runs. */
export const FilesPlaceholder = memo(() => (
  <ToolResult>
    <ToolResultLoadingRows rows={4} />
  </ToolResult>
));

FilesPlaceholder.displayName = 'LocalSystemFilesPlaceholder';
