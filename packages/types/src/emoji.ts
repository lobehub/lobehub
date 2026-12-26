/**
 * Who owns an emoji pack.
 * - `user`: one person's pack, shown only in their picker.
 * - `workspace`: shared with every workspace member.
 * - `agent`: an Agent's own pack, made in its runs; it stays with the Agent whoever asked it.
 */
export type EmojiPackScope = 'agent' | 'user' | 'workspace';

/**
 * - `favorites`: the implicit pack holding one person's loose saved emojis; one per person.
 * - `pack`: a named set, like a WeChat or Telegram sticker pack.
 */
export type EmojiPackKind = 'favorites' | 'pack';

/** `public` packs can be added by others through a share link. */
export type EmojiPackVisibility = 'private' | 'public';
