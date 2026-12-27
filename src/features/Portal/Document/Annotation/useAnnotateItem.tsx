'use client';

import type { DocumentCommentSelectionAnchor } from '@lobechat/types';
import { HIDE_TOOLBAR_COMMAND, type IEditor } from '@lobehub/editor';
import type { ChatInputActionsProps } from '@lobehub/editor/react';
import { Block, Icon } from '@lobehub/ui';
import { HighlighterIcon } from 'lucide-react';
import { useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';

import { captureSelectionAnchor } from '@/features/PageEditor/DocumentComments/anchor/textAnchor';

import { annotationActions } from './store';
import { useAnnotationTarget } from './target';

/**
 * "Annotate" on the reading body's selection toolbar.
 *
 * The selection is read on pointer-down: the toolbar sits outside the body, so pressing it
 * collapses the selection before a click arrives.
 */
export const useAnnotateItem = (
  editor: IEditor | undefined,
  documentId: string | undefined,
): ChatInputActionsProps['items'] => {
  const { t } = useTranslation('chat');
  const target = useAnnotationTarget();
  const captured = useRef<DocumentCommentSelectionAnchor | null>(null);

  return useMemo(() => {
    if (!editor || !documentId || !target) return [];
    const label = t('agentDocument.annotation.action');
    return [
      {
        children: (
          <Block
            clickable
            horizontal
            align={'center'}
            gap={8}
            paddingBlock={6}
            paddingInline={12}
            variant={'borderless'}
            onClick={() => {
              const anchor = captured.current ?? captureSelectionAnchor(editor.getRootElement());
              captured.current = null;
              if (!anchor) return;
              annotationActions.open(documentId, { anchor });
              editor.dispatchCommand(HIDE_TOOLBAR_COMMAND, undefined);
              window.getSelection()?.removeAllRanges();
            }}
            onMouseDown={(event) => {
              event.preventDefault();
              captured.current = captureSelectionAnchor(editor.getRootElement());
            }}
          >
            <Icon icon={HighlighterIcon} />
            <span>{label}</span>
          </Block>
        ),
        key: 'annotate',
        label,
        onClick: () => {},
      },
    ];
  }, [documentId, editor, t, target]);
};
