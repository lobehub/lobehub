'use client';

import { InspectorRow } from '@lobechat/shared-tool-ui/components';
import type { BuiltinInspectorProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { ListDocumentsArgs, ListDocumentsState } from '../../../types';

export const ListDocumentsInspector = memo<
  BuiltinInspectorProps<ListDocumentsArgs, ListDocumentsState>
>(({ args, partialArgs, pluginState, isArgumentsStreaming, isLoading }) => {
  const { t } = useTranslation('plugin');

  const scope = args?.scope || partialArgs?.scope;
  // The read path projects the row list away and pins its size as
  // `documentCount`; the array is only here for a payload that predates that.
  const count = pluginState?.documentCount ?? pluginState?.documents?.length;

  return (
    <InspectorRow
      active={isArgumentsStreaming || isLoading}
      title={t('builtins.lobe-agent-documents.apiName.listDocuments')}
      meta={[
        scope && t(`builtins.lobe-agent-documents.inspector.scope.${scope}` as const),
        typeof count === 'number' &&
          t('builtins.lobe-agent-documents.inspector.docCount', { count }),
      ]}
    />
  );
});

ListDocumentsInspector.displayName = 'ListDocumentsInspector';

export default ListDocumentsInspector;
