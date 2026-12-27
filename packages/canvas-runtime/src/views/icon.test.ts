import { describe, expect, it } from 'vitest';

import { canvasIcon } from './icon';

describe('canvasIcon', () => {
  it('resolves a listed Lucide name, ignoring case and spaces', () => {
    expect(canvasIcon('coins')).toBeDefined();
    expect(canvasIcon(' Circle-Check ')).toBe(canvasIcon('circle-check'));
  });

  it('returns nothing for unknown names and non-strings', () => {
    expect(canvasIcon('not-an-icon')).toBeUndefined();
    expect(canvasIcon(undefined)).toBeUndefined();
  });
});
