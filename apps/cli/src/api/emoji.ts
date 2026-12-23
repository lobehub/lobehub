import { channelRunOperationId } from '../commands/goal/reads';
import { type AnyProcedure, withRunOperation, wrapChannelApi } from './channel';
import { getTrpcClient } from './client';

export interface CustomEmoji {
  animated: boolean;
  /** Unicode emojis it answers to; absent from servers older than the field. */
  boundEmojis?: string[];
  height: number | null;
  id: string;
  /** What it shows; absent from servers older than the field. */
  keywords?: string[];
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

/** A set of emojis in the caller's picker; `owned` when they made it and can add to it. */
export interface EmojiPack {
  emojis: CustomEmoji[];
  id: string;
  owned: boolean;
  title: string;
}

interface Query<Input, Output> {
  query: (input: Input) => Promise<{ data: Output }>;
}

interface Mutation<Input, Output> {
  mutate: (input: Input) => Promise<Output>;
}

/**
 * The caller's custom emojis (`channel.emoji.*`), served by a Channels server. The dotted keys are
 * tRPC paths below `channel`, so a server without them gets `wrapChannelApi`'s explanation. In an
 * Agent run they are the Agent's own: a run token names its run, and a person's login names it with
 * `LOBEHUB_OPERATION_ID`, so what the Agent makes stays with it whoever asked.
 */
export interface EmojiApi {
  'emoji.create': Mutation<
    { boundEmojis?: string[]; fileId: string; keywords?: string[]; name?: string; packId?: string },
    { data: SavedEmoji }
  >;
  'emoji.createBatch': Mutation<
    {
      items: { boundEmojis?: string[]; fileId: string; keywords?: string[]; name?: string }[];
      packId?: string;
    },
    { data: (SavedEmoji | { error: { code: string; message: string } })[] }
  >;
  'emoji.createPack': Mutation<{ title: string }, { data: EmojiPack }>;
  'emoji.favorites': Query<void, CustomEmoji[]>;
  'emoji.packs': Query<void, EmojiPack[]>;
  'emoji.remove': Mutation<{ emojiId: string }, { success: boolean }>;
  'emoji.renamePack': Mutation<{ packId: string; title: string }, { data: EmojiPack }>;
  'emoji.resolve': Query<{ ids: string[] }, CustomEmoji[]>;
  'emoji.save': Mutation<{ emojiId: string }, { data: SavedEmoji }>;
  'emoji.update': Mutation<
    { boundEmojis?: string[]; emojiId: string; keywords?: string[]; name?: string },
    { data: CustomEmoji }
  >;
}

export const getEmojiApi = async (): Promise<EmojiApi> => {
  const client = await getTrpcClient();
  return wrapChannelApi<EmojiApi>(
    withRunOperation(
      (client as unknown as { channel: Record<string, AnyProcedure> }).channel,
      channelRunOperationId(),
    ),
  );
};
