import { describe, expect, it } from 'vitest';

import { CANVAS_ADDON_NAMES, isCanvasAddonName } from './addons';

describe('isCanvasAddonName', () => {
  it('accepts every runtime add-on, including math', () => {
    expect(CANVAS_ADDON_NAMES).toEqual(['highlight', 'math', 'mermaid']);
    expect(CANVAS_ADDON_NAMES.every(isCanvasAddonName)).toBe(true);
  });

  it('rejects names a page could make up', () => {
    expect(isCanvasAddonName('runtime')).toBe(false);
    expect(isCanvasAddonName('../evil')).toBe(false);
    expect(isCanvasAddonName(undefined)).toBe(false);
  });
});
