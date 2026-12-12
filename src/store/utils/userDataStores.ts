import { unstable_batchedUpdates } from 'react-dom';

import { resetAccountPoolUserData } from '@/business/client/accountPool/storeHooks';
import { resetChannelUserData } from '@/business/client/channel/storeHooks';
import { useAgentStore } from '@/store/agent';
import { agentDocumentActions } from '@/store/agentDocument';
import { useAgentGroupStore } from '@/store/agentGroup';
import { useAgentQuotaStore } from '@/store/agentQuota';
import { useChatStore } from '@/store/chat';
import { resetGatewayMuxRegistry } from '@/store/chat/slices/agentRun/actions/transports/gateway/muxRegistry';
import { useDiscoverStore } from '@/store/discover';
import { useDocumentStore } from '@/store/document';
import { documentCommentActions } from '@/store/documentComment';
import { useEvalStore } from '@/store/eval';
import { expertiseActions } from '@/store/expertise';
import { useFileStore } from '@/store/file';
import { useHomeStore } from '@/store/home';
import { useImageStore } from '@/store/image';
import { integrationActions } from '@/store/integration';
import { useKnowledgeBaseStore } from '@/store/library';
import { mcpAppActions } from '@/store/mcpApp/action';
import { useMentionStore } from '@/store/mention';
import { messengerActions } from '@/store/messenger';
import { useNotebookStore } from '@/store/notebook';
import { pageActions } from '@/store/page';
import { projectFileActions } from '@/store/projectFile';
import { resourcePermissionActions } from '@/store/resourcePermission';
import { sandboxActions } from '@/store/sandbox';
import { useSessionStore } from '@/store/session';
import { statsActions } from '@/store/stats';
import { useTaskStore } from '@/store/task';
import { useToolStore } from '@/store/tool';
import { useUserStore } from '@/store/user';
import { useUserMemoryStore } from '@/store/userMemory';
import type { ResetableStore } from '@/store/utils/resetableStore';
import { useVideoStore } from '@/store/video';
import { workActions } from '@/store/work';

interface ResetableStoreApi {
  getState: () => ResetableStore;
}

const resetableStores: ResetableStoreApi[] = [
  useAgentGroupStore,
  useAgentQuotaStore,
  useAgentStore,
  useChatStore,
  useDiscoverStore,
  useDocumentStore,
  useEvalStore,
  useFileStore,
  useHomeStore,
  useImageStore,
  useKnowledgeBaseStore,
  useMentionStore,
  useNotebookStore,
  useSessionStore,
  useTaskStore,
  useToolStore,
  useUserMemoryStore,
  useUserStore,
  useVideoStore,
];

const resetableActions: ResetableStore[] = [
  { reset: resetAccountPoolUserData },
  { reset: resetChannelUserData },
  mcpAppActions,
  agentDocumentActions,
  expertiseActions,
  integrationActions,
  messengerActions,
  documentCommentActions,
  pageActions,
  projectFileActions,
  resourcePermissionActions,
  sandboxActions,
  statsActions,
  workActions,
];

export interface StoreActions extends ResetableStore {}

const createStoreActions = (
  stores: ResetableStoreApi[],
  actions: ResetableStore[],
): StoreActions => ({
  reset: () => {
    // Drop the per-user gateway socket(s) before the stores they feed are
    // wiped — a new data context must not inherit the old identity's socket.
    resetGatewayMuxRegistry();
    unstable_batchedUpdates(() => {
      for (const store of stores) {
        store.getState().reset();
      }
      for (const action of actions) {
        action.reset();
      }
    });
  },
});

export const stores = createStoreActions(resetableStores, resetableActions);
