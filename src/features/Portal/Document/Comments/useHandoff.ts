import { toast } from '@lobehub/ui';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useEventCallback } from '@/hooks/useEventCallback';
import { useUserStore } from '@/store/user';
import { userProfileSelectors } from '@/store/user/slices/auth/selectors';

import { usePortalDocumentTitleState } from '../titleContext';
import { usePortalDocumentHeaderActions } from '../usePortalDocumentHeader';
import { handoffActions } from './handoffStore';
import { useHandoffTarget } from './handoffTarget';
import { loadHandoffThreads } from './loadHandoffThreads';
import { buildHandoffMessage } from './message';

/** Puts comment threads into the input beside the document, for the person to edit and send. */
export const useHandoff = (documentId: string) => {
  const { t } = useTranslation('chat');
  const target = useHandoffTarget();
  const { savedTitle, titleFallback } = usePortalDocumentTitleState();
  const { agentDocumentId, url } = usePortalDocumentHeaderActions();
  const myId = useUserStore(userProfileSelectors.userId);
  const [pending, setPending] = useState(false);

  const handOff = useEventCallback(async (rootIds: string[]) => {
    if (!target || pending) return;
    setPending(true);
    try {
      const threads = await loadHandoffThreads(rootIds);
      if (threads.length > 0) {
        const text = buildHandoffMessage(threads, {
          agentDocumentId,
          myId,
          t,
          title: savedTitle || titleFallback,
          url,
        });
        if (!target(text)) {
          toast.error(t('agentDocument.comment.noInput'));
          return;
        }
        toast.success(t('agentDocument.comment.added'));
      }
      handoffActions.unmark(documentId, rootIds);
    } catch {
      toast.error(t('agentDocument.comment.addFailed'));
    } finally {
      setPending(false);
    }
  });

  return { handOff, pending };
};
