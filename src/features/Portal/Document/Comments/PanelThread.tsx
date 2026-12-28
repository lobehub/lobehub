'use client';

import type { DocumentCommentThread } from '@lobechat/types';
import { ActionIcon } from '@lobehub/ui';
import { MessageSquareShareIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import Thread from '@/features/PageEditor/DocumentComments/Thread';

import { handoffActions } from './handoffStore';
import { useHandoffTarget } from './handoffTarget';
import { useHandoff } from './useHandoff';

interface PanelThreadProps extends DocumentCommentThread {
  documentId: string;
  onMutated: () => void | Promise<void>;
  showQuote?: boolean;
}

/** A comment thread that can also be put into the conversation beside the document. */
const PanelThread = ({ documentId, onMutated, replyCount, root, showQuote }: PanelThreadProps) => {
  const { t } = useTranslation('chat');
  const target = useHandoffTarget();
  const { handOff, pending } = useHandoff(documentId);
  const label = t('agentDocument.comment.addToChat');

  return (
    <Thread
      compact
      documentId={documentId}
      replyCount={replyCount}
      root={root}
      showQuote={showQuote}
      rootActions={
        target && (
          <ActionIcon
            aria-label={label}
            icon={MessageSquareShareIcon}
            loading={pending}
            size={'small'}
            title={label}
            onClick={() => void handOff([root.id])}
          />
        )
      }
      onMutated={onMutated}
      onReplied={() => {
        if (target) handoffActions.mark(documentId, root.id);
      }}
    />
  );
};

export default PanelThread;
