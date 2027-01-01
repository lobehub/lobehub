import { describe, expect, it } from 'vitest';

import {
  acceptanceContentLayout,
  acceptanceReadingColumnMaxWidth,
  getAcceptanceBodyMaxWidth,
} from './layout';

describe('acceptance column widths', () => {
  it('gives the wide frame to the discussion body only', () => {
    expect(getAcceptanceBodyMaxWidth('discussion')).toBe(acceptanceContentLayout.maxWidth);
  });

  it.each(['checks', 'resources'])('keeps the %s body at the header width', (tab) => {
    expect(getAcceptanceBodyMaxWidth(tab)).toBe(acceptanceReadingColumnMaxWidth);
  });
});
