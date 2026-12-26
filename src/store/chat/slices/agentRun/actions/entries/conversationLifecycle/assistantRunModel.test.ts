import { describe, expect, it } from 'vitest';

import { resolveAssistantRunModel } from './assistantRunModel';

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
