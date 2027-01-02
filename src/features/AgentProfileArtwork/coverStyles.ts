import { imageUrl } from '@lobechat/const';
import type { AgentArtworkStyle } from '@lobechat/prompts';

import { COLLAPSED_STYLE_COUNT, STYLE_GALLERY } from '@/features/ArtworkStudio/styleGallery';

/** Draw it the way the character is drawn. */
export const CHARACTER_STYLE = 'character';

export type CoverStyle = AgentArtworkStyle | typeof CHARACTER_STYLE;

/** One landscape in every style, so that only the style differs between two pictures. */
export const coverStylePreviewUrl = (style: AgentArtworkStyle): string =>
  imageUrl(`agent-cover-styles/${style}.webp`);

interface CoverStyleOptions {
  /** The preset the character was drawn with, when it is known. */
  characterStyle?: AgentArtworkStyle;
  expanded: boolean;
  /** There is a picture of the character, or its preset is known. */
  hasCharacter: boolean;
  /** The picked style: it stays in view when the list is short. */
  picked: CoverStyle;
}

/** The styles on offer. The one of the character leads and is not offered a second time. */
export const coverStyles = ({
  characterStyle,
  expanded,
  hasCharacter,
  picked,
}: CoverStyleOptions): CoverStyle[] => {
  const all: CoverStyle[] = [
    ...(hasCharacter ? [CHARACTER_STYLE as CoverStyle] : []),
    ...STYLE_GALLERY.filter((style) => !hasCharacter || style !== characterStyle),
  ];
  if (expanded) return all;

  const short = all.slice(0, COLLAPSED_STYLE_COUNT);

  return short.includes(picked) ? short : [...short.slice(0, -1), picked];
};
