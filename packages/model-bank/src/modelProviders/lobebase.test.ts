import { describe, expect, it } from 'vitest';

import { DEFAULT_MODEL_PROVIDER_LIST } from './index';
import LobeBase from './lobebase';

describe('LobeBase provider', () => {
  it('leads the self-hosted provider list', () => {
    // OSS builds have no LobeHub provider, so LobeBase comes first; Cloud keeps
    // LobeHub in front of it.
    const ids = DEFAULT_MODEL_PROVIDER_LIST.map((provider) => provider.id);

    expect(ids.find((id) => id !== 'lobehub')).toBe('lobebase');
    expect(ids.indexOf('lobebase')).toBeLessThanOrEqual(1);
  });

  it('checks the connection with a model it bundles', async () => {
    const { default: models } = await import('../aiModels/lobebase');

    expect(models.map((model) => model.id)).toContain(LobeBase.checkModel);
  });
});
