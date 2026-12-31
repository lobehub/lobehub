'use client';

import { ToolResult, ToolResultDiff } from '@lobechat/shared-tool-ui/tool-result';
import type { BuiltinRenderProps } from '@lobechat/types';
import { Skeleton } from '@lobehub/ui';
import path from 'path-browserify-esm';
import { memo } from 'react';

interface EditArgs {
  file_path?: string;
  new_string?: string;
  old_string?: string;
  replace_all?: boolean;
}

const Edit = memo<BuiltinRenderProps<EditArgs>>(({ args }) => {
  if (!args) return <Skeleton.Text rows={4} />;

  const filePath = args.file_path || '';
  const fileName = filePath ? path.basename(filePath) : '';
  const ext = filePath ? path.extname(filePath).slice(1).toLowerCase() : '';

  return (
    <ToolResult>
      <ToolResultDiff
        fileName={fileName}
        language={ext || undefined}
        newContent={args.new_string ?? ''}
        oldContent={args.old_string ?? ''}
      />
    </ToolResult>
  );
});

Edit.displayName = 'ClaudeCodeEdit';

export default Edit;
