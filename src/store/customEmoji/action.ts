import { createReplicaSlice, recordLens } from '@/libs/replica';
import type { CustomEmoji } from '@/services/customEmoji';

import type { CustomEmojiState } from './initialState';
import { customEmojiResource } from './projection';
import { useCustomEmojiStore } from './store';

class CustomEmojiActionImpl {
  readonly #emoji = createReplicaSlice(customEmojiResource, {
    actionPrefix: 'customEmoji/emoji',
    get: useCustomEmojiStore.getState,
    set: useCustomEmojiStore.setState,
    stateKey: 'emojiReplica',
    view: recordLens<CustomEmojiState, CustomEmoji | null>('emojiMap'),
  });

  /** One emoji a message shows, read through `customEmojiSelectors.emoji`. */
  useFetchEmoji = (id: string | undefined) => this.#emoji.useSync(id ?? null);

  /** Asks again for an emoji whose signed image URL stopped loading. */
  refreshEmoji = (id: string) => this.#emoji.fetch(id, { fresh: true });
}

export const customEmojiActions = new CustomEmojiActionImpl();
