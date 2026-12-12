import { describe, expect, it } from 'vitest';

import bf16Models from '../aiModels/bf16';
import BF16 from './bf16';
import {
  getDefaultModelProviderList,
  getProviderDisplayName,
  isProviderDisableBrowserRequest,
} from './index';

describe('bf16.ai provider card', () => {
  it('places bf16 alongside the router/aggregator provider group after OpenRouter', () => {
    const ids = getDefaultModelProviderList().map((provider) => provider.id);
    const openRouterIndex = ids.indexOf('openrouter');
    const bf16Index = ids.indexOf('bf16');

    expect(openRouterIndex).toBeGreaterThan(-1);
    expect(bf16Index).toBe(openRouterIndex + 1);
  });

  it('resolves display name and keeps browser requests allowed', () => {
    expect(getProviderDisplayName('bf16')).toBe('bf16.ai');
    expect(isProviderDisableBrowserRequest('bf16')).toBe(false);
    expect(BF16.chatModels).toEqual([]);
  });

  it('checks the connection with a bundled, default-enabled model', () => {
    const checkCard = bf16Models.find((model) => model.id === BF16.checkModel);
    expect(checkCard).toBeDefined();
    expect(checkCard?.enabled).toBe(true);
  });
});
