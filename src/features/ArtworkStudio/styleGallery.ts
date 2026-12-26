import type { AgentArtworkStyle } from '@lobechat/prompts';

/**
 * Display order of the style gallery. Related media (the anime looks, the paper
 * prints) and similar palettes are kept apart, both along a row and between the
 * two rows of the expanded gallery at the modal's full width of twelve tiles.
 */
export const STYLE_GALLERY: readonly AgentArtworkStyle[] = [
  'lobe',
  'colored-pencil',
  'anime',
  'lineArt',
  'crochet',
  'ink-wash',
  // The styles above are the ones shown before the gallery is expanded.
  'cyanotype',
  'pixel',
  'monotype',
  'halftone',
  'painted-leather',
  'anime-soft',

  'graffiti',
  'oil-pastel',
  'tattoo-flash',
  'painted-canvas',
  'papier-mache',
  'flat-big-head',
  'rubber-stamp',
  'painterly',
  'fuse-beads',
  'fashion-sketch',
  'anime-cel',
];

export const COLLAPSED_STYLE_COUNT = 6;

/**
 * The styles shown while the gallery is collapsed. `keep` is a style chosen
 * from the full gallery: it takes the last place, so a choice never disappears.
 */
export const collapsedStyles = (keep: AgentArtworkStyle): readonly AgentArtworkStyle[] => {
  const featured = STYLE_GALLERY.slice(0, COLLAPSED_STYLE_COUNT);

  return featured.includes(keep) ? featured : [...featured.slice(0, -1), keep];
};
