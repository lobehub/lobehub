import { formatSpeakerMessage } from '@lobechat/prompts';
import type { BotSenderMetadata } from '@lobechat/types';
import { isRecord, pickNonEmptyString, pickTrimmedString } from '@lobechat/utils/object';
import debug from 'debug';

import { SOURCE_MESSAGES_FIELD } from './mergeMessages';
import { extractTelegramRichMessageText } from './platforms/telegram/richMessage';

const log = debug('lobe-server:bot:format-prompt');

interface RawReferencedMessage {
  author?: { global_name?: string; username?: string };
  content?: string;
}

interface TelegramSenderLike {
  first_name?: string;
  title?: string;
  username?: string;
}

interface TelegramPollLike {
  options?: Array<{ text?: string }>;
  question?: string;
}

interface TelegramChecklistLike {
  tasks?: Array<{ completion_date?: number; text?: string }>;
  title?: string;
}

interface TelegramReplyToMessage {
  [key: string]: unknown;
  animation?: { file_name?: string };
  audio?: { file_name?: string; title?: string };
  caption?: string;
  checklist?: TelegramChecklistLike;
  contact?: { first_name?: string; phone_number?: string };
  document?: { file_name?: string };
  forum_topic_closed?: unknown;
  forum_topic_created?: unknown;
  forum_topic_edited?: unknown;
  forum_topic_reopened?: unknown;
  from?: TelegramSenderLike;
  general_forum_topic_hidden?: unknown;
  general_forum_topic_unhidden?: unknown;
  location?: unknown;
  photo?: unknown[];
  poll?: TelegramPollLike;
  rich_message?: unknown;
  sender_chat?: TelegramSenderLike;
  sticker?: { emoji?: string };
  story?: unknown;
  text?: string;
  venue?: { title?: string };
  video?: { file_name?: string };
  video_note?: unknown;
  voice?: unknown;
}

interface TelegramExternalReplyOrigin {
  chat?: TelegramSenderLike;
  sender_chat?: TelegramSenderLike;
  sender_user?: TelegramSenderLike;
  sender_user_name?: string;
}

interface TelegramExternalReply {
  [key: string]: unknown;
  animation?: { file_name?: string };
  audio?: { file_name?: string; title?: string };
  chat?: TelegramSenderLike;
  checklist?: TelegramChecklistLike;
  contact?: { first_name?: string; phone_number?: string };
  document?: { file_name?: string };
  link_preview_options?: { url?: string };
  location?: unknown;
  origin?: TelegramExternalReplyOrigin;
  photo?: unknown[];
  poll?: TelegramPollLike;
  sticker?: { emoji?: string };
  story?: unknown;
  venue?: { title?: string };
  video?: { file_name?: string };
  video_note?: unknown;
  voice?: unknown;
}

interface TelegramReplyToStory {
  chat?: TelegramSenderLike;
  id?: number;
}

interface ReferencedRaw {
  external_reply?: TelegramExternalReply;
  quote?: { text?: string };
  referenced_message?: RawReferencedMessage;
  reply_to_message?: TelegramReplyToMessage;
  reply_to_story?: TelegramReplyToStory;
}

interface ReferencedReplyFallback {
  author?: { fullName?: string; userName?: string };
  text?: string;
}

interface MessageLike {
  author: { fullName?: string; userId: string; userName?: string };
  /**
   * The platform payload. Only the fields this module reads are typed; the
   * rest (e.g. Discord `mentions`) is what `resolveMentions` / `sanitizeUserInput`
   * dig into per platform, so the shape stays open.
   */
  raw?: {
    [key: string]: unknown;
    author?: { avatar?: string | null; global_name?: string | null };
  } & ReferencedRaw;
  replyTo?: ReferencedReplyFallback;
  text: string;
}

interface FormatPromptOptions {
  /**
   * Resolve platform mention tokens to readable names without stripping any.
   * Applied to referenced (quoted) text, where "who was tagged" is content.
   */
  resolveMentions?: (text: string, message?: unknown) => string;
  /** Strip platform-specific bot mention artifacts from user input. */
  sanitizeUserInput?: (text: string, message?: unknown) => string;
}

const wrapReferencedMessage = (sender: string, content: string): string =>
  `<referenced_message sender="${sender.replaceAll('"', '&quot;')}">${content}</referenced_message>`;

const isTelegramForumServiceReply = (ref: TelegramReplyToMessage | undefined): boolean => {
  if (!ref) return false;
  return Boolean(
    ref.forum_topic_created ||
    ref.forum_topic_closed ||
    ref.forum_topic_reopened ||
    ref.forum_topic_edited ||
    ref.general_forum_topic_hidden ||
    ref.general_forum_topic_unhidden,
  );
};

const formatTelegramPoll = (poll: TelegramPollLike | undefined): string | undefined => {
  const question = pickTrimmedString(poll?.question);
  const options = Array.isArray(poll?.options)
    ? poll.options
        .map((option) => (isRecord(option) ? pickTrimmedString(option.text) : undefined))
        .filter((text): text is string => !!text)
    : [];
  if (!question && options.length === 0) return undefined;
  const header = question ? `[Poll] ${question}` : '[Poll]';
  return options.length > 0
    ? `${header}\n${options.map((option) => `- ${option}`).join('\n')}`
    : header;
};

const formatTelegramChecklist = (
  checklist: TelegramChecklistLike | undefined,
): string | undefined => {
  const title = pickTrimmedString(checklist?.title);
  const tasks = Array.isArray(checklist?.tasks)
    ? checklist.tasks
        .map((task) => {
          if (!isRecord(task)) return undefined;
          const text = pickTrimmedString(task.text);
          if (!text) return undefined;
          const mark = task.completion_date ? '[x]' : '[ ]';
          return `- ${mark} ${text}`;
        })
        .filter((line): line is string => !!line)
    : [];
  if (!title && tasks.length === 0) return undefined;
  const header = title ? `[Checklist] ${title}` : '[Checklist]';
  return tasks.length > 0 ? `${header}\n${tasks.join('\n')}` : header;
};

const resolveTelegramSender = (
  telegramRef: TelegramReplyToMessage | undefined,
  externalRef: TelegramExternalReply | undefined,
  replyToStory: TelegramReplyToStory | undefined,
  replyTo: ReferencedReplyFallback | undefined,
): string => {
  return (
    pickTrimmedString(telegramRef?.from?.first_name) ||
    pickTrimmedString(telegramRef?.from?.username) ||
    pickTrimmedString(telegramRef?.sender_chat?.title) ||
    pickTrimmedString(telegramRef?.sender_chat?.username) ||
    pickTrimmedString(externalRef?.origin?.sender_user?.first_name) ||
    pickTrimmedString(externalRef?.origin?.sender_user?.username) ||
    pickTrimmedString(externalRef?.origin?.sender_user_name) ||
    pickTrimmedString(externalRef?.origin?.sender_chat?.title) ||
    pickTrimmedString(externalRef?.origin?.sender_chat?.username) ||
    pickTrimmedString(externalRef?.origin?.chat?.title) ||
    pickTrimmedString(externalRef?.origin?.chat?.username) ||
    pickTrimmedString(externalRef?.chat?.title) ||
    pickTrimmedString(externalRef?.chat?.username) ||
    pickTrimmedString(replyToStory?.chat?.title) ||
    pickTrimmedString(replyToStory?.chat?.username) ||
    pickTrimmedString(replyToStory?.chat?.first_name) ||
    pickTrimmedString(replyTo?.author?.fullName) ||
    pickTrimmedString(replyTo?.author?.userName) ||
    'unknown'
  );
};

const describeTelegramMediaFallback = (
  payload: TelegramReplyToMessage | TelegramExternalReply,
  isExternal: boolean,
): string | undefined => {
  const prefix = isExternal ? 'Replied external' : 'Replied';
  if (Array.isArray(payload.photo) && payload.photo.length > 0) {
    return `[${prefix} photo without caption]`;
  }
  if (isRecord(payload.document)) {
    const name = pickTrimmedString(payload.document.file_name);
    return name
      ? `[${prefix} document "${name}" without caption]`
      : `[${prefix} document without caption]`;
  }
  if (isRecord(payload.video)) {
    const name = pickTrimmedString(payload.video.file_name);
    return name
      ? `[${prefix} video "${name}" without caption]`
      : `[${prefix} video without caption]`;
  }
  if (payload.video_note) return `[${prefix} video note]`;
  if (isRecord(payload.audio)) {
    const label =
      pickTrimmedString(payload.audio.title) || pickTrimmedString(payload.audio.file_name);
    return label ? `[${prefix} audio "${label}" without caption]` : `[${prefix} audio]`;
  }
  if (payload.voice) return `[${prefix} voice message]`;
  if (payload.animation) return `[${prefix} animation without caption]`;
  if (isRecord(payload.sticker)) {
    const emoji = pickTrimmedString(payload.sticker.emoji);
    return emoji ? `[${prefix} sticker ${emoji}]` : `[${prefix} sticker]`;
  }
  if (isRecord(payload.venue)) {
    const title = pickTrimmedString(payload.venue.title);
    return title ? `[${prefix} venue: ${title}]` : `[${prefix} venue]`;
  }
  if (payload.location) return `[${prefix} location]`;
  if (isRecord(payload.contact)) {
    const name = pickTrimmedString(payload.contact.first_name);
    return name ? `[${prefix} contact: ${name}]` : `[${prefix} contact]`;
  }
  if (payload.story) return `[${prefix} Telegram story — original text unavailable]`;
  return undefined;
};

const buildUnextractableTelegramFallback = (
  telegramRef: TelegramReplyToMessage | undefined,
  externalRef: TelegramExternalReply | undefined,
  replyToStory: TelegramReplyToStory | undefined,
): string | undefined => {
  if (telegramRef) {
    const mediaFallback = describeTelegramMediaFallback(telegramRef, false);
    if (mediaFallback) return mediaFallback;

    const kind = telegramRef.rich_message ? 'rich message' : 'message';
    log(
      'formatReferencedMessage: unable to extract text from Telegram reply_to_message (keys=%o)',
      Object.keys(telegramRef),
    );
    return `[Replied ${kind} — original text could not be extracted]`;
  }

  if (externalRef) {
    const mediaFallback = describeTelegramMediaFallback(externalRef, true);
    if (mediaFallback) return mediaFallback;

    const originChat =
      pickTrimmedString(externalRef.chat?.title) ||
      pickTrimmedString(externalRef.origin?.chat?.title) ||
      pickTrimmedString(externalRef.origin?.sender_chat?.title);
    log(
      'formatReferencedMessage: Telegram external_reply carried no extractable text (keys=%o)',
      Object.keys(externalRef),
    );
    return originChat
      ? `[Replied message from ${originChat} — original text unavailable from Telegram]`
      : '[Replied external message — original text unavailable from Telegram]';
  }

  if (replyToStory) {
    return '[Replied Telegram story — original text unavailable]';
  }

  return undefined;
};

/**
 * Extract referenced (replied-to) message from raw payload
 * and format it as an XML tag for the agent prompt.
 */
export const formatReferencedMessage = (
  raw: ReferencedRaw | undefined,
  transformContent: (content: string) => string = (content) => content,
  replyTo?: ReferencedReplyFallback,
): string | undefined => {
  const discordRef = raw?.referenced_message;
  if (discordRef?.content) {
    const sender = discordRef.author?.global_name || discordRef.author?.username || 'unknown';
    return wrapReferencedMessage(sender, transformContent(discordRef.content));
  }

  const rawTelegramRef = raw?.reply_to_message;
  const externalRef = raw?.external_reply;
  const replyToStory = raw?.reply_to_story;
  const selectedQuote = pickNonEmptyString(raw?.quote?.text);

  // Telegram attaches an automatic `forum_topic_created` service message as
  // `reply_to_message` to every ordinary message sent inside a Forum Topic.
  // Do not treat that topic anchor as a user reply unless it actually carries
  // reply content or a selected quote.
  const isForumServiceAnchor = isTelegramForumServiceReply(rawTelegramRef);
  const telegramRef = isForumServiceAnchor ? undefined : rawTelegramRef;

  const telegramContent =
    pickNonEmptyString(telegramRef?.text) ||
    pickNonEmptyString(telegramRef?.caption) ||
    extractTelegramRichMessageText(telegramRef?.rich_message) ||
    (!isForumServiceAnchor ? pickTrimmedString(replyTo?.text) : undefined) ||
    formatTelegramPoll(telegramRef?.poll ?? externalRef?.poll) ||
    formatTelegramChecklist(telegramRef?.checklist ?? externalRef?.checklist) ||
    pickTrimmedString(externalRef?.link_preview_options?.url);

  const fallbackNotice =
    !telegramContent && !selectedQuote
      ? buildUnextractableTelegramFallback(telegramRef, externalRef, replyToStory)
      : undefined;

  if (!telegramContent && !selectedQuote && !fallbackNotice) return undefined;

  const sender = resolveTelegramSender(telegramRef, externalRef, replyToStory, replyTo);

  if (!telegramContent) {
    if (selectedQuote) {
      return wrapReferencedMessage(sender, `<selected_quote>${selectedQuote}</selected_quote>`);
    }
    return wrapReferencedMessage(sender, fallbackNotice!);
  }

  if (selectedQuote) {
    return wrapReferencedMessage(
      sender,
      `<full_message>${telegramContent}</full_message>\n<selected_quote>${selectedQuote}</selected_quote>`,
    );
  }

  return wrapReferencedMessage(sender, telegramContent);
};

/**
 * A debounced / replayed turn is merged into one message whose `raw` is only
 * the LAST source's payload. A reply quoted by an earlier source lives on that
 * source's `raw`, so read every source rather than the merged `raw` alone.
 */
const getReferenceSources = (message: MessageLike): MessageLike[] => {
  const sources = (message as MessageLike & { [SOURCE_MESSAGES_FIELD]?: MessageLike[] })[
    SOURCE_MESSAGES_FIELD
  ];
  return sources?.length ? sources : [message];
};

/**
 * Format user message into agent prompt:
 * 1. Strip platform-specific bot mentions via sanitizeUserInput
 * 2. Prepend referenced (quoted/replied) message if present
 * 3. Add speaker tag with user identity
 */
export const formatPrompt = (message: MessageLike, options?: FormatPromptOptions): string => {
  let text = message.text;

  if (options?.sanitizeUserInput) {
    text = options.sanitizeUserInput(text, message);
  }

  // Prepend referenced (quoted/replied) messages if present. Mentions inside
  // them are only *named*, never stripped: "@Bot do X" quoted back should
  // still read as addressed to the bot.
  const resolveMentions = options?.resolveMentions;
  const transformContent = resolveMentions
    ? (content: string) => resolveMentions(content, message)
    : undefined;
  const referencedTexts = [
    ...new Set(
      getReferenceSources(message)
        .map((source) => formatReferencedMessage(source.raw, transformContent, source.replyTo))
        .filter((ref): ref is string => !!ref),
    ),
  ];
  if (referencedTexts.length > 0) {
    text = `${referencedTexts.join('\n')}\n${text}`;
  }

  const { avatar, id, nickname, username } = resolveSpeaker(message);

  return formatSpeakerMessage({ avatar, id, nickname, username }, text);
};

/**
 * Single source of the author identity used by both the `<speaker>` prompt tag
 * and the persisted `metadata.botSender`, so the model and the UI never see
 * two different names for the same person.
 */
const resolveSpeaker = (message: Pick<MessageLike, 'author' | 'raw'>) => {
  const { userId, userName, fullName } = message.author;
  const raw = message.raw?.author;
  return {
    avatar: raw?.avatar ?? '',
    id: userId,
    nickname: raw?.global_name ?? fullName,
    username: userName,
  };
};

const DISCORD_CDN = 'https://cdn.discordapp.com';

/**
 * Turn whatever the platform handed us into an absolute avatar URL. Discord
 * only exposes an avatar *hash* on `raw.author`, which is meaningless to an
 * `<img>` until combined with the user id.
 */
export const resolveBotSenderAvatar = (
  avatar: string | undefined,
  platform: string,
  userId: string,
): string | undefined => {
  if (!avatar) return undefined;
  if (/^https?:\/\//.test(avatar)) return avatar;
  if (platform === 'discord') {
    const ext = avatar.startsWith('a_') ? 'gif' : 'png';
    return `${DISCORD_CDN}/avatars/${userId}/${avatar}.${ext}`;
  }
  return undefined;
};

/**
 * Build the structured sender block stored on the inbound user message so the
 * workspace UI can show the real platform author instead of the bot owner.
 */
export const buildBotSender = (
  message: Pick<MessageLike, 'author' | 'raw'>,
  platform: string,
): BotSenderMetadata => {
  const { avatar, id, nickname, username } = resolveSpeaker(message);
  return {
    avatar: resolveBotSenderAvatar(avatar, platform, id),
    fullName: nickname || undefined,
    id,
    platform,
    // Feishu/Lark fills both fields with the display name — drop the duplicate.
    username: username && username !== nickname ? username : undefined,
  };
};
