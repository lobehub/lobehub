'use client';

import type { RenameLocalFileParams } from '@lobechat/electron-client-ipc';
import { FilePathDisplay, InspectorRow } from '@lobechat/shared-tool-ui/components';
import type { BuiltinInspectorProps } from '@lobechat/types';
import path from 'path-browserify-esm';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { LocalRenameFileState } from '../../..';

export const RenameLocalFileInspector = memo<
  BuiltinInspectorProps<RenameLocalFileParams, LocalRenameFileState>
>(({ args, partialArgs, isArgumentsStreaming }) => {
  const { t } = useTranslation('plugin');

  const filePath = args?.path || partialArgs?.path || '';
  const newName = args?.newName || partialArgs?.newName || '';

  // Get the old filename from path
  const oldName = filePath ? path.basename(filePath) : '';

  return (
    <InspectorRow
      active={isArgumentsStreaming}
      subject={oldName && <FilePathDisplay filePath={oldName} />}
      title={t('builtins.lobe-local-system.apiName.renameLocalFile')}
      to={newName && <FilePathDisplay filePath={newName} />}
    />
  );
});

RenameLocalFileInspector.displayName = 'RenameLocalFileInspector';
