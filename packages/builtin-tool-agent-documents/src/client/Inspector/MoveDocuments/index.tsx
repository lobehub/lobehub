'use client';

import { InspectorRow } from '@lobechat/shared-tool-ui/components';
import type { BuiltinInspectorProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { MoveDocumentsArgs, MoveDocumentsState } from '../../../types';

export const MoveDocumentsInspector = memo<
  BuiltinInspectorProps<MoveDocumentsArgs, MoveDocumentsState>
>(({ args, partialArgs, isArgumentsStreaming, isLoading, pluginState }) => {
  const { t } = useTranslation('plugin');

  const ids = args?.ids || partialArgs?.ids;
  const count = pluginState?.movedCount ?? ids?.length;

  return (
    <InspectorRow
      active={isArgumentsStreaming || isLoading}
      title={t('builtins.lobe-agent-documents.apiName.moveDocuments')}
      error={
        !!pluginState?.failedCount &&
        t('builtins.lobe-agent-documents.inspector.failedCount', { count: pluginState.failedCount })
      }
      subject={
        count !== undefined && t('builtins.lobe-agent-documents.inspector.docCount', { count })
      }
    />
  );
});

MoveDocumentsInspector.displayName = 'MoveDocumentsInspector';

export default MoveDocumentsInspector;
