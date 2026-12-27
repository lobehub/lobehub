export const ICON_SIZE = {
  xxs: 10,
  xs: 12,
  sm: 14,
  md: 16,
  lg: 18,
  xl: 20,
  xxl: 24,
} as const;

export const ICON_DISPLAY_SIZE = {
  xs: 28,
  sm: 32,
  md: 40,
  lg: 48,
  xl: 64,
  xxl: 80,
  xxxl: 96,
} as const;

export type IconSizeToken = (typeof ICON_SIZE)[keyof typeof ICON_SIZE];
export type IconDisplaySizeToken = (typeof ICON_DISPLAY_SIZE)[keyof typeof ICON_DISPLAY_SIZE];
