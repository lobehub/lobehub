import { describe, expect, it } from 'vitest';

import { getGoalOriginalInput } from './goalOriginalInput';

describe('getGoalOriginalInput', () => {
  it('returns the user input when the drafted requirement differs', () => {
    expect(getGoalOriginalInput('Drafted', '  raw ![](https://x/a.png)  ')).toBe(
      'raw ![](https://x/a.png)',
    );
  });

  it('returns nothing when both hold the same text or the original is empty', () => {
    expect(getGoalOriginalInput('same', ' same ')).toBeUndefined();
    expect(getGoalOriginalInput('Drafted', '  ')).toBeUndefined();
    expect(getGoalOriginalInput(null, null)).toBeUndefined();
  });
});
