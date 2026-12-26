'use client';

import { ToolResult, ToolResultCode, ToolResultImages } from '@lobechat/shared-tool-ui/tool-result';
import type { BuiltinRenderProps } from '@lobechat/types';
import { memo } from 'react';

import type { ReadArtboardFileParams, ReadArtboardFileState } from '../../types';

/** The file as it is: an image as a picture, a page or stylesheet as its source. */
const ReadArtboardFile = memo<
  BuiltinRenderProps<ReadArtboardFileParams, ReadArtboardFileState, string>
>(({ args, content, pluginState }) => {
  const path = pluginState?.path ?? args?.path ?? '';
  if (pluginState?.images?.length)
    return <ToolResultImages alt={path} images={pluginState.images.map(({ url }) => ({ url }))} />;
  if (!content) return null;

  return (
    <ToolResult>
      <ToolResultCode language={path.split('.').pop()}>{content}</ToolResultCode>
    </ToolResult>
  );
});

ReadArtboardFile.displayName = 'ReadArtboardFile';

export default ReadArtboardFile;
