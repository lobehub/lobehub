import { describe, expect, it } from 'vitest';

import { normalizeShareToolGrants } from './share';

describe('normalizeShareToolGrants', () => {
  it('reads a grant saved before a rename under the current id', () => {
    expect(
      normalizeShareToolGrants([
        { apis: ['calculate'], identifier: 'lobe-calculator' },
        { identifier: 'lobe-task' },
      ]),
    ).toEqual([
      { apis: ['calculate'], identifier: 'builtin-calculator' },
      { identifier: 'lobe-task' },
    ]);
  });

  it('merges the legacy and current entries, so revoking removes both', () => {
    expect(
      normalizeShareToolGrants([
        { apis: ['calculate'], identifier: 'lobe-calculator' },
        { apis: ['calculate', 'solve'], identifier: 'builtin-calculator' },
      ]),
    ).toEqual([{ apis: ['calculate', 'solve'], identifier: 'builtin-calculator' }]);
    expect(
      normalizeShareToolGrants([
        { apis: ['calculate'], identifier: 'lobe-calculator' },
        { identifier: 'builtin-calculator' },
      ]),
    ).toEqual([{ identifier: 'builtin-calculator' }]);
  });
});
