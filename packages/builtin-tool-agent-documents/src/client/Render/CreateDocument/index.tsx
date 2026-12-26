'use client';

import { ToolResult, ToolResultText } from '@lobechat/shared-tool-ui/tool-result';
import type { BuiltinRenderProps } from '@lobechat/types';
import { ActionIcon, CopyButton, Flexbox, TooltipGroup } from '@lobehub/ui';
import { PanelRightClose, PanelRightOpen } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { useChatStore } from '@/store/chat';
import { chatPortalSelectors } from '@/store/chat/slices/portal/selectors';

import type { CreateDocumentArgs, CreateDocumentState } from '../../../types';

export type CreateDocumentRenderProps = Pick<
  BuiltinRenderProps<CreateDocumentArgs, CreateDocumentState>,
  'args' | 'pluginState'
>;

const CreateDocument = memo<CreateDocumentRenderProps>(({ args, pluginState }) => {
  const { t } = useTranslation('plugin');
  const [portalDocumentId, openDocument, closeDocument] = useChatStore((s) => [
    chatPortalSelectors.portalDocumentId(s),
    s.openDocument,
    s.closeDocument,
  ]);

  const content = args?.content;
  if (!args?.title || !content) return null;

  const documentId = pluginState?.readonly ? undefined : pluginState?.documentId;
  const isOpen = !!documentId && portalDocumentId === documentId;

  return (
    <ToolResult>
      <ToolResultText
        label={t('search.crawPages.characters', { count: content.length })}
        action={
          <TooltipGroup>
            <Flexbox horizontal gap={2}>
              <CopyButton
                content={content}
                size={'small'}
                title={t('builtins.lobe-notebook.actions.copy')}
              />
              {documentId && (
                <ActionIcon
                  icon={isOpen ? PanelRightClose : PanelRightOpen}
                  size={'small'}
                  title={t(
                    isOpen
                      ? 'builtins.lobe-notebook.actions.collapse'
                      : 'builtins.lobe-notebook.actions.edit',
                  )}
                  onClick={() => (isOpen ? closeDocument() : openDocument(documentId))}
                />
              )}
            </Flexbox>
          </TooltipGroup>
        }
      >
        {content}
      </ToolResultText>
    </ToolResult>
  );
});

CreateDocument.displayName = 'CreateDocument';

export default CreateDocument;
