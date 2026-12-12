export const DEFAULT_WIDTH = 320;
/** Wide enough for the provider rail plus a list that still fits a model name. */
export const MIN_WIDTH = 320;
export const MAX_WIDTH = 600;
export const MAX_PANEL_HEIGHT = 460;
export const TOOLBAR_HEIGHT = 40;
export const FOOTER_HEIGHT = 48;
/** Room added below the list for a host-supplied `footer`; matches the toolbar so the two bars frame the list evenly. */
export const SLOT_FOOTER_HEIGHT = TOOLBAR_HEIGHT;

export const ITEM_HEIGHT = {
  'model-item': 32,
  'no-provider': 32,
} as const;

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
