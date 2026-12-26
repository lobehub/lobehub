'use client';

import { InspectorRow } from '@lobechat/shared-tool-ui/components';
import type { BuiltinInspectorProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { ModifyDocumentNodesArgs, ModifyDocumentNodesState } from '../../../types';
import { formatDocumentId } from '../formatDocumentId';

export const ModifyNodesInspector = memo<
  BuiltinInspectorProps<ModifyDocumentNodesArgs, ModifyDocumentNodesState>
>(({ args, partialArgs, pluginState, isArgumentsStreaming, isLoading }) => {
  const { t } = useTranslation('plugin');

  const id = args?.id || partialArgs?.id;
  const operations = args?.operations || partialArgs?.operations;
  const opCount = operations?.length ?? 0;
  const successCount = pluginState?.successCount;
  const totalCount = pluginState?.totalCount;

  return (
    <InspectorRow
      active={isArgumentsStreaming || isLoading}
      subject={formatDocumentId(id)}
      title={t('builtins.lobe-agent-documents.apiName.modifyNodes')}
      meta={
        typeof successCount === 'number' && typeof totalCount === 'number'
          ? t('builtins.lobe-agent-documents.inspector.opsResult', {
              success: successCount,
              total: totalCount,
            })
          : opCount > 0 && t('builtins.lobe-agent-documents.inspector.opsCount', { count: opCount })
      }
    />
  );
});

ModifyNodesInspector.displayName = 'ModifyNodesInspector';

export default ModifyNodesInspector;
