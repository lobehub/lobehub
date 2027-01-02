import type * as BusinessDefaults from '@lobechat/business-const';
import { describe, expect, it, vi } from 'vitest';

import {
  DEFAULT_SYSTEM_AGENT_CONFIG,
  resolveChannelSummaryModel,
  SERVICE_MODEL_TIER_SLOTS,
} from './systemAgent';

vi.mock('@lobechat/business-const', async (importOriginal) => ({
  ...(await importOriginal<typeof BusinessDefaults>()),
  DEFAULT_CHANNEL_ROUTING_MODEL: undefined,
  DEFAULT_CHANNEL_ROUTING_PROVIDER: undefined,
}));

describe('channel decision defaults with an older distribution overlay', () => {
  it('retains the enabled self-hosted fallback when the overlay has no decision defaults', () => {
    expect(DEFAULT_SYSTEM_AGENT_CONFIG.channelRouting).toEqual({
      enabled: true,
      model: 'jev-1.14.0',
      provider: 'typesafe',
    });
  });
});

describe('resolveChannelSummaryModel', () => {
  const flash = { model: 'my-flash', provider: 'my-provider' };
  const own = { model: 'own', provider: 'own-provider' };

  it('follows the Flash tier, also one picked before the slot existed', () => {
    expect(SERVICE_MODEL_TIER_SLOTS.flash).toContain('channelSummary');
    expect(resolveChannelSummaryModel({ tiers: { flash } })).toEqual(flash);
  });

  it('prefers its own pick, and falls back to the recommendation', () => {
    expect(resolveChannelSummaryModel({ channelSummary: own, tiers: { flash } })).toEqual(own);
    expect(resolveChannelSummaryModel({}, own)).toEqual(own);
    expect(resolveChannelSummaryModel()).toEqual(DEFAULT_SYSTEM_AGENT_CONFIG.channelSummary);
  });
});
