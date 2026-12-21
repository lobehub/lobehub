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

describe('ServerCompressionTransport.resolveInputRate', () => {
  beforeEach(() => {
    mocks.pricing = undefined;
  });

  it('reads the text input price from the model card', async () => {
    mocks.pricing = {
      units: [
        { name: 'textInput', rate: 3, strategy: 'fixed', unit: 'millionTokens' },
        { name: 'textOutput', rate: 15, strategy: 'fixed', unit: 'millionTokens' },
      ],
    } as Pricing;

    await expect(
      createTransport().resolveInputRate({ model: 'claude-sonnet', provider: 'lobehub' }),
    ).resolves.toBe(3);
  });

  it('converts a CNY price to USD so models in different currencies compare', async () => {
    mocks.pricing = {
      currency: 'CNY',
      units: [
        { name: 'textInput', rate: USD_TO_CNY * 2, strategy: 'fixed', unit: 'millionTokens' },
      ],
    } as Pricing;

    const rate = await createTransport().resolveInputRate({ model: 'qwen', provider: 'qwen' });
    expect(rate).toBeCloseTo(2);
  });

  it('returns undefined without an input price', async () => {
    await expect(
      createTransport().resolveInputRate({ model: 'custom', provider: 'my-provider' }),
    ).resolves.toBeUndefined();
  });
});
