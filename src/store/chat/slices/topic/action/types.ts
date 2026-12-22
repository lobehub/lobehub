import type { ChatStore } from '@/store/chat';
import type { StoreSetter } from '@/store/types';

export interface TopicActionContext {
  get: () => ChatStore;
  set: StoreSetter<ChatStore>;
}
