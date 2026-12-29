import type { ChatTopic, ConversationContext, GlobalServerConfig } from '@lobechat/types';
import { toast } from '@lobehub/ui';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import * as gatewayMode from '@/helpers/gatewayMode';
import { topicService } from '@/services/topic';
import * as agentStore from '@/store/agent';
import { useChatStore } from '@/store/chat';
import { selectRuntimeType } from '@/store/chat/slices/agentRun/actions/dispatch/agentDispatcher';
import {
  shouldUseConfiguredGatewayResume,
  shouldUseGatewayResume,
} from '@/store/chat/slices/agentRun/actions/entries/gatewayResume';
import { dbMessageSelectors } from '@/store/chat/slices/message/selectors';
import type { ChatStore } from '@/store/chat/store';

import { generationTarget } from './generationTarget';
import * as runtime from './heteroRun';

const context = { agentId: 'a', topicId: 't' } as ConversationContext;
const topic = { id: 't', metadata: { harness: 'go-v1' } } as ChatTopic;
const store = (row?: ChatTopic) =>
  ({
    topicDataMap: {},
    topicDetailMap: { t: row },
    isGatewayModeEnabled: () => false,
  }) as unknown as ChatStore;
const config = { goAgentGatewayUrl: 'https://go.example' } as GlobalServerConfig;

describe('an existing topic keeps its engine across retry and approval entry points', () => {
  afterEach(() => vi.restoreAllMocks());
  beforeEach(() => {
    vi.spyOn(gatewayMode, 'getGatewayServerConfig').mockReturnValue(config);
    vi.spyOn(useChatStore, 'getState').mockReturnValue(store(topic));
    vi.spyOn(runtime, 'ensureEffectiveAgencyAccess').mockResolvedValue(undefined);
    vi.spyOn(runtime, 'getEffectiveAgencyConfig').mockReturnValue({
      agencyConfig: undefined,
      isWorkspaceAgent: false,
      workspaceScoped: false,
    });
    vi.spyOn(toast, 'error').mockReturnValue({} as ReturnType<typeof toast.error>);
  });
  it('uses the bound engine for a deep link even when Lab configuration is unavailable', async () => {
    vi.spyOn(useChatStore, 'getState').mockReturnValue(store());
    vi.spyOn(topicService, 'getTopicDetail').mockResolvedValue(topic);
    expect(await generationTarget(context)).toMatchObject({ runtimeType: 'gateway', topic });
    expect(await shouldUseConfiguredGatewayResume(context, useChatStore.getState)).toBe(true);
  });
  it('retries and answers a bound topic on the previous engine where Go is not deployed', async () => {
    vi.spyOn(gatewayMode, 'getGatewayServerConfig').mockReturnValue(undefined);
    const read = vi.spyOn(topicService, 'getTopicDetail');
    expect(await generationTarget(context)).toMatchObject({ runtimeType: 'client', topic });
    expect(await shouldUseConfiguredGatewayResume(context, useChatStore.getState)).toBe(false);
    expect(read).not.toHaveBeenCalled();
  });
  it('answers a card of a Go run where the conversation runs now, once Go is gone', async () => {
    const card = (operationId: string) =>
      vi
        .spyOn(dbMessageSelectors, 'getDbMessageById')
        .mockReturnValue(
          () =>
            ({ pluginIntervention: { batchId: 'b', operationId, runtimeType: 'server' } }) as any,
        );
    card('op_1798459200000_agt_a_tpc_1_go_0123456789abcdef');
    expect(await shouldUseGatewayResume(context, ['tool'], useChatStore.getState)).toBe(true);
    vi.spyOn(gatewayMode, 'getGatewayServerConfig').mockReturnValue(undefined);
    expect(await shouldUseGatewayResume(context, ['tool'], useChatStore.getState)).toBe(false);
    card('op_1');
    expect(await shouldUseGatewayResume(context, ['tool'], useChatStore.getState)).toBe(true);
  });
  it('retries in a topic of the previous engine even when it cannot be looked up', async () => {
    vi.spyOn(useChatStore, 'getState').mockReturnValue(store());
    vi.spyOn(topicService, 'getTopicDetail').mockResolvedValue(null);
    expect(await generationTarget(context)).toMatchObject({ runtimeType: 'client' });
    expect(await shouldUseConfiguredGatewayResume(context, useChatStore.getState)).toBe(false);
    expect(toast.error).not.toHaveBeenCalled();
  });
  it('retries an external agent where the previous engine runs it, also in a Go topic', async () => {
    vi.spyOn(agentStore, 'getAgentStoreState').mockReturnValue({
      agentMap: { a: { agencyConfig: { heterogeneousProvider: { type: 'codex' } } } },
    } as unknown as ReturnType<typeof agentStore.getAgentStoreState>);
    const run = vi.spyOn(runtime, 'getEffectiveAgencyConfig');
    const provider = { type: 'codex' as const };
    run.mockReturnValue({
      agencyConfig: { executionTarget: 'local', heterogeneousProvider: provider },
      isWorkspaceAgent: false,
      workspaceScoped: false,
    });
    const legacy = selectRuntimeType({
      executionTarget: 'local',
      heterogeneousProvider: provider,
      isGatewayMode: false,
      isWorkspaceAgent: false,
      workspaceScoped: false,
    });
    expect(await generationTarget(context)).toEqual({
      heterogeneousProvider: provider,
      runtimeType: legacy,
      topic,
    });
    expect(legacy).not.toBe('client');
    expect(toast.error).not.toHaveBeenCalled();
  });
  it('ignores a stale client intervention only after an explicit topic upgrade', async () => {
    vi.spyOn(dbMessageSelectors, 'getDbMessageById').mockReturnValue(
      () => ({ pluginIntervention: { runtimeType: 'client' } }) as any,
    );
    expect(await shouldUseGatewayResume(context, ['tool'], useChatStore.getState)).toBe(true);
    vi.spyOn(useChatStore, 'getState').mockReturnValue(store({ id: 't' } as ChatTopic));
    expect(await shouldUseGatewayResume(context, ['tool'], useChatStore.getState)).toBe(false);
    expect(await generationTarget(context)).toMatchObject({ runtimeType: 'client' });
  });
});
