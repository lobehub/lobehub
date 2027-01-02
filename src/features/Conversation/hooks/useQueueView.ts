import isEqual from 'fast-deep-equal';

import { useChatStore } from '@/store/chat';
import { selectQueueView } from '@/store/chat/slices/operation/queueView';
import { useUserStore } from '@/store/user';
import { userGeneralSettingsSelectors } from '@/store/user/selectors';

import { useConversationStore } from '../store';

/** The conversation's follow-ups, split by where they show (see `selectQueueView`). */
export const useQueueView = () => {
  const context = useConversationStore((s) => s.context);
  const followUpMode = useUserStore(userGeneralSettingsSelectors.followUpBehavior);
  return useChatStore(selectQueueView(context, followUpMode), isEqual);
};
