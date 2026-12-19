interface TelegramEntityLike {
  length: number;
  offset: number;
  type: string;
}

interface TelegramUserLike {
  first_name?: string;
  id?: number | string;
  is_bot?: boolean;
  last_name?: string;
  username?: string;
}

interface TelegramChatLike {
  id?: number | string;
  title?: string;
  username?: string;
}

export interface TelegramReplyMessageLike {
  caption_entities?: TelegramEntityLike[];
  entities?: TelegramEntityLike[];
  forum_topic_created?: unknown;
  from?: TelegramUserLike;
  is_topic_message?: boolean;
  message_id?: number;
  message_thread_id?: number;
  reply_to_message?: TelegramReplyMessageLike;
  sender_chat?: TelegramChatLike;
}

export interface TelegramReplyAuthor {
  authorId: string;
  authorName?: string;
}

const trimNonEmpty = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;

const normalizeId = (value: number | string | undefined): string | undefined => {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value === 'string' && value.trim().length > 0) return value.trim();
  return undefined;
};

/**
 * In Telegram forum supergroups, every non-reply message inside a topic carries
 * an automatic `reply_to_message` pointing at the topic's `forum_topic_created`
 * service message (whose `message_id` equals `message_thread_id`). If the bot
 * created the topic, that anchor's `from.id` is the bot itself — it must never
 * count as a user replying to the bot.
 */
export const isTelegramForumTopicRootAnchor = (
  message: TelegramReplyMessageLike,
  reply: TelegramReplyMessageLike,
): boolean => {
  if (reply.forum_topic_created) return true;
  return (
    message.is_topic_message === true &&
    typeof message.message_thread_id === 'number' &&
    reply.message_id === message.message_thread_id
  );
};

/**
 * Extract who authored the Telegram message a reply points at, ignoring
 * automatic forum-topic root anchors.
 */
export const readTelegramReplyAuthor = (raw: unknown): TelegramReplyAuthor | undefined => {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const message = raw as TelegramReplyMessageLike;
  const reply = message.reply_to_message;
  if (!reply || typeof reply !== 'object') return undefined;
  if (isTelegramForumTopicRootAnchor(message, reply)) return undefined;

  const fromId = normalizeId(reply.from?.id);
  if (fromId) {
    const fullName = [trimNonEmpty(reply.from?.first_name), trimNonEmpty(reply.from?.last_name)]
      .filter(Boolean)
      .join(' ');
    const authorName = fullName || trimNonEmpty(reply.from?.username);
    return { authorId: fromId, ...(authorName ? { authorName } : {}) };
  }

  const chatId = normalizeId(reply.sender_chat?.id);
  if (chatId) {
    const authorName =
      trimNonEmpty(reply.sender_chat?.title) || trimNonEmpty(reply.sender_chat?.username);
    return { authorId: chatId, ...(authorName ? { authorName } : {}) };
  }

  return undefined;
};

const targetsAnotherBotCommand = (
  message: TelegramReplyMessageLike,
  text: string,
  botUserName?: string,
): boolean => {
  const entities = message.entities ?? message.caption_entities;
  if (!entities?.length || !text) return false;

  const expectedSuffix = botUserName ? `@${botUserName.toLowerCase()}` : undefined;
  return entities.some((entity) => {
    if (entity.type !== 'bot_command') return false;
    const commandText = text.slice(entity.offset, entity.offset + entity.length);
    const atIndex = commandText.indexOf('@');
    if (atIndex === -1) return false;
    return !expectedSuffix || commandText.slice(atIndex).toLowerCase() !== expectedSuffix;
  });
};

/**
 * Whether an inbound Telegram message is a direct reply to this bot's own
 * message that should wake the bot without requiring an explicit `@username`.
 *
 * Excludes:
 * - forum topic root anchors (automatic `reply_to_message` for every topic post)
 * - self-replies (bot's own message replying to itself)
 * - explicit `/command@other_bot` commands addressed to a different bot
 */
export const isTelegramDirectReplyToBot = (
  message: TelegramReplyMessageLike,
  text: string,
  botUserId: string | undefined,
  botUserName?: string,
): boolean => {
  if (!botUserId) return false;
  const reply = message.reply_to_message;
  if (!reply || typeof reply !== 'object') return false;
  if (isTelegramForumTopicRootAnchor(message, reply)) return false;

  const replyAuthorId = normalizeId(reply.from?.id);
  if (replyAuthorId !== botUserId) return false;

  const senderId = normalizeId(message.from?.id);
  if (senderId === botUserId) return false;

  if (targetsAnotherBotCommand(message, text, botUserName)) return false;

  return true;
};
