'use client';

import {
  FilePathDisplay,
  getFileLanguage,
  getFileName,
  KindDot,
  LineStats,
} from '@lobechat/shared-tool-ui/components';
import {
  ToolResult,
  ToolResultDiff,
  ToolResultEmpty,
  ToolResultList,
  ToolResultRow,
} from '@lobechat/shared-tool-ui/tool-result';
import type { BuiltinRenderProps } from '@lobechat/types';
import { Flexbox } from '@lobehub/ui';
import { Fragment, memo } from 'react';
import { useTranslation } from 'react-i18next';

import {
  type CodexFileChangeArgs,
  type CodexFileChangeState,
  getFileChangeData,
  getFileChangeKind,
  getFileChangeStats,
} from './utils';

const FileChangeRender = memo<BuiltinRenderProps<CodexFileChangeArgs, CodexFileChangeState>>(
  ({ args, pluginState }) => {
    const { t } = useTranslation('plugin');
    const stats = getFileChangeStats(args, pluginState);
    const data = getFileChangeData(args, pluginState);

    if (stats.total === 0)
      return (
        <ToolResult>
          <ToolResultEmpty>
            {t('builtins.codex.fileChange.noChanges', { defaultValue: 'No file changes' })}
          </ToolResultEmpty>
        </ToolResult>
      );

    const renderFile = ({
      kind,
      linesAdded,
      linesDeleted,
      path,
    }: (typeof data.changes)[number]) => (
      <ToolResultRow
        icon={<KindDot kind={getFileChangeKind(kind)} />}
        meta={<LineStats linesAdded={linesAdded} linesDeleted={linesDeleted} />}
        title={
          path ? (
            <Flexbox horizontal align={'center'}>
              <FilePathDisplay filePath={path} />
            </Flexbox>
          ) : (
            t('builtins.codex.fileChange.unknownFile', { defaultValue: 'Unknown file' })
          )
        }
      />
    );

    // Without diffs the files are one list; with them each file heads its own diff.
    if (!data.changes.some((change) => change.diffText))
      return (
        <ToolResult>
          <ToolResultList>
            {data.changes.map((change, index) => (
              <Fragment key={`${change.path}-${index}`}>{renderFile(change)}</Fragment>
            ))}
          </ToolResultList>
        </ToolResult>
      );

    return (
      <ToolResult>
        {data.changes.map((change, index) => (
          <Fragment key={`${change.path}-${index}`}>
            <ToolResultList>{renderFile(change)}</ToolResultList>
            {change.diffText && (
              <ToolResultDiff
                fileName={getFileName(change.path || '')}
                language={getFileLanguage(change.path || '')}
                patch={change.diffText}
              />
            )}
          </Fragment>
        ))}
      </ToolResult>
    );
  },
);

FileChangeRender.displayName = 'CodexFileChangeRender';

export default FileChangeRender;
