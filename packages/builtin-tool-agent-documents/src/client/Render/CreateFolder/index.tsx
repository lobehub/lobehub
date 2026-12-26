'use client';

import { ToolResult, ToolResultFields } from '@lobechat/shared-tool-ui/tool-result';
import type { BuiltinRenderProps } from '@lobechat/types';
import { Flexbox, Tag } from '@lobehub/ui';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { CreateFolderArgs, CreateFolderState } from '../../../types';
import DocumentRef from '../../shared/DocumentRef';
import { useAgentDocumentLookup } from '../../shared/useAgentDocumentLookup';

/** Where the folder lives, and whether an existing one was reused. Its name is in the title row. */
const CreateFolderRender = memo<
  Pick<BuiltinRenderProps<CreateFolderArgs, CreateFolderState>, 'args' | 'pluginState'>
>(({ args, pluginState }) => {
  const { t } = useTranslation('plugin');
  const { lookup } = useAgentDocumentLookup();

  if (!pluginState?.title && !args?.title) return null;

  return (
    <ToolResult>
      <ToolResultFields
        items={[
          {
            label: t('builtins.lobe-agent-documents.ref.location'),
            value: (
              <Flexbox horizontal align={'center'} gap={8}>
                <DocumentRef lookup={lookup} refId={args?.parentId} />
                {pluginState?.created === false && (
                  <Tag size={'small'}>{t('builtins.lobe-agent-documents.createFolder.reused')}</Tag>
                )}
              </Flexbox>
            ),
          },
        ]}
      />
    </ToolResult>
  );
});

CreateFolderRender.displayName = 'CreateFolderRender';

export default CreateFolderRender;
