import { defineReplica, identityOnlyScope } from '@/libs/replica';
import { type CustomEmoji, customEmojiService } from '@/services/customEmoji';

/**
 * One emoji by id, for the messages that show it. Emojis belong to a person, not a workspace, so
 * one copy serves every scope. Kept in memory only: its image URL is signed for a day, and a
 * stored copy would paint a broken image after that.
 */
export const customEmojiResource = defineReplica<string, CustomEmoji | null>({
  fetcher: (id) => customEmojiService.resolve(id),
  key: (id) => id,
  name: 'customEmoji',
  scope: identityOnlyScope,
  storage: 'memory',
  version: 1,
});
