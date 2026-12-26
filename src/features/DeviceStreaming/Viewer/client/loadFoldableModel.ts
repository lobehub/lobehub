import { isDesktop } from '@lobechat/const';

import { electronStreamingService } from '@/services/electron/streaming';

/** The model of a foldable iPhone that this Mac's Xcode has, if any. */
export const loadFoldableModel = async () => {
  if (!isDesktop) return undefined;
  try {
    const bytes = await electronStreamingService.readFoldableModel();
    if (!bytes) return undefined;
    const { parseAppleModel } = await import('./appleModel');
    return await parseAppleModel(bytes);
  } catch (error) {
    console.warn('[loadFoldableModel] drawing the foldable without its model', error);
    return undefined;
  }
};
