import { afterEach, beforeEach, vi } from 'vitest';

import { createReplicaState } from '@/libs/replica';
import { setScopedMutate } from '@/libs/swr';
import * as cacheScopeModule from '@/libs/swr/useCacheScope';

import { useAgentStore } from '../../store';

export const setupAgentActions = () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(cacheScopeModule, 'useCacheScope').mockImplementation(() =>
      cacheScopeModule.getCacheScope(),
    );
    setScopedMutate(vi.fn() as any);
    useAgentStore.setState({
      activeAgentId: undefined,
      agentConfigErrorMap: {},
      agentConfigReplica: createReplicaState(),
      agentMap: {},
      agentNotFoundMap: {},
      builtinAgentIdMap: {},
      builtinAgentMap: {},
      builtinAgentReplica: createReplicaState(),
      availableAgents: undefined,
      updateAgentConfigSignal: undefined,
      agentDocumentsMap: {},
      streamingSystemRole: undefined,
      streamingSystemRoleAgentId: undefined,
      streamingSystemRoleGeneration: 0,
      streamingSystemRoleInProgress: false,
      updateAgentMetaSignal: undefined,
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });
};
