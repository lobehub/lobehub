import type { CustomEmoji } from '@/services/customEmoji';

/**
 * Business slot: reads custom emojis by id (at most 100 per call), leaving out the ones that do
 * not exist. This build stores none, so a token in a message reads as `:name:`.
 */
export const resolveCustomEmojis = async (_ids: string[]): Promise<CustomEmoji[]> => [];
