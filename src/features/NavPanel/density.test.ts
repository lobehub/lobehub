import { describe, expect, it } from 'vitest';

import { SIDEBAR_HEADER_PADDING_INLINE } from './constants';
import { resolveNavItemMetrics } from './density';

describe('resolveNavItemMetrics', () => {
  it.each(['compact', 'loose'] as const)(
    'lines the %s header avatar and label up with the nav row icons and titles',
    (density) => {
      const metrics = resolveNavItemMetrics(density);
      const navIconStart = metrics.panelPaddingInline + metrics.paddingInline;

      expect(SIDEBAR_HEADER_PADDING_INLINE + metrics.headerPaddingInlineStart).toBe(navIconStart);
      expect(metrics.headerAvatarSize).toBe(metrics.iconBox);
    },
  );
});
