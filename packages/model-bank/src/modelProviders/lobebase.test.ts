import type * as BusinessConst from '@lobechat/business-const';
import { afterEach, describe, expect, it, vi } from 'vitest';

import LobeBase from './lobebase';

const loadProviderIds = async (enableBusinessFeatures: boolean) => {
  vi.resetModules();
  vi.doMock('@lobechat/business-const', async (importOriginal) => ({
    ...(await importOriginal<typeof BusinessConst>()),
    ENABLE_BUSINESS_FEATURES: enableBusinessFeatures,
  }));
  const { DEFAULT_MODEL_PROVIDER_LIST } = await import('./index');

  return DEFAULT_MODEL_PROVIDER_LIST.map((provider) => provider.id);
};

describe('LobeBase provider', () => {
  afterEach(() => {
    vi.doUnmock('@lobechat/business-const');
  });

  it('leads the self-hosted provider list', async () => {
    const ids = await loadProviderIds(false);

    expect(ids[0]).toBe('lobebase');
    expect(ids).not.toContain('lobehub');
  });

  it('is not listed in business builds, which lead with LobeHub', async () => {
    const ids = await loadProviderIds(true);

    expect(ids[0]).toBe('lobehub');
    expect(ids).not.toContain('lobebase');
  });

  it('checks the connection with a model it bundles', async () => {
    const { default: models } = await import('../aiModels/lobebase');

    expect(models.map((model) => model.id)).toContain(LobeBase.checkModel);
  });
});
