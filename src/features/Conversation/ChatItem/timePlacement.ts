interface TimePlacementInput {
  hasHeaderAddon: boolean;
  isUser: boolean;
  showAvatar: boolean;
  showTitle: boolean;
}

/**
 * A user header with nothing but the time in it is an empty line above the bubble
 * until hover, so the time joins the actions row instead, at every density.
 */
export const shouldInlineTimeInActions = ({
  hasHeaderAddon,
  isUser,
  showAvatar,
  showTitle,
}: TimePlacementInput) => isUser && !showAvatar && !showTitle && !hasHeaderAddon;
