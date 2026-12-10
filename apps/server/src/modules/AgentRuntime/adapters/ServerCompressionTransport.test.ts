import { USD_TO_CNY } from '@lobechat/const';
import type { Pricing } from 'model-bank';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { LobeChatDatabase } from '@/database/type';

import { ServerCompressionTransport } from './ServerCompressionTransport';

const mocks = vi.hoisted(() => ({ pricing: undefined as Pricing | undefined }));

vi.mock('@lobechat/model-runtime', () => ({
  getModelPropertyWithFallback: vi.fn(async () => mocks.pricing),
}));

const createTransport = () =>
  new ServerCompressionTransport({} as LobeChatDatabase, 'user-1', 'ws-1');

describe('ServerCompressionTransport.resolveRates', () => {
  beforeEach(() => {
    mocks.pricing = undefined;
  });

  it('reads text and cache prices from the model card', async () => {
    mocks.pricing = {
      units: [
        { name: 'textInput', rate: 3, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 15, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textInput_cacheRead', rate: 0.3, strategy: 'fixed', unit: 'millionTokens' },
        {
          lookup: { prices: { '1h': 6, '5m': 3.75 }, pricingParams: ['ttl'] },
          name: 'textInput_cacheWrite',
          strategy: 'lookup',
          unit: 'millionTokens',
        },
      ],
    } as Pricing;

    await expect(
      createTransport().resolveRates({ model: 'claude-sonnet', provider: 'lobehub' }),
    ).resolves.toEqual({ cacheRead: 0.3, cacheWrite: 3.75, input: 3, output: 15 });
  });

  it('omits cache prices the model card does not list', async () => {
    mocks.pricing = {
      units: [
        { name: 'textInput', rate: 0.3, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 2.5, strategy: 'fixed', unit: 'millionTokens' },
      ],
    } as Pricing;

    await expect(
      createTransport().resolveRates({ model: 'flash', provider: 'lobehub' }),
    ).resolves.toEqual({ input: 0.3, output: 2.5 });
  });

  it('converts CNY prices to USD so models in different currencies compare', async () => {
    mocks.pricing = {
      currency: 'CNY',
      units: [
        { name: 'textInput', rate: USD_TO_CNY * 2, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: USD_TO_CNY * 8, strategy: 'fixed', unit: 'millionTokens' },
      ],
    } as Pricing;

    const rates = await createTransport().resolveRates({ model: 'qwen', provider: 'qwen' });
    expect(rates?.input).toBeCloseTo(2);
    expect(rates?.output).toBeCloseTo(8);
  });

  it('returns undefined without an input or output price', async () => {
    await expect(
      createTransport().resolveRates({ model: 'custom', provider: 'my-provider' }),
    ).resolves.toBeUndefined();
  });
});
