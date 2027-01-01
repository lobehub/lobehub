import { describe, expect, it } from 'vitest';

import { codeConfirmation } from '../codeConfirmed';

describe('codeConfirmation', () => {
  it('counts a grant only right after the person at the publisher compared the digits', () => {
    const confirmed = codeConfirmation();
    expect(['pending', 'confirm-code', 'granted'].map(confirmed)).toEqual([false, false, true]);
  });

  it('does not count a grant without the comparison, as for the Simulators', () => {
    const confirmed = codeConfirmation();
    expect(['pending', 'granted', 'pending', 'granted'].map(confirmed)).toEqual([
      false,
      false,
      false,
      false,
    ]);
  });

  it('does not count a comparison that was turned down, nor a later grant', () => {
    const confirmed = codeConfirmation();
    expect(['confirm-code', 'denied', 'pending', 'granted'].map(confirmed)).toEqual([
      false,
      false,
      false,
      false,
    ]);
  });
});
