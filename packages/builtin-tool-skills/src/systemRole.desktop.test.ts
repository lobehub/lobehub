import { describe, expect, it } from 'vitest';

import * as base from './systemRole';
import * as desktop from './systemRole.desktop';

describe('systemRole.desktop', () => {
  /**
   * The Desktop build resolves `./systemRole` to this variant, so a name exported only by
   * `systemRole.ts` fails the Desktop bundle with MISSING_EXPORT (T-15181).
   */
  it('exports every name the base systemRole exports', () => {
    expect(Object.keys(desktop).sort()).toEqual(Object.keys(base).sort());
  });

  it('uses the device prompt as the default system prompt', () => {
    expect(desktop.systemPrompt).toBe(base.deviceSystemPrompt);
  });
});
