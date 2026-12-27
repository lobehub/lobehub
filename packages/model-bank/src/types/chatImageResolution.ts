/** Levels the chat `imageResolution` control offers when the card lists none. */
export const DEFAULT_CHAT_IMAGE_RESOLUTIONS: readonly string[] = ['1K', '2K', '4K'];

/**
 * The resolution list a chat card declares in `parameters.resolution.enum`, for any card shape
 * (bundled card, enabled-model row); undefined for non-chat cards and cards without one.
 */
export const getChatCardImageResolutions = (card: {
  parameters?: unknown;
  type?: string;
}): string[] | undefined => {
  if (card.type !== 'chat') return;
  const resolution = (card.parameters as { resolution?: { enum?: unknown } } | undefined)
    ?.resolution;
  return Array.isArray(resolution?.enum) ? (resolution.enum as string[]) : undefined;
};

/**
 * The chat image resolutions a model offers: its card's `parameters.resolution.enum`
 * (the same schema the `:image` card uses), else 1K / 2K / 4K.
 */
export const resolveChatImageResolutions = (
  imageResolutions?: readonly string[] | null,
): readonly string[] =>
  imageResolutions && imageResolutions.length > 0
    ? imageResolutions
    : DEFAULT_CHAT_IMAGE_RESOLUTIONS;
