import { existsSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { STYLE_GALLERY } from '@/features/ArtworkStudio/styleGallery';

import { CHARACTER_STYLE, coverStylePreviewUrl, coverStyles } from './coverStyles';

describe('coverStyles', () => {
  it('leads with the style of the character and does not repeat it', () => {
    const styles = coverStyles({
      characterStyle: 'anime',
      expanded: true,
      hasCharacter: true,
      picked: CHARACTER_STYLE,
    });

    expect(styles[0]).toBe(CHARACTER_STYLE);
    expect(styles).not.toContain('anime');
    expect(styles).toHaveLength(STYLE_GALLERY.length);
  });

  it('offers nothing to follow when there is no character', () => {
    const styles = coverStyles({ expanded: true, hasCharacter: false, picked: 'anime' });

    expect(styles).toEqual(STYLE_GALLERY);
  });

  it('keeps the picked style in the short list', () => {
    const picked = STYLE_GALLERY.at(-1)!;
    const styles = coverStyles({ expanded: false, hasCharacter: true, picked });

    expect(styles).toHaveLength(6);
    expect(styles[0]).toBe(CHARACTER_STYLE);
    expect(styles.at(-1)).toBe(picked);
  });

  it.each(STYLE_GALLERY)('has a picture for %s', (style) => {
    expect(existsSync(path.join(process.cwd(), 'public', coverStylePreviewUrl(style)))).toBe(true);
  });
});
