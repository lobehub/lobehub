import type * as BusinessConst from '@lobechat/business-const';
import { afterEach, describe, expect, it, vi } from 'vitest';

import LobeBase from './lobebase';

const loadProviderIds = async (enableBusinessFeatures: boolean) => {
  vi.resetModules();
  vi.doMock('@lobechat/business-const', async (importOriginal) => ({
    ...(await importOriginal<typeof BusinessConst>()),
    ENABLE_BUSINESS_FEATURES: enableBusinessFeatures,
  }));
  const { getDefaultModelProviderList } = await import('./index');

  return getDefaultModelProviderList().map((provider) => provider.id);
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

  // Regression: the desktop renderer loads this module in business mode and only switches
  // to self-hosted once the connected server answers; the list used to stay on LobeHub.
  it('follows a business-mode switch made after the module loaded', async () => {
    let enableBusinessFeatures = true;
    vi.resetModules();
    vi.doMock('@lobechat/business-const', async (importOriginal) => ({
      ...(await importOriginal<typeof BusinessConst>()),
      get ENABLE_BUSINESS_FEATURES() {
        return enableBusinessFeatures;
      },
    }));
    const { getDefaultModelProviderList, getProviderDisplayName } = await import('./index');

    expect(getDefaultModelProviderList()[0].id).toBe('lobehub');

    enableBusinessFeatures = false;

    expect(getDefaultModelProviderList()[0].id).toBe('lobebase');
    expect(getDefaultModelProviderList().map((provider) => provider.id)).not.toContain('lobehub');
    expect(getProviderDisplayName('lobebase')).toBe('LobeBase');
  });

  it('checks the connection with a model it bundles', async () => {
    const { default: models } = await import('../aiModels/lobebase');

    expect(models.map((model) => model.id)).toContain(LobeBase.checkModel);
  });
});
