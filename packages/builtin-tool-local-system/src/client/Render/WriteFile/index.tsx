import type { WriteLocalFileParams } from '@lobechat/electron-client-ipc';
import {
  ToolResult,
  ToolResultDiff,
  ToolResultSection,
  ToolResultText,
} from '@lobechat/shared-tool-ui/tool-result';
import type { BuiltinRenderProps } from '@lobechat/types';
import { Flexbox, Icon, Skeleton } from '@lobehub/ui';
import { ChevronRight } from 'lucide-react';
import path from 'path-browserify-esm';
import { memo } from 'react';

import { InlineHtmlPreview, isHtmlFile } from '@/components/HtmlPreview';
import { LocalFile, LocalFolder } from '@/features/LocalFile';

const buildNewFilePatch = (filePath: string, content: string) => {
  const hasTrailingNewline = content.endsWith('\n');
  const lines = content.split('\n');
  const bodyLines = hasTrailingNewline ? lines.slice(0, -1) : lines;
  const lineCount = bodyLines.length;
  const header = `--- /dev/null\n+++ b/${filePath}\n@@ -0,0 +1,${lineCount} @@\n`;
  const body = bodyLines.map((line) => `+${line}`).join('\n');
  return hasTrailingNewline
    ? `${header}${body}\n`
    : `${header}${body}\n\\ No newline at end of file\n`;
};

type WriteFileArgs = WriteLocalFileParams & {
  file_path?: string;
  filePath?: string;
};

const WriteFile = memo<BuiltinRenderProps<WriteFileArgs>>(({ args }) => {
  if (!args) return <Skeleton.Text rows={4} />;

  const filePath = args.path || args.filePath || args.file_path || '';
  const { base, dir } = path.parse(filePath);
  const ext = path.extname(filePath).slice(1).toLowerCase();
  const isHtml = isHtmlFile({ path: filePath });
  const isMarkdown = ext === 'md' || ext === 'mdx';

  // Code-type files render as a "new file" unified diff so the visual is
  // consistent with EditLocalFile's. Markdown keeps its rendered preview
  // because a rendered doc reads better than an all-green diff.
  if (!isMarkdown && !isHtml && args.content) {
    return (
      <ToolResult>
        <ToolResultDiff
          fileName={base}
          language={ext || undefined}
          patch={buildNewFilePatch(filePath, args.content)}
        />
      </ToolResult>
    );
  }

  return (
    <ToolResult>
      <ToolResultSection>
        <Flexbox horizontal align={'center'}>
          <LocalFolder path={dir} />
          <Icon icon={ChevronRight} />
          <LocalFile name={base} path={filePath} />
        </Flexbox>
      </ToolResultSection>
      {args.content &&
        (isHtml ? (
          <ToolResultSection flush maxHeight={false}>
            <Flexbox height={260}>
              <InlineHtmlPreview content={args.content} />
            </Flexbox>
          </ToolResultSection>
        ) : (
          <ToolResultText>{args.content}</ToolResultText>
        ))}
    </ToolResult>
  );
});

export default WriteFile;
