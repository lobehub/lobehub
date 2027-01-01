import { PortalViewType } from '@/store/chat/slices/portal/initialState';
import { chatPortalSelectors } from '@/store/chat/slices/portal/selectors';
import type { ChatStore } from '@/store/chat/store';

/**
 * Land a thread the server created for this send: record it on the operation,
 * pivot the portal from the staged `isNew` thread to the persisted one, and
 * refresh the sidebar's nested list. Shared by both send transports — the
 * gateway path creates the thread through `execAgentTask.appContext.newThread`
 * and the client path through `sendMessageInServer.newThread`, but everything
 * downstream of "the row now exists" is identical.
 */
export const syncCreatedThread = (
  get: () => ChatStore,
  operationId: string,
  createdThreadId: string,
  sourceMessageId?: string,
): void => {
  get().updateOperationMetadata(operationId, { createdThreadId });

  // When the active portal view is already the Thread surface (the
  // main-page "create subtopic" flow staged it before sending), pivot it
  // from `isNew` → persisted thread id. Otherwise the thread was started
  // by a panel-hosted ConversationProvider (e.g. FloatingChatPanel inside
  // the Document portal) and we must NOT push a Thread view — doing so
  // would cover the host view the user is still reading.
  const currentPortalViewType = chatPortalSelectors.currentViewType(get());
  if (currentPortalViewType === PortalViewType.Thread) {
    get().openThreadInPortal(createdThreadId, sourceMessageId);
  } else {
    get().syncThreadInPortal(createdThreadId, sourceMessageId);
  }

  // Refresh threads list to update the sidebar
  void Promise.resolve(get().refreshThreads()).catch(console.error);
};
