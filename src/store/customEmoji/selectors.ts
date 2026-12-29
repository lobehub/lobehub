import type { CustomEmoji } from '@/services/customEmoji';

import type { CustomEmojiState } from './initialState';

export const customEmojiSelectors = {
  /** One emoji: `undefined` while unknown, `null` when there is none with that id. */
  emoji:
    (id: string) =>
    (state: CustomEmojiState): CustomEmoji | null | undefined =>
      state.emojiMap[id],
};
