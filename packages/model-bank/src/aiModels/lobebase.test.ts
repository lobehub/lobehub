import { describe, expect, it } from 'vitest';

import lobebaseModels, { LOBEBASE_MODELS } from './lobebase';

describe('LobeBase bundled catalog', () => {
  it('resolves every listed model to its vendor card', () => {
    // `pick` skips ids its vendor card no longer has; a renamed vendor model
    // must be renamed in the LobeBase list as well.
    const listed = LOBEBASE_MODELS.flatMap(([, ids]) => ids);

    expect(lobebaseModels.map((model) => model.id)).toEqual(listed);
  });

  it('does not mark resold models as official', () => {
    expect(lobebaseModels.filter((model) => 'isOfficial' in model)).toEqual([]);
  });
});
