import { describe, expect, it } from 'vitest';

import { resolveAssistantRunModel, resolveClientSendModel } from './assistantRunModel';

const agentModel = { model: 'deepseek-flash', provider: 'lobebase' };

describe('resolveAssistantRunModel', () => {
  it('records the topic pin over the agent default', () => {
    expect(
      resolveAssistantRunModel(agentModel, { model: 'claude-sonnet-5-5', provider: 'anthropic' }),
    ).toEqual({ model: 'claude-sonnet-5-5', provider: 'anthropic' });
  });

  it("falls back to the agent's provider when the pin has none", () => {
    expect(
      resolveAssistantRunModel(agentModel, { model: 'claude-sonnet-5-5', provider: '' }),
    ).toEqual({ model: 'claude-sonnet-5-5', provider: 'lobebase' });
  });

  it('keeps the agent pair without a pinned model', () => {
    expect(resolveAssistantRunModel(agentModel)).toEqual(agentModel);
    expect(resolveAssistantRunModel(agentModel, { provider: 'anthropic' })).toEqual(agentModel);
  });
});

describe('resolveClientSendModel', () => {
  const fetchedPin = { model: 'gemini-4-argon', provider: 'lobehub' };
  const cachedPin = { model: 'claude-sonnet-5-5', provider: 'anthropic' };

  it('records and executes the fetched pin when an existing topic is not in the store', () => {
    expect(
      resolveClientSendModel({ agentModel, existingTopic: fetchedPin, route: 'existing' }),
    ).toEqual({ modelOverride: fetchedPin, persistedModel: fetchedPin });
  });

  it('keeps fresher loaded topic settings ahead of the fetched pin', () => {
    expect(
      resolveClientSendModel({
        agentModel,
        cachedTopicModel: cachedPin,
        existingTopic: fetchedPin,
        route: 'existing',
      }),
    ).toEqual({ modelOverride: undefined, persistedModel: cachedPin });
  });

  it('does not override the run when fetched metadata lacks a provider', () => {
    expect(
      resolveClientSendModel({
        agentModel,
        existingTopic: { model: fetchedPin.model, provider: null },
        route: 'existing',
      }),
    ).toEqual({ modelOverride: undefined, persistedModel: agentModel });
  });

  it('does not carry the fetched pin into a direct mention or new topic', () => {
    expect(
      resolveClientSendModel({ agentModel, existingTopic: fetchedPin, route: 'direct' }),
    ).toEqual({ modelOverride: undefined, persistedModel: agentModel });
    expect(
      resolveClientSendModel({
        agentModel,
        existingTopic: fetchedPin,
        newTopicModel: cachedPin,
        route: 'new',
      }),
    ).toEqual({ modelOverride: undefined, persistedModel: cachedPin });
  });
});
