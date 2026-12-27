export interface ToolResultImage {
  mediaType?: string;
  url?: string;
}

/** Valid image references a tool result carries for visual/model display. */
export const imagesOf = (pluginState: unknown): ToolResultImage[] => {
  const images = (pluginState as { images?: unknown } | undefined)?.images;
  if (!Array.isArray(images)) return [];

  return images.filter((image): image is ToolResultImage => {
    if (!image || typeof image !== 'object') return false;
    const { url } = image as ToolResultImage;
    return typeof url === 'string' && url.length > 0;
  });
};

/** Drop markdown copies of images the card now renders as images. */
export const withoutRenderedImageLinks = (content: string, images: ToolResultImage[]) => {
  let text = content;
  for (const image of images) {
    if (image.url) text = text.split(`![](${image.url})`).join('');
  }
  return text.replaceAll(/\n{3,}/g, '\n\n').replaceAll(/^\n+|\n+$/g, '');
};
