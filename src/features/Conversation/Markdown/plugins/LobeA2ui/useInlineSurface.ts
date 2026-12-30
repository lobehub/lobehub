import { useMemo } from 'react';

import { useChatStore } from '@/store/chat';
import { messageStateSelectors } from '@/store/chat/selectors';

import { findSurfaceActionMessage } from '../../../Messages/User/cardAction';
import { useConversationStore } from '../../../store';
import { inlineFenceIndex, inlineSurfaceId } from './inlineSurface';

export const useInlineSurface = (id: string, source: string, nodeIndex: number) => {
  const writing = useChatStore(messageStateSelectors.isMessageGenerating(id));
  const content = useConversationStore((s) =>
    writing ? undefined : s.dbMessages.find((message) => message.id === id)?.content,
  );
  // While streaming, each fence can be parsed as its own block and numbered 0; only the settled
  // message says which fence this is, so a card acts and looks up its lock only once it settles.
  const settledIndex = useMemo(() => inlineFenceIndex(content, source), [content, source]);
  const surfaceId = inlineSurfaceId(id, settledIndex ?? nodeIndex);
  const actionMessage = useConversationStore((s) =>
    writing ? undefined : findSurfaceActionMessage(s.dbMessages, surfaceId),
  );
  return { actionMessage, surfaceId, writing };
};
