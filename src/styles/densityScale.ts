import type { InterfaceDensity } from '@lobechat/types';

/**
 * Interface density scale — the single hand-written source of truth.
 *
 * StyleX only accepts literals in `defineVars` / `createTheme`, so the values
 * cannot be read from JS at compile time. Instead the px numbers live here once
 * and everything else is derived from this file:
 *
 * - `scripts/densityTokens.mts` generates `density.stylex.ts` (StyleX vars, Loose
 *   defaults) and `densityTheme.ts` (Compact overrides). Run `pnpm gen:density`.
 * - `density.ts` derives `DENSITY_TOKENS`, the numeric scale used for component
 *   props, including composed values such as `headerActionSize`.
 *
 * Every key also becomes a `--lobe-density-<kebab-case>` CSS variable, so
 * stylesheets read the same number instead of keeping a second token table.
 * Editing a value only ever happens here.
 */
export interface DensityScale {
  avatarSize: number;
  badgeHeight: number;
  badgeMinWidth: number;
  cardIconSize: number;
  cardPadding: number;
  contentGap: number;
  controlHeight: number;
  displayFontSize: number;
  fontSize: number;
  gap: number;
  headerAvatarSize: number;
  headerHeight: number;
  headerIconSize: number;
  headerSmallIconSize: number;
  headingFontSize: number;
  heroIconSize: number;
  iconBox: number;
  iconSize: number;
  largeIconSize: number;
  lineHeight: number;
  listIconSize: number;
  listRowHeight: number;
  modalPadding: number;
  paddingInline: number;
  pagePaddingBlockEnd: number;
  pagePaddingBlockStart: number;
  pagePaddingInline: number;
  pageTitleFontSize: number;
  panelPaddingInline: number;
  radius: number;
  rowHeight: number;
  sectionGap: number;
  space2xl: number;
  space2xs: number;
  space3xl: number;
  space4xl: number;
  space5xl: number;
  spaceBase: number;
  spaceLg: number;
  spaceMd: number;
  spaceSm: number;
  spaceXl: number;
  spaceXs: number;
  thumbnailSize: number;
  titleFontSize: number;
  toolbarHeight: number;
}

export const DENSITY_SCALE: Record<InterfaceDensity, DensityScale> = {
  compact: {
    avatarSize: 32,
    badgeHeight: 16,
    badgeMinWidth: 18,
    cardIconSize: 40,
    cardPadding: 12,
    contentGap: 8,
    controlHeight: 28,
    displayFontSize: 22,
    fontSize: 13,
    gap: 8,
    headerAvatarSize: 24,
    headerHeight: 40,
    headerIconSize: 16,
    headerSmallIconSize: 14,
    headingFontSize: 20,
    heroIconSize: 48,
    iconBox: 24,
    iconSize: 16,
    largeIconSize: 20,
    lineHeight: 20,
    listIconSize: 32,
    listRowHeight: 40,
    modalPadding: 16,
    paddingInline: 4,
    pagePaddingBlockEnd: 16,
    pagePaddingBlockStart: 24,
    pagePaddingInline: 16,
    pageTitleFontSize: 14,
    panelPaddingInline: 6,
    radius: 6,
    rowHeight: 32,
    sectionGap: 12,
    space2xl: 16,
    space2xs: 2,
    space3xl: 16,
    space4xl: 24,
    space5xl: 48,
    spaceBase: 8,
    spaceLg: 12,
    spaceMd: 8,
    spaceSm: 6,
    spaceXl: 12,
    spaceXs: 4,
    thumbnailSize: 56,
    titleFontSize: 16,
    toolbarHeight: 36,
  },
  loose: {
    avatarSize: 36,
    badgeHeight: 18,
    badgeMinWidth: 20,
    cardIconSize: 48,
    cardPadding: 16,
    contentGap: 12,
    controlHeight: 32,
    displayFontSize: 28,
    fontSize: 14,
    gap: 8,
    headerAvatarSize: 28,
    headerHeight: 44,
    headerIconSize: 20,
    headerSmallIconSize: 16,
    headingFontSize: 24,
    heroIconSize: 56,
    iconBox: 28,
    iconSize: 18,
    largeIconSize: 22,
    lineHeight: 22,
    listIconSize: 40,
    listRowHeight: 48,
    modalPadding: 20,
    paddingInline: 4,
    pagePaddingBlockEnd: 24,
    pagePaddingBlockStart: 32,
    pagePaddingInline: 24,
    pageTitleFontSize: 16,
    panelPaddingInline: 4,
    radius: 8,
    rowHeight: 36,
    sectionGap: 16,
    space2xl: 20,
    space2xs: 4,
    space3xl: 24,
    space4xl: 32,
    space5xl: 64,
    spaceBase: 12,
    spaceLg: 14,
    spaceMd: 10,
    spaceSm: 8,
    spaceXl: 16,
    spaceXs: 6,
    thumbnailSize: 64,
    titleFontSize: 18,
    toolbarHeight: 40,
  },
};
