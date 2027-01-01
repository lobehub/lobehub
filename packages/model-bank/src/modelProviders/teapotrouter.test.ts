import type * as BusinessConst from '@lobechat/business-const';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { default as models } from '../aiModels/teapotrouter';
import TeapotRouter from './teapotrouter';

const loadProviderIds = async (enableBusinessFeatures: boolean) => {
  vi.resetModules();
  vi.doMock('@lobechat/business-const', async (importOriginal) => ({
    ...(await importOriginal<typeof BusinessConst>()),
    ENABLE_BUSINESS_FEATURES: enableBusinessFeatures,
  }));
  const { getDefaultModelProviderList } = await import('./index');

  return getDefaultModelProviderList().map((provider) => provider.id);
};

describe('Teapot Router provider', () => {
  afterEach(() => {
    vi.doUnmock('@lobechat/business-const');
  });

  it.each([
    ['self-hosted', false],
    ['business', true],
  ])('is listed in %s builds', async (_build, enableBusinessFeatures) => {
    const ids = await loadProviderIds(enableBusinessFeatures);

    expect(ids).toContain('teapotrouter');
  });

  it('checks the connection with a model it bundles', () => {
    expect(models.map((model) => model.id)).toContain(TeapotRouter.checkModel);
  });

  it('uses the OpenAI SDK against the /v1 endpoint its runtime calls', () => {
    expect(TeapotRouter.settings?.sdkType).toBe('openai');
    expect(TeapotRouter.settings?.proxyUrl).toEqual({
      placeholder: 'https://api.teapotrouter.com/v1',
    });
  });
});
