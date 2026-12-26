import { ICON_SIZE } from '@lobechat/const/iconSize';
import { ToolResult, ToolResultList, ToolResultRow } from '@lobechat/shared-tool-ui/tool-result';
import type { BuiltinRenderProps } from '@lobechat/types';
import { MaterialFileTypeIcon } from '@lobehub/ui';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { FileContentDetail, ReadKnowledgeArgs, ReadKnowledgeState } from '../../../types';

const ReadKnowledge = memo<BuiltinRenderProps<ReadKnowledgeArgs, ReadKnowledgeState>>(
  ({ pluginState }) => {
    const { t } = useTranslation('plugin');
    const files = pluginState?.files;

    if (!files || files.length === 0) return null;

    /** How much of the file was read: a range when it was a part, else its length. */
    const extent = ({
      endLine,
      startLine,
      totalCharCount,
      totalLineCount,
      truncated,
    }: FileContentDetail) => {
      if (startLine && endLine && (truncated || startLine > 1))
        return t('builtins.builtin-knowledge-base.render.lineRange', {
          end: endLine.toLocaleString(),
          start: startLine.toLocaleString(),
          total: totalLineCount?.toLocaleString() ?? '…',
        });

      return totalCharCount
        ? t('search.crawPages.characters', { count: totalCharCount })
        : undefined;
    };

    return (
      <ToolResult>
        <ToolResultList>
          {files.map((file) => (
            <ToolResultRow
              description={file.preview}
              descriptionRows={2}
              error={file.error}
              key={file.fileId}
              meta={file.error ? undefined : extent(file)}
              title={file.filename}
              icon={
                <MaterialFileTypeIcon
                  filename={file.filename}
                  size={ICON_SIZE.sm}
                  type={'file'}
                  variant={'raw'}
                />
              }
            />
          ))}
        </ToolResultList>
      </ToolResult>
    );
  },
);

ReadKnowledge.displayName = 'ReadKnowledge';

export default ReadKnowledge;
