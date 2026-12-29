'use client';

import type { EditFileState } from '@lobechat/tool-runtime';
import type { BuiltinInspectorProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { LineStats } from '../../components/FileChangeStats';
import { FilePathDisplay } from '../../components/FilePathDisplay';
import { InspectorRow } from '../../components/InspectorRow';

interface EditFileArgs {
  all?: boolean;
  file_path?: string;
  path?: string;
  replace?: string;
  search?: string;
}

export interface EditLocalFileInspectorProps extends BuiltinInspectorProps<
  EditFileArgs,
  EditFileState
> {
  translationKey: string;
}

export const EditLocalFileInspector = memo<EditLocalFileInspectorProps>(
  ({ args, partialArgs, isArgumentsStreaming, pluginState, isLoading, translationKey }) => {
    const { t } = useTranslation('plugin');

    const filePath =
      args?.file_path || args?.path || partialArgs?.file_path || partialArgs?.path || '';

    const active = isArgumentsStreaming || isLoading;

    return (
      <InspectorRow
        active={active}
        subject={filePath && <FilePathDisplay filePath={filePath} />}
        title={t(translationKey as any)}
        meta={
          !active && (
            <LineStats
              hideZeroDeltas
              linesAdded={pluginState?.linesAdded}
              linesDeleted={pluginState?.linesDeleted}
            />
          )
        }
      />
    );
  },
);

EditLocalFileInspector.displayName = 'EditLocalFileInspector';

export const createEditLocalFileInspector = (translationKey: string) => {
  const Inspector = memo<BuiltinInspectorProps<any, any>>((props) => (
    <EditLocalFileInspector {...props} translationKey={translationKey} />
  ));
  Inspector.displayName = 'EditLocalFileInspector';
  return Inspector;
};
