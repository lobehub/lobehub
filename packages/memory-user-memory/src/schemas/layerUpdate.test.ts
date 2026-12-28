import { describe, expect, it } from 'vitest';

import { UpdateActivityToolInputSchema } from './activity';
import { RemoveMemoryActionSchema } from './common';
import { UpdateContextToolInputSchema } from './context';
import { UpdatePreferenceToolInputSchema } from './preference';

describe('layer update tool input schemas', () => {
  it('drops null fields so they leave stored values unchanged', () => {
    const parsed = UpdateContextToolInputSchema.parse({
      id: 'ctx-1',
      set: {
        details: null,
        summary: 'new summary',
        withContext: { currentStatus: 'completed', description: null },
      },
    });

    expect(parsed).toEqual({
      id: 'ctx-1',
      set: { summary: 'new summary', withContext: { currentStatus: 'completed' } },
    });
  });

  it('treats a missing or null layer patch as empty', () => {
    expect(
      UpdatePreferenceToolInputSchema.parse({ id: 'pref-1', set: { title: 'New' } }).set,
    ).toEqual({ title: 'New', withPreference: {} });
    expect(
      UpdateActivityToolInputSchema.parse({ id: 'act-1', set: { withActivity: null } }).set,
    ).toEqual({ withActivity: {} });
  });

  it('rejects unknown fields and out-of-range scores', () => {
    expect(() =>
      UpdateContextToolInputSchema.parse({ id: 'ctx-1', set: { unknown: 'x' } }),
    ).toThrow();
    expect(() =>
      UpdatePreferenceToolInputSchema.parse({
        id: 'pref-1',
        set: { withPreference: { scorePriority: 2 } },
      }),
    ).toThrow();
  });

  it('requires a reason to remove a memory', () => {
    expect(() => RemoveMemoryActionSchema.parse({ id: 'ctx-1' })).toThrow();
    expect(RemoveMemoryActionSchema.parse({ id: 'ctx-1', reason: 'duplicate' })).toEqual({
      id: 'ctx-1',
      reason: 'duplicate',
    });
  });
});
