/**
 * The generic moderation copy only says "revise your prompt", but a blocked generation may come
 * from the reference image or the model, and the block never says which. On the image page show
 * the copy that names every way forward instead.
 */
export const toImageSceneModerationKey = (key: string): string =>
  key === 'response.ProviderContentModeration' ? 'response.ProviderImageContentModeration' : key;
