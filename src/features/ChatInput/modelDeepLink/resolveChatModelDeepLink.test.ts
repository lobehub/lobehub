import { describe, expect, it } from 'vitest';

import type { EnabledProviderWithModels } from '@/types/aiProvider';

import {
  isChatModelDeepLinkRouteSettled,
  planChatModelDeepLink,
  resolveChatModelDeepLink,
} from './resolveChatModelDeepLink';

const group = (id: string, models: string[]) =>
  ({
    children: models.map((model) => ({ id: model })),
    id,
    name: id,
    source: 'builtin',
  }) as unknown as EnabledProviderWithModels;

const enabledList = [
  group('lobehub', ['claude-sonnet-4-5', 'gpt-5']),
  group('anthropic', ['claude-sonnet-4-5']),
];

describe('resolveChatModelDeepLink', () => {
  it('picks the named provider when it offers the model', () => {
    expect(
      resolveChatModelDeepLink({ enabledList, model: 'claude-sonnet-4-5', provider: 'anthropic' }),
    ).toEqual({ model: 'claude-sonnet-4-5', provider: 'anthropic' });
  });

  it('picks the first enabled provider for a model without a provider', () => {
    expect(resolveChatModelDeepLink({ enabledList, model: 'claude-sonnet-4-5' })).toEqual({
      model: 'claude-sonnet-4-5',
      provider: 'lobehub',
    });
  });

  it('falls back to another provider when the named one does not offer the model', () => {
    expect(resolveChatModelDeepLink({ enabledList, model: 'gpt-5', provider: 'openai' })).toEqual({
      model: 'gpt-5',
      provider: 'lobehub',
    });
  });

  it.each([
    ['an unknown model', 'not-a-model'],
    ['an empty model', ''],
    ['a blank model', '   '],
    ['no model', null],
  ])('returns nothing for %s', (_, model) => {
    expect(resolveChatModelDeepLink({ enabledList, model, provider: 'anthropic' })).toBeUndefined();
  });

  it('skips a provider whose model the viewer cannot run', () => {
    expect(
      resolveChatModelDeepLink({
        enabledList,
        guard: { isModelRestricted: (_, provider) => provider === 'lobehub' },
        model: 'claude-sonnet-4-5',
      }),
    ).toEqual({ model: 'claude-sonnet-4-5', provider: 'anthropic' });
  });

  it('returns nothing when every provider of the model is hidden or disabled', () => {
    expect(
      resolveChatModelDeepLink({
        enabledList,
        guard: {
          getModelDisabledReason: (_, provider) => (provider === 'anthropic' ? 'tier' : undefined),
          isModelHidden: (_, provider) => provider === 'lobehub',
        },
        model: 'claude-sonnet-4-5',
      }),
    ).toBeUndefined();
  });
});

describe('planChatModelDeepLink', () => {
  const base = {
    canSelectModel: true,
    enabledList,
    hasConversation: false,
    model: 'gpt-5',
    ready: true,
  };

  it('waits until agent config and the model list have loaded', () => {
    expect(planChatModelDeepLink({ ...base, ready: false })).toBe('wait');
  });

  it('opens the blank conversation on an available model', () => {
    expect(planChatModelDeepLink(base)).toEqual({
      target: { model: 'gpt-5', provider: 'lobehub' },
    });
  });

  it('drops an unavailable model and keeps the default', () => {
    expect(planChatModelDeepLink({ ...base, model: 'not-a-model' })).toEqual({
      target: undefined,
    });
  });

  it('leaves an existing topic on its pinned model', () => {
    expect(planChatModelDeepLink({ ...base, hasConversation: true })).toEqual({
      target: undefined,
    });
  });

  it('leaves an agent with a locked model alone', () => {
    expect(planChatModelDeepLink({ ...base, canSelectModel: false })).toEqual({
      target: undefined,
    });
  });

  it('drops empty parameters without waiting', () => {
    expect(planChatModelDeepLink({ ...base, model: '', provider: '', ready: false })).toEqual({
      target: undefined,
    });
  });
});

describe('isChatModelDeepLinkRouteSettled', () => {
  it('waits while a slug route still redirects to the agent id', () => {
    expect(isChatModelDeepLinkRouteSettled({ agentId: 'agt_1', routeAgentId: 'inbox' })).toBe(
      false,
    );
    expect(isChatModelDeepLinkRouteSettled({ agentId: 'agt_1', routeAgentId: 'agt_1' })).toBe(true);
  });

  it('waits for the agent and the topic the URL names', () => {
    expect(isChatModelDeepLinkRouteSettled({ routeAgentId: 'agt_1' })).toBe(false);
    expect(
      isChatModelDeepLinkRouteSettled({
        agentId: 'agt_1',
        contextTopicId: null,
        routeAgentId: 'agt_1',
        routeTopicId: 'tpc_1',
      }),
    ).toBe(false);
    expect(
      isChatModelDeepLinkRouteSettled({
        agentId: 'agt_1',
        contextTopicId: 'tpc_1',
        routeAgentId: 'agt_1',
        routeTopicId: 'tpc_1',
      }),
    ).toBe(true);
  });
});
