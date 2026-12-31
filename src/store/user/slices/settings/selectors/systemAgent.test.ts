import { DEFAULT_SYSTEM_AGENT_CONFIG } from '@lobechat/const';
import { describe, expect, it } from 'vitest';

import { type UserStore } from '@/store/user';

import { systemAgentSelectors } from './systemAgent';

const read = (systemAgent: Record<string, unknown> = {}) =>
  systemAgentSelectors.nextMessageSuggestion({
    defaultSettings: { systemAgent: DEFAULT_SYSTEM_AGENT_CONFIG },
    settings: { systemAgent },
  } as unknown as UserStore);

describe('systemAgentSelectors.nextMessageSuggestion', () => {
  const flash = { model: 'my-flash', provider: 'my-provider' };

  it('is on by default, on the recommended Flash model', () => {
    expect(read()).toEqual({
      enabled: true,
      model: DEFAULT_SYSTEM_AGENT_CONFIG.topic.model,
      provider: DEFAULT_SYSTEM_AGENT_CONFIG.topic.provider,
    });
  });

  it('runs the Flash model the user picked before this setting existed', () => {
    expect(read({ tiers: { flash } })).toEqual({ enabled: true, ...flash });
    expect(read({ nextMessageSuggestion: { enabled: false }, tiers: { flash } })).toEqual({
      enabled: false,
      ...flash,
    });
  });

  it('keeps its own model over the Flash one', () => {
    const own = { model: 'own', provider: 'own-provider' };
    expect(read({ nextMessageSuggestion: own, tiers: { flash } })).toMatchObject(own);
  });
});
