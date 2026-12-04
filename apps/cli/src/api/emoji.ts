import { type AnyProcedure, wrapChannelApi } from './channel';
import { getTrpcClient } from './client';

export interface CustomEmoji {
  animated: boolean;
  height: number | null;
  id: string;
  name: string;
  removed: boolean;
  url: string;
  width: number | null;
}

/** `created: false` means the same image was already among the caller's emojis. */
export interface SavedEmoji {
  created: boolean;
  emoji: CustomEmoji;
}

interface Query<Input, Output> {
  query: (input: Input) => Promise<{ data: Output }>;
}

interface Mutation<Input, Output> {
  mutate: (input: Input) => Promise<Output>;
}

/**
 * The caller's custom emojis (`channel.emoji.*`), served by a Channels server. The dotted keys are
 * tRPC paths below `channel`, so a server without them gets `wrapChannelApi`'s explanation.
 */
export interface EmojiApi {
  'emoji.create': Mutation<{ fileId: string; name?: string }, { data: SavedEmoji }>;
  'emoji.favorites': Query<void, CustomEmoji[]>;
  'emoji.remove': Mutation<{ emojiId: string }, { success: boolean }>;
  'emoji.resolve': Query<{ ids: string[] }, CustomEmoji[]>;
  'emoji.save': Mutation<{ emojiId: string }, { data: SavedEmoji }>;
}

export const getEmojiApi = async (): Promise<EmojiApi> => {
  const client = await getTrpcClient();
  return wrapChannelApi<EmojiApi>(
    (client as unknown as { channel: Record<string, AnyProcedure> }).channel,
  );
};
