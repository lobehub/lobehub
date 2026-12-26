'use client';

import type { BuiltinInspectorProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { FilePathDisplay } from '../../components/FilePathDisplay';
import { InspectorRow } from '../../components/InspectorRow';

interface ListFilesArgs {
  directoryPath?: string;
  path?: string;
}

export const createListLocalFilesInspector = (translationKey: string) => {
  const Inspector = memo<BuiltinInspectorProps<ListFilesArgs, any>>(
    ({ args, partialArgs, isArgumentsStreaming, pluginState, isLoading }) => {
      const { t } = useTranslation('plugin');

      const dirPath = args?.path || args?.directoryPath || partialArgs?.path || '';
      const resultCount = pluginState?.totalCount ?? pluginState?.files?.length ?? 0;

      const active = isArgumentsStreaming || isLoading;

      return (
        <InspectorRow
          active={active}
          meta={!active && resultCount > 0 && t('builtins.inspector.items', { count: resultCount })}
          subject={dirPath && <FilePathDisplay isDirectory filePath={dirPath} />}
          title={t(translationKey as any)}
        />
      );
    },
  );
  Inspector.displayName = 'ListLocalFilesInspector';
  return Inspector;
};
