'use client';

import {
  ToolResult,
  ToolResultFields,
  ToolResultList,
  ToolResultRow,
} from '@lobechat/shared-tool-ui/tool-result';
import type { BuiltinRenderProps } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { MoveDocumentResultItem, MoveDocumentsArgs, MoveDocumentsState } from '../../../types';
import DocumentRef from '../../shared/DocumentRef';
import { useAgentDocumentLookup } from '../../shared/useAgentDocumentLookup';

/** Result of moveDocuments: destination, then each document. Only what did not move says so. */
const MoveDocumentsRender = memo<
  Pick<BuiltinRenderProps<MoveDocumentsArgs, MoveDocumentsState>, 'args' | 'pluginState'>
>(({ args, pluginState }) => {
  const { t } = useTranslation('plugin');
  const { lookup } = useAgentDocumentLookup();

  const results: (Pick<MoveDocumentResultItem, 'id'> & Partial<MoveDocumentResultItem>)[] =
    pluginState?.results ?? (Array.isArray(args?.ids) ? args.ids.map((id) => ({ id })) : []);
  if (results.length === 0) return null;

  return (
    <ToolResult>
      <ToolResultFields
        items={[
          {
            label: t('builtins.lobe-agent-documents.moveDocuments.destination'),
            value: (
              <DocumentRef
                fallbackKind={'folder'}
                fallbackTitle={pluginState?.parentTitle}
                lookup={lookup}
                refId={pluginState?.parentId ?? args?.parentId}
              />
            ),
          },
        ]}
      />
      <ToolResultList>
        {results.map(({ error, id, status, title }) => (
          <ToolResultRow
            key={id}
            title={<DocumentRef fallbackTitle={title} lookup={lookup} refId={id} />}
            error={
              status === 'failed' &&
              (error || t('builtins.lobe-agent-documents.moveDocuments.status.failed'))
            }
            meta={
              status === 'unchanged' &&
              t('builtins.lobe-agent-documents.moveDocuments.status.unchanged')
            }
          />
        ))}
      </ToolResultList>
    </ToolResult>
  );
});

MoveDocumentsRender.displayName = 'MoveDocumentsRender';

export default MoveDocumentsRender;
