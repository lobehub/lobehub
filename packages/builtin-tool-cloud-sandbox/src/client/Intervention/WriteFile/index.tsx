'use client';

import type { BuiltinInterventionProps } from '@lobechat/types';
import { Flexbox, Highlighter, Text } from '@lobehub/ui';
import { memo } from 'react';

import { getWriteFilePreview } from '../args';

interface WriteLocalFileParams {
  content: string;
  createDirectories?: boolean;
  path: string;
}

const WriteFile = memo<BuiltinInterventionProps<WriteLocalFileParams>>(({ args }) => {
  const path = args?.path;
  // Empty until `content` streams in (or when the model omitted it).
  const preview = getWriteFilePreview(args?.content);

  return (
    <Flexbox gap={8}>
      <Text>Write to file: {path}</Text>
      {preview && (
        <Highlighter
          wrap
          language={'text'}
          showLanguage={false}
          style={{ maxHeight: 200, overflow: 'auto', padding: '4px 8px' }}
          variant={'outlined'}
        >
          {preview}
        </Highlighter>
      )}
    </Flexbox>
  );
});

export default WriteFile;
