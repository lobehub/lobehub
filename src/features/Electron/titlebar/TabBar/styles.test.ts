import { describe, expect, it } from 'vitest';

import source from './styles.ts?raw';
import { TAB_ICON_SIZE, TAB_INLINE_INSET } from './tabLayout';

describe('layout constants', () => {
  // StyleX cannot read the imported constants, so the stylesheet carries copies.
  it('mirrors tabLayout', () => {
    expect(source).toContain(`const TAB_ICON_SIZE = '${TAB_ICON_SIZE}px';`);
    expect(source).toContain(`const TAB_INLINE_INSET = '${TAB_INLINE_INSET}px';`);
  });
});
