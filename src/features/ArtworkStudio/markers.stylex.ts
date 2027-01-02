import * as stylex from '@stylexjs/stylex';

/** A style tile: hovering it brightens its thumbnail. */
export const galleryItemMarker = stylex.defineMarker();
/** A tile's thumbnail box: hovering it reveals the reference's remove button. */
export const galleryThumbWrapMarker = stylex.defineMarker();
/** An artwork slot: hovering or focusing inside it reveals the slot's actions. */
export const outputPreviewMarker = stylex.defineMarker();
