import { describe, expect, it } from 'vitest';

import { HOME_SPEECH_INLINE_QUERY, HOME_STYLE_FRAMING } from '../index';
import {
  getHomePortraitOverlap,
  HOME_PORTRAIT_CARD_GAP,
  HOME_PORTRAIT_HEIGHT,
  HOME_PORTRAIT_INSET,
  HOME_PORTRAIT_VISIBLE_RATIO,
  HOME_PORTRAIT_WIDTH,
} from '../portraitFraming';

/**
 * StyleX reads only values defined in the stylesheet's own file, so the home
 * page keeps copies of the portrait framing. They must not drift from the
 * source the artwork studio previews.
 */
describe('home stylesheet framing', () => {
  it('copies the portrait framing exactly', () => {
    expect(HOME_STYLE_FRAMING).toMatchObject({
      homePortraitCardGap: HOME_PORTRAIT_CARD_GAP,
      homePortraitHeight: HOME_PORTRAIT_HEIGHT,
      homePortraitInset: HOME_PORTRAIT_INSET,
      homePortraitVisibleRatio: HOME_PORTRAIT_VISIBLE_RATIO,
      homePortraitWidth: HOME_PORTRAIT_WIDTH,
    });
  });

  it('derives the overlaps the way getHomePortraitOverlap does', () => {
    expect(HOME_STYLE_FRAMING.homePortraitOverlap).toBe(
      getHomePortraitOverlap(HOME_PORTRAIT_HEIGHT),
    );
    expect(HOME_STYLE_FRAMING.compactPortraitOverlap).toBe(getHomePortraitOverlap(150));
    expect(HOME_STYLE_FRAMING.densePortraitOverlap).toBe(getHomePortraitOverlap(150, 16));
    expect(HOME_STYLE_FRAMING.minimalPortraitOverlap).toBe(
      getHomePortraitOverlap(HOME_PORTRAIT_HEIGHT, 24),
    );
    expect(HOME_STYLE_FRAMING.denseMinimalPortraitOverlap).toBe(getHomePortraitOverlap(150, 16));
  });

  it('writes the speech breakpoint out as the width it is derived from', () => {
    expect(HOME_SPEECH_INLINE_QUERY).toBe(
      `@container home (min-width: ${HOME_STYLE_FRAMING.speechInlineMin}px)`,
    );
  });
});
