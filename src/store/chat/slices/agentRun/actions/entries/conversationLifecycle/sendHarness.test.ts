import type { ChatTopic, GlobalServerConfig } from '@lobechat/types';
import { afterEach, describe, expect, it, vi } from 'vitest';

import * as gatewayMode from '@/helpers/gatewayMode';
import { topicService } from '@/services/topic';
import * as agentStore from '@/store/agent';
import type { ChatStore } from '@/store/chat/store';

import { acceptsGatewayHandoff, resolveSendHarness } from './sendHarness';

const context = { agentId: 'a', scope: 'main' as const, topicId: 't' };
const bound = { id: 't', metadata: { harness: 'go-v1' } } as ChatTopic;
const goConfig = {
  goAgentGatewayAgentIds: ['a'],
  goAgentGatewayUrl: 'https://go.example',
} as GlobalServerConfig;
const store = (topic?: ChatTopic) => () =>
  ({ topicDataMap: {}, topicDetailMap: { t: topic } }) as unknown as ChatStore;

describe('stale legacy tab after another client upgrades a topic', () => {
  afterEach(() => vi.restoreAllMocks());
  const ids = { agentId: 'a', topicId: 't', userMessageId: 'm' };
  const refused = {
    ...ids,
    code: 'GATEWAY_REQUIRED',
    engine: 'go-v1',
    writeAccepted: false,
  };
  const data = {
    code: 'PRECONDITION_FAILED',
    path: 'aiChat.sendMessageInServer',
    errorData: refused,
  };
  it('honours a pre-write handoff only when the gateway is available', () => {
    const config = vi.spyOn(gatewayMode, 'getGatewayServerConfig').mockReturnValue(goConfig);
    expect(acceptsGatewayHandoff({ data }, ids)).toBe(true);
    config.mockReturnValue(undefined);
    expect(acceptsGatewayHandoff({ data }, ids)).toBe(false);
  });
  it.each([
    undefined,
    { message: 'This conversation requires the Go agent gateway.' },
    { data: { ...data, errorData: undefined } },
    { data: { ...data, code: 'TIMEOUT' } },
    { data: { ...data, path: 'message.createMessage' } },
    ...[
      { agentId: 'other' },
      { topicId: 'other' },
      { userMessageId: 'other' },
      { code: undefined },
      { engine: 'legacy' },
      { writeAccepted: true },
      { writeAccepted: undefined },
    ].map((override) => ({ data: { ...data, errorData: { ...refused, ...override } } })),
  ])('never resubmits a different or ambiguous send %#', (error) => {
    vi.spyOn(gatewayMode, 'getGatewayServerConfig').mockReturnValue(goConfig);
    expect(acceptsGatewayHandoff(error, ids)).toBe(false);
  });
});

describe('resolveSendHarness', () => {
  afterEach(() => vi.restoreAllMocks());

  it('keeps the saved agent default for members without permission to configure it', async () => {
    vi.spyOn(gatewayMode, 'getGatewayServerConfig').mockReturnValue({
      goAgentGatewayUrl: goConfig.goAgentGatewayUrl,
    } as GlobalServerConfig);
    vi.spyOn(agentStore, 'getAgentStoreState').mockReturnValue({
      agentMap: { a: { chatConfig: { newTopicHarness: 'go-v1' } } },
    } as unknown as ReturnType<typeof agentStore.getAgentStoreState>);
    expect(await resolveSendHarness(store(), { ...context, topicId: null })).toMatchObject({
      go: true,
      unavailable: false,
    });
  });

  // Such an agent decides its own steps: the previous engine runs it everywhere.
  it.each([
    { agencyConfig: { heterogeneousProvider: { type: 'claude-code' } } },
    { model: 'codex' },
  ])('keeps an external agent on the previous engine: %j', async (agent) => {
    vi.spyOn(gatewayMode, 'getGatewayServerConfig').mockReturnValue(goConfig);
    vi.spyOn(agentStore, 'getAgentStoreState').mockReturnValue({
      agentMap: { a: { ...agent, chatConfig: { newTopicHarness: 'go-v1' } } },
    } as unknown as ReturnType<typeof agentStore.getAgentStoreState>);
    expect(await resolveSendHarness(store(), { ...context, topicId: null })).toMatchObject({
      go: false,
      unavailable: false,
    });
    expect(await resolveSendHarness(store(bound), context)).toEqual({
      boundTopic: bound,
      go: false,
      unavailable: false,
    });
  });

  it('resolves a deep link before choosing an execution transport', async () => {
    vi.spyOn(gatewayMode, 'getGatewayServerConfig').mockReturnValue(goConfig);
    vi.spyOn(topicService, 'getTopicDetail').mockResolvedValue(bound);
    expect(await resolveSendHarness(store(), context)).toEqual({
      boundTopic: bound,
      go: true,
      unavailable: false,
    });
  });

  it('does not dispatch an unknown deep link through legacy if the lookup fails', async () => {
    vi.spyOn(gatewayMode, 'getGatewayServerConfig').mockReturnValue(goConfig);
    vi.spyOn(topicService, 'getTopicDetail').mockResolvedValue(null);
    expect((await resolveSendHarness(store(), context)).unavailable).toBe(true);
  });

  it('preserves a cached binding without a gateway endpoint', async () => {
    vi.spyOn(gatewayMode, 'getGatewayServerConfig').mockReturnValue({} as GlobalServerConfig);
    const read = vi.spyOn(topicService, 'getTopicDetail');
    expect(await resolveSendHarness(store(bound), context)).toMatchObject({
      go: true,
      unavailable: true,
    });
    expect(read).not.toHaveBeenCalled();
  });

  it('does not enable a private rollout for a visitor', async () => {
    vi.spyOn(gatewayMode, 'getGatewayServerConfig').mockReturnValue(goConfig);
    expect(
      (await resolveSendHarness(store(), { ...context, agentShareId: 'visitor', topicId: null }))
        .go,
    ).toBe(false);
  });
});
