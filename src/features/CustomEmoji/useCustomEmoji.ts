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
    customEmojiActions.refreshEmoji(emoji.id).catch(() => setBrokenUrl(emoji.url));
  }, [emoji, retriedId]);

  return {
    image: emoji && emoji.url !== brokenUrl ? emoji.url : undefined,
    name: emoji?.name,
    onError,
  };
};
