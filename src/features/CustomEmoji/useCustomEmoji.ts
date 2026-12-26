import { useCallback, useState } from 'react';

import { customEmojiActions, customEmojiSelectors, useCustomEmojiStore } from '@/store/customEmoji';

/**
 * A custom emoji by id, read while mounted. `image` is absent until it is known, for an id with no
 * emoji, and once its image cannot load: a URL that stopped loading (it is signed for a day) is
 * asked for again once.
 */
export const useCustomEmoji = (id: string | undefined) => {
  customEmojiActions.useFetchEmoji(id);
  const emoji = useCustomEmojiStore((s) => (id ? customEmojiSelectors.emoji(id)(s) : undefined));
  const [retriedId, setRetriedId] = useState<string>();
  const [brokenUrl, setBrokenUrl] = useState<string>();

  const onError = useCallback(() => {
    if (!emoji) return;
    if (retriedId === emoji.id) {
      setBrokenUrl(emoji.url);
      return;
    }
    setRetriedId(emoji.id);
    const { id: emojiId, url } = emoji;
    // The same URL again would not make the image load once more, so it counts as broken.
    const giveUpUnlessChanged = () => {
      const current = customEmojiSelectors.emoji(emojiId)(useCustomEmojiStore.getState());
      if (!current || current.url === url) setBrokenUrl(url);
    };
    customEmojiActions.refreshEmoji(emojiId).then(giveUpUnlessChanged, giveUpUnlessChanged);
  }, [emoji, retriedId]);

  return {
    image: emoji && emoji.url !== brokenUrl ? emoji.url : undefined,
    name: emoji?.name,
    onError,
  };
};
