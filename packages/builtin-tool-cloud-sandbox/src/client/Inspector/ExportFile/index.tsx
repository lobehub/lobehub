'use client';

import { FilePathDisplay, InspectorRow } from '@lobechat/shared-tool-ui/components';
import type { BuiltinInspectorProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { ExportFileState } from '../../../types';

interface ExportFileArgs {
  path?: string;
}

export const ExportFileInspector = memo<BuiltinInspectorProps<ExportFileArgs, ExportFileState>>(
  ({ args, partialArgs, isArgumentsStreaming, pluginState, isLoading, result }) => {
    const { t } = useTranslation('plugin');

    const filePath = args?.path || partialArgs?.path || '';
    const active = isArgumentsStreaming || isLoading;

    return (
      <InspectorRow
        active={active}
        error={!active && pluginState?.success === false && !result?.error}
        subject={filePath && <FilePathDisplay filePath={filePath} />}
        title={t('builtins.lobe-cloud-sandbox.apiName.exportFile')}
      />
    );
  },
);

ExportFileInspector.displayName = 'ExportFileInspector';
