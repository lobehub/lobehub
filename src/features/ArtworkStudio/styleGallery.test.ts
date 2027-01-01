import { AGENT_ARTWORK_STYLES, AGENT_AVATAR_STYLES } from '@lobechat/prompts';
import { describe, expect, it } from 'vitest';

import { COLLAPSED_STYLE_COUNT, collapsedStyles, STYLE_GALLERY } from './styleGallery';

describe('style gallery', () => {
  it('lists every style exactly once', () => {
    expect([...STYLE_GALLERY].sort()).toEqual(
      [...AGENT_ARTWORK_STYLES, ...AGENT_AVATAR_STYLES].sort(),
    );
  });

  it('collapses to the first styles when the choice is among them', () => {
    expect(collapsedStyles('anime')).toEqual(STYLE_GALLERY.slice(0, COLLAPSED_STYLE_COUNT));
  });

  it('keeps a choice from the full gallery visible without growing the row', () => {
    const styles = collapsedStyles('cyanotype');

    expect(styles).toHaveLength(COLLAPSED_STYLE_COUNT);
    expect(styles.at(-1)).toBe('cyanotype');
  });
});
