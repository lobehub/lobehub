/**
 * @vitest-environment happy-dom
 */
import { beforeEach, describe, expect, it } from 'vitest';

import { modifierModePreference } from './modifierModePreference';

describe('modifierModePreference', () => {
  beforeEach(() => localStorage.clear());

  it('translates the shortcut key until told otherwise', () => {
    expect(modifierModePreference().read()).toBe('translate');
  });

  it('keeps the choice for every computer this viewer streams', () => {
    modifierModePreference().write('keep');
    expect(modifierModePreference().read()).toBe('keep');
    modifierModePreference().write('translate');
    expect(modifierModePreference().read()).toBe('translate');
    expect(localStorage).toHaveLength(0);
  });

  it('reads a value it does not know as the default', () => {
    localStorage.setItem('lobehub:streaming:modifier-mode', 'swap');
    expect(modifierModePreference().read()).toBe('translate');
  });
});
