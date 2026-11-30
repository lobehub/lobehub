export const DEFAULT_WIDTH = 320;
/** Wide enough for the category rail plus a list that still fits a model name. */
export const MIN_WIDTH = 320;
export const MAX_WIDTH = 600;
export const MAX_PANEL_HEIGHT = 460;
export const TOOLBAR_HEIGHT = 40;
export const FOOTER_HEIGHT = 48;

export const ITEM_HEIGHT = {
  'model-item': 32,
  'no-provider': 32,
} as const;

/** Rail category listing the host's featured models (e.g. Auto) and the pinned new models. */
export const FEATURED_CATEGORY_ID = 'featured';
/** Rail category for models whose id matches no vendor icon. */
export const OTHER_CATEGORY_ID = 'other';

export const ENABLE_RESIZING = {
  bottom: false,
  bottomLeft: false,
  bottomRight: false,
  left: false,
  right: true,
  top: false,
  topLeft: false,
  topRight: false,
} as const;
