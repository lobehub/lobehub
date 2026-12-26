'use client';

import { FilePathDisplay, InspectorRow, LineStats } from '@lobechat/shared-tool-ui/components';
import type { BuiltinInspectorProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { type CodexFileChangeArgs, type CodexFileChangeState, getFileChangeStats } from './utils';

const FileChangeInspector = memo<BuiltinInspectorProps<CodexFileChangeArgs, CodexFileChangeState>>(
  ({ args, partialArgs, isArgumentsStreaming, isLoading, pluginState }) => {
    const { t } = useTranslation('plugin');
    const stats = getFileChangeStats(args || partialArgs, pluginState);
    const isEditing = isArgumentsStreaming || isLoading;
    const summary = isEditing
      ? t('builtins.codex.fileChange.editing', { defaultValue: 'Editing files' })
      : stats.total > 0
        ? t('builtins.codex.fileChange.editedFiles', {
            count: stats.total,
            defaultValue: stats.total === 1 ? 'Edited {{count}} file' : 'Edited {{count}} files',
          })
        : t('builtins.codex.fileChange.noChanges', { defaultValue: 'No file changes' });

    return (
      <InspectorRow
        active={isEditing}
        subject={stats.firstPath && <FilePathDisplay filePath={stats.firstPath} />}
        title={summary}
        meta={
          <LineStats
            hideZeroDeltas
            linesAdded={stats.linesAdded}
            linesDeleted={stats.linesDeleted}
          />
        }
      />
    );
  },
);

FileChangeInspector.displayName = 'CodexFileChangeInspector';

export default FileChangeInspector;
