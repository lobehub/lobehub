'use client';

import type { BuiltinInspectorProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { LineStats } from '../../components/FileChangeStats';
import { FilePathDisplay } from '../../components/FilePathDisplay';
import { InspectorRow } from '../../components/InspectorRow';

interface WriteFileArgs {
  content?: string;
  file_path?: string;
  filePath?: string;
  path?: string;
}

export const createWriteLocalFileInspector = (translationKey: string) => {
  const Inspector = memo<BuiltinInspectorProps<WriteFileArgs, any>>(
    ({ args, partialArgs, isArgumentsStreaming, isLoading }) => {
      const { t } = useTranslation('plugin');

      const filePath =
        args?.path ||
        args?.filePath ||
        args?.file_path ||
        partialArgs?.path ||
        partialArgs?.filePath ||
        partialArgs?.file_path ||
        '';
      const lineCount = args?.content?.split('\n').length;

      const active = isArgumentsStreaming || isLoading;

      return (
        <InspectorRow
          active={active}
          meta={!active && !!lineCount && <LineStats hideZeroDeltas linesAdded={lineCount} />}
          subject={filePath && <FilePathDisplay filePath={filePath} />}
          title={t(translationKey as any)}
        />
      );
    },
  );
  Inspector.displayName = 'WriteLocalFileInspector';
  return Inspector;
};
