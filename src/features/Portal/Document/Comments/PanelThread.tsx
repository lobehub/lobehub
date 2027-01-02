'use client';

import type { DocumentCommentThread } from '@lobechat/types';
import { ActionIcon } from '@lobehub/ui';
import { MessageSquareShareIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import Thread from '@/features/PageEditor/DocumentComments/Thread';
import type { DocumentCommentsState } from '@/features/PageEditor/DocumentComments/useDocumentCommentsState';

import { handoffActions } from './handoffStore';
import { useHandoffTarget } from './handoffTarget';
import { useHandoff } from './useHandoff';

interface PanelThreadProps extends DocumentCommentThread {
  comments: DocumentCommentsState;
  onMutated: () => void | Promise<void>;
  showQuote?: boolean;
}

/** A comment thread that can also be put into the conversation beside the document. */
const PanelThread = ({ comments, onMutated, replyCount, root, showQuote }: PanelThreadProps) => {
  const { documentId, focus, handleReplyFocusMissing } = comments;
  const { t } = useTranslation('chat');
  const target = useHandoffTarget();
  const { handOff, pending } = useHandoff(documentId);
  const label = t('agentDocument.comment.addToChat');

  return (
    <Thread
      compact
      documentId={documentId}
      focus={focus?.rootCommentId === root.id ? focus : undefined}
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
      onFocusMissing={handleReplyFocusMissing}
      onMutated={onMutated}
      onReplied={() => {
        if (target) handoffActions.mark(documentId, root.id);
      }}
    />
  );
};

export default PanelThread;
