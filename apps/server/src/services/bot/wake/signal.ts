import type { WakeAuthor, WakeSignal } from '@/server/services/conversationWake/types';

import { readTelegramReplyAuthor } from '../platforms/telegram/replyTarget';
import { parseDiscordMentions, resolveChannelKeys } from './platformFacts';

/** The part of a chat-sdk `Message` the wake pipeline reads. */
export interface WakeMessageLike {
  attachments?: unknown[];
  author?: {
    fullName?: string;
    isBot?: boolean | 'unknown';
    isMe?: boolean;
    userId?: string;
    userName?: string;
  };
  id: string;
  isMention?: boolean;
  /** `edited` is set when the message was dispatched from an edit rather than its first send. */
  metadata?: { dateSent?: Date; edited?: boolean; editedAt?: Date };
  raw?: unknown;
  text?: string;
}

export interface BuildWakeSignalInput {
  agentId: string;
  applicationId: string;
  message: WakeMessageLike;
  /** The bot owner's user id on this platform (`settings.userId`). */
  operatorUserId?: string;
  platform: string;
  platformThreadId: string;
  timestamp: number;
}

// Discord message types that are not a person typing: joins, pins, boosts, thread renames...
// 0 = default, 19 = reply, 20 = chat input command, 23 = context menu command.
const DISCORD_USER_MESSAGE_TYPES = new Set([0, 19, 20, 23]);

const readRawType = (raw: unknown): number | undefined => {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const type = (raw as { type?: unknown }).type;

  return typeof type === 'number' ? type : undefined;
};

const isSystemMessage = (platform: string, raw: unknown): boolean => {
  if (platform !== 'discord') return false;
  const type = readRawType(raw);

  return type !== undefined && !DISCORD_USER_MESSAGE_TYPES.has(type);
};

interface DiscordRawAuthor {
  global_name?: unknown;
  id?: unknown;
  username?: unknown;
}

/**
 * Who wrote the message a reply points at: Discord inlines `referenced_message`
 * and Telegram inlines `reply_to_message` (excluding forum topic root anchors).
 */
const readReplyTo = (
  platform: string,
  raw: unknown,
): Pick<WakeSignal, 'replyToAuthorId' | 'replyToAuthorName'> => {
  if (typeof raw !== 'object' || raw === null) return {};

  if (platform === 'telegram') {
    const replyAuthor = readTelegramReplyAuthor(raw);
    if (!replyAuthor) return {};

    return {
      replyToAuthorId: replyAuthor.authorId,
      ...(replyAuthor.authorName ? { replyToAuthorName: replyAuthor.authorName } : {}),
    };
  }

  if (platform !== 'discord') return {};
  const author = (raw as { referenced_message?: { author?: DiscordRawAuthor } | null })
    .referenced_message?.author;
  if (typeof author?.id !== 'string' || !author.id) return {};

  const name = [author.global_name, author.username].find(
    (value): value is string => typeof value === 'string' && !!value.trim(),
  );

  return { replyToAuthorId: author.id, ...(name ? { replyToAuthorName: name.trim() } : {}) };
};

/**
 * Normalizes a chat message into the fact the wake policies judge.
 *
 * Mentions are re-derived from the text on Discord only: that is where the adapter folds
 * broadcast pings into `isMention`. Elsewhere `mentions` stays undefined and the platform's own
 * flag is trusted.
 */
export const buildWakeSignal = ({
  agentId,
  applicationId,
  message,
  operatorUserId,
  platform,
  platformThreadId,
  timestamp,
}: BuildWakeSignalInput): WakeSignal => {
  const text = message.text ?? '';
  const userId = message.author?.userId;
  const author: WakeAuthor = {
    id: userId,
    // chat-sdk reports `isBot: 'unknown'` when the platform does not say; that is not a bot.
    isBot: message.author?.isBot === true,
    isMe: message.author?.isMe === true,
    isOwner: !!operatorUserId && userId === operatorUserId,
    isSystem: isSystemMessage(platform, message.raw),
  };

  return {
    agentId,
    applicationId,
    author,
    channelKeys: resolveChannelKeys(platform, applicationId, platformThreadId),
    hasAttachments: (message.attachments?.length ?? 0) > 0,
    mentions: platform === 'discord' ? parseDiscordMentions(text, applicationId) : undefined,
    message: text,
    platform,
    platformThreadId,
    ...readReplyTo(platform, message.raw),
    timestamp,
  };
};
