import { resolveCustomEmojis } from '@/business/client/services/customEmoji';

/** One custom emoji, as a message shows it. `url` is signed for about a day. */
export interface CustomEmoji {
  id: string;
  name: string;
  url: string;
}

/** The ids one `resolveCustomEmojis` call reads. */
const RESOLVE_BATCH = 100;

interface Waiter {
  done: (emoji: CustomEmoji | null) => void;
  fail: (error: unknown) => void;
}

/**
 * Resolves every id asked for within one tick in as few calls as possible, so a page of messages
 * that each show an emoji costs one request rather than one per emoji.
 */
export const createResolveBatcher = (resolve: (ids: string[]) => Promise<CustomEmoji[]>) => {
  let queued = new Map<string, Waiter[]>();

  const flush = async () => {
    const waiting = queued;
    queued = new Map();
    const ids = [...waiting.keys()];
    for (let start = 0; start < ids.length; start += RESOLVE_BATCH) {
      const batch = ids.slice(start, start + RESOLVE_BATCH);
      try {
        const found = new Map((await resolve(batch)).map((emoji) => [emoji.id, emoji]));
        for (const id of batch)
          for (const { done } of waiting.get(id)!) done(found.get(id) ?? null);
      } catch (error) {
        for (const id of batch) for (const { fail } of waiting.get(id)!) fail(error);
      }
    }
  };

  return (id: string) =>
    new Promise<CustomEmoji | null>((done, fail) => {
      if (!queued.size) queueMicrotask(() => void flush());
      queued.set(id, [...(queued.get(id) ?? []), { done, fail }]);
    });
};

class CustomEmojiService {
  /** One emoji by id, or `null` when there is none; calls in the same tick share a request. */
  resolve = createResolveBatcher((ids) => resolveCustomEmojis(ids));
}

export const customEmojiService = new CustomEmojiService();
