import type {
  Adapter,
  AdapterPostableMessage,
  Attachment,
  Author,
  ChatInstance,
  EmojiValue,
  FetchOptions,
  FetchResult,
  FileUpload,
  FormattedContent,
  Logger,
  RawMessage,
  ThreadInfo,
  WebhookOptions,
} from 'chat';
import { Message, parseMarkdown } from 'chat';
import mime from 'mime';

import { getWechatTextSendCount, WechatApiClient, WechatUploadMediaType } from './api';
import { WechatFormatConverter } from './format-converter';
import type { MessageItem, WechatAdapterConfig, WechatRawMessage, WechatThreadId } from './types';
import { MessageItemType, MessageState, MessageType } from './types';
import { decodeWechatVoice } from './voice';
import { isAuthorizedWebhookRequest, resolveWechatWebhookToken } from './webhookAuth';

/**
 * Extract text content from a WechatRawMessage's item_list.
 */
function extractText(msg: WechatRawMessage): string {
  const parts: string[] = [];
  for (const item of msg.item_list) {
    switch (item.type) {
      case MessageItemType.TEXT: {
        if (item.text_item?.text) parts.push(item.text_item.text);
        break;
      }
      case MessageItemType.IMAGE: {
        // Image content is conveyed via attachments, no text placeholder needed
        break;
      }
      case MessageItemType.VOICE: {
        // WeChat's own transcript; it stands in for the recording, see `needsVoiceFile`
        if (item.voice_item?.text) parts.push(item.voice_item.text);
        break;
      }
      case MessageItemType.FILE: {
        parts.push(`[file: ${item.file_item?.file_name || 'unknown'}]`);
        break;
      }
      case MessageItemType.VIDEO: {
        // Video content is conveyed via attachments, no text placeholder needed
        break;
      }
    }
  }
  return parts.join('\n');
}

function parseOptionalNumber(value: number | string | undefined): number | undefined {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (typeof value !== 'string' || value.trim() === '') return undefined;

  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

/**
 * The recording is only worth sending when WeChat gave no transcript: with one,
 * the message text already says the same, and the file costs a download, storage
 * and a transcription call. Tencent's own openclaw-weixin client does the same.
 */
const needsVoiceFile = (item: WechatRawMessage['item_list'][number]): boolean =>
  !!item.voice_item && !item.voice_item.text?.trim();

/**
 * Check whether a message item carries CDN media that can be downloaded.
 */
function hasCdnMedia(item: WechatRawMessage['item_list'][number]): boolean {
  switch (item.type) {
    case MessageItemType.IMAGE: {
      return !!item.image_item?.media?.encrypt_query_param;
    }
    case MessageItemType.FILE: {
      return !!item.file_item?.media?.encrypt_query_param;
    }
    case MessageItemType.VOICE: {
      return !!item.voice_item?.media?.encrypt_query_param;
    }
    case MessageItemType.VIDEO: {
      return !!item.video_item?.media?.encrypt_query_param;
    }
    default: {
      return false;
    }
  }
}

/**
 * Walk a raw WeChat message and produce metadata-only attachments — no
 * downloads, no decryption. Used by `WechatAdapter.parseRawEvent` so the
 * inbound parse path stays cheap: media bytes are downloaded later, on
 * demand, by the server-side `WechatGatewayClient.extractFiles`.
 *
 * Why metadata-only at parse time:
 *   1. The chat-sdk's `Message.toJSON` strips `buffer` from attachments
 *      whenever the message is enqueued (debounce always; queue when busy),
 *      so any eager-downloaded buffer is wasted on the serialization round-trip.
 *   2. Most inbound messages in group chats are not addressed to the bot —
 *      pre-downloading them is pure CPU/bandwidth waste for the 99% case.
 *   3. Concentrating the download path in one place (the server-side
 *      `extractFiles`) makes the data flow easier to reason about.
 *
 * The fields populated here all survive `Message.toJSON` (type/mimeType/
 * name/size are in its allowlist), so downstream consumers still get a
 * count + descriptive metadata for each attachment.
 */
export function extractMediaMetadata(msg: WechatRawMessage): Attachment[] {
  const attachments: Attachment[] = [];

  for (const item of msg.item_list) {
    switch (item.type) {
      case MessageItemType.IMAGE: {
        if (!item.image_item) break;
        attachments.push({
          mimeType: 'image/jpeg',
          name: 'image.jpg',
          type: 'image',
          url: '',
        } as Attachment);
        break;
      }
      case MessageItemType.VOICE: {
        if (!needsVoiceFile(item)) break;
        // Voice arrives as SILK or raw Opus but is decoded to WAV on download (see
        // `decodeWechatVoice`), so advertise the shape consumers will get.
        attachments.push({
          mimeType: 'audio/wav',
          name: 'voice.wav',
          type: 'audio',
          url: '',
        } as Attachment);
        break;
      }
      case MessageItemType.FILE: {
        if (!item.file_item) break;
        const fileName = item.file_item.file_name;
        const fileMimeType = (fileName && mime.getType(fileName)) || 'application/octet-stream';
        attachments.push({
          mimeType: fileMimeType,
          name: fileName,
          size: parseOptionalNumber(item.file_item.len),
          type: 'file',
          url: '',
        } as Attachment);
        break;
      }
      case MessageItemType.VIDEO: {
        if (!item.video_item) break;
        attachments.push({
          mimeType: 'video/mp4',
          size: parseOptionalNumber(item.video_item.video_size),
          type: 'video',
          url: '',
        } as Attachment);
        break;
      }
    }
  }

  return attachments;
}

/**
 * Standalone helper that downloads + decrypts media for a raw WeChat
 * message, returning attachments with `buffer` populated. This is the
 * primary download path used by the server-side `WechatGatewayClient.extractFiles`
 * to materialize media on demand after a chat-sdk Redis round-trip has
 * stripped any in-memory buffers.
 *
 * Pure function — owns no state, takes the api client + raw message + an
 * optional logger. Includes the cascading image fallback (CDN main → thumb
 * → direct URL).
 */
type WarnFn = (message: string, ...args: unknown[]) => void;

export async function downloadMediaFromRawMessage(
  api: WechatApiClient,
  msg: WechatRawMessage,
  logger?: Pick<Logger, 'warn'>,
): Promise<Attachment[]> {
  const warn: WarnFn = logger?.warn?.bind(logger) ?? (() => {});
  const attachments: Attachment[] = [];

  for (const item of msg.item_list) {
    try {
      switch (item.type) {
        case MessageItemType.IMAGE: {
          const attachment = await downloadImageItemFromRaw(api, item, warn);
          if (attachment) attachments.push(attachment);
          break;
        }
        case MessageItemType.VOICE: {
          if (!needsVoiceFile(item) || !hasCdnMedia(item) || !item.voice_item?.media) break;
          const voiceBuf = await api.downloadCdnMedia(item.voice_item.media);
          // Raw SILK and Opus are unplayable in browsers and unsupported by audio-capable
          // models; decode to WAV here so every downstream consumer gets a
          // real audio file (a failed decode falls back to the raw bytes).
          const voice = await decodeWechatVoice(voiceBuf, item.voice_item, (error) =>
            warn(`[wechat] voice decode failed, keeping the raw bytes: ${String(error)}`),
          );
          attachments.push({
            buffer: voice.buffer,
            mimeType: voice.mimeType,
            name: voice.name,
            size: voice.buffer.length,
            type: 'audio',
            url: '',
          } as Attachment);
          break;
        }
        case MessageItemType.FILE: {
          if (!hasCdnMedia(item) || !item.file_item?.media) break;
          const fileBuf = await api.downloadCdnMedia(item.file_item.media);
          const fileName = item.file_item?.file_name;
          const fileMimeType = (fileName && mime.getType(fileName)) || 'application/octet-stream';
          attachments.push({
            buffer: fileBuf,
            mimeType: fileMimeType,
            name: fileName,
            size: parseOptionalNumber(item.file_item?.len),
            type: 'file',
            url: '',
          } as Attachment);
          break;
        }
        case MessageItemType.VIDEO: {
          if (!hasCdnMedia(item) || !item.video_item?.media) break;
          const videoBuf = await api.downloadCdnMedia(item.video_item.media);
          attachments.push({
            buffer: videoBuf,
            mimeType: 'video/mp4',
            size: parseOptionalNumber(item.video_item?.video_size),
            type: 'video',
            url: '',
          } as Attachment);
          break;
        }
      }
    } catch (error) {
      warn('Failed to download %s media from CDN: %s', MessageItemType[item.type], error);
    }
  }

  return attachments;
}

/**
 * Image-specific helper used by {@link downloadMediaFromRawMessage}. Cascades:
 *   1. CDN main media (image_item.media)
 *   2. CDN thumbnail (image_item.thumb_media)
 *   3. Direct URL (image_item.url)
 */
async function downloadImageItemFromRaw(
  api: WechatApiClient,
  item: WechatRawMessage['item_list'][number],
  warn: WarnFn,
): Promise<Attachment | undefined> {
  const imageItem = item.image_item;
  if (!imageItem) return undefined;

  // 1. Try CDN download from main media
  if (imageItem.media?.encrypt_query_param) {
    try {
      const buf = await api.downloadCdnMedia(imageItem.media, imageItem.aeskey);
      return {
        buffer: buf,
        mimeType: 'image/jpeg',
        name: 'image.jpg',
        type: 'image',
        url: '',
      } as Attachment;
    } catch (error) {
      warn('CDN image download failed: %s', error);
    }
  }

  // 2. Try CDN thumbnail as fallback
  if (imageItem.thumb_media?.encrypt_query_param) {
    try {
      const buf = await api.downloadCdnMedia(imageItem.thumb_media, imageItem.aeskey);
      return {
        buffer: buf,
        mimeType: 'image/jpeg',
        name: 'image.jpg',
        type: 'image',
        url: '',
      } as Attachment;
    } catch (error) {
      warn('CDN thumbnail download failed: %s', error);
    }
  }

  // 3. Fall back to direct url field
  if (imageItem.url) {
    try {
      const response = await fetch(imageItem.url, {
        signal: AbortSignal.timeout(15_000),
      });
      if (response.ok) {
        const buf = Buffer.from(await response.arrayBuffer());
        const contentType = response.headers.get('content-type') || 'image/jpeg';
        return {
          buffer: buf,
          mimeType: contentType,
          name: 'image.jpg',
          type: 'image',
          url: '',
        } as Attachment;
      }
      warn('Image url fallback failed: HTTP %d', response.status);
    } catch (error) {
      warn('Image url fallback failed: %s', error);
    }
  }

  warn('No image source available (no CDN media, no thumb, no url)');
  return undefined;
}

/**
 * Normalized outbound media descriptor used by `WechatAdapter.postMessage`.
 * Bridges chat-sdk's two attachment shapes (Attachment vs FileUpload) into a
 * single buffer-backed record before uploading to the iLink CDN.
 */
interface OutboundMediaSpec {
  buffer: Buffer;
  mimeType?: string;
  name?: string;
  type: 'image' | 'file' | 'video' | 'audio';
}

/**
 * Resolve an Attachment's binary bytes from any of the SDK's three sources:
 * inline `data`, lazy `fetchData()`, or `url`. Returns undefined if none work.
 */
async function loadAttachmentBuffer(
  attachment: Attachment,
  logger?: Pick<Logger, 'warn'>,
): Promise<Buffer | undefined> {
  if (attachment.data) {
    return blobOrBufferToBuffer(attachment.data);
  }
  if (typeof attachment.fetchData === 'function') {
    try {
      // chat@4.39.0 widened fetchData to Promise<Buffer | ArrayBuffer>
      return await blobOrBufferToBuffer(await attachment.fetchData());
    } catch (error) {
      logger?.warn?.('Attachment fetchData failed: %s', error);
    }
  }
  if (attachment.url) {
    try {
      const response = await fetch(attachment.url, {
        signal: AbortSignal.timeout(15_000),
      });
      if (response.ok) {
        return Buffer.from(await response.arrayBuffer());
      }
      logger?.warn?.('Attachment url fetch failed: HTTP %d', response.status);
    } catch (error) {
      logger?.warn?.('Attachment url fetch failed: %s', error);
    }
  }
  return undefined;
}

async function fileUploadToBuffer(file: FileUpload): Promise<Buffer | undefined> {
  return blobOrBufferToBuffer(file.data);
}

async function blobOrBufferToBuffer(
  data: Buffer | Blob | ArrayBuffer,
): Promise<Buffer | undefined> {
  if (Buffer.isBuffer(data)) return data;
  if (data instanceof ArrayBuffer) return Buffer.from(data);
  if (typeof Blob !== 'undefined' && data instanceof Blob) {
    return Buffer.from(await data.arrayBuffer());
  }
  return undefined;
}

/**
 * Infer a chat-sdk Attachment.type from a filename or mime type when we only
 * have a FileUpload (which doesn't carry the type field).
 */
function inferAttachmentType(
  filename: string,
  mimeType?: string,
): 'image' | 'file' | 'video' | 'audio' {
  const resolvedMime = mimeType || mime.getType(filename) || '';
  if (resolvedMime.startsWith('image/')) return 'image';
  if (resolvedMime.startsWith('video/')) return 'video';
  if (resolvedMime.startsWith('audio/')) return 'audio';
  return 'file';
}

function mapToUploadMediaType(type: 'image' | 'file' | 'video' | 'audio'): WechatUploadMediaType {
  switch (type) {
    case 'image': {
      return WechatUploadMediaType.IMAGE;
    }
    case 'video': {
      return WechatUploadMediaType.VIDEO;
    }
    case 'audio': {
      return WechatUploadMediaType.VOICE;
    }
    default: {
      return WechatUploadMediaType.FILE;
    }
  }
}

/**
 * WeChat (iLink) adapter for Chat SDK.
 *
 * Handles webhook requests forwarded by the long-polling monitor
 * and message operations via iLink Bot API.
 */
export class WechatAdapter implements Adapter<WechatThreadId, WechatRawMessage> {
  readonly name = 'wechat';
  private readonly api: WechatApiClient;
  private readonly formatConverter: WechatFormatConverter;
  private readonly onBeforeSendMessage?: WechatAdapterConfig['onBeforeSendMessage'];
  private readonly webhookToken: string;
  private _userName: string;
  private _botUserId?: string;
  private chat!: ChatInstance;
  private logger!: Logger;

  /**
   * Per-thread contextToken cache.
   * WeChat requires echoing the context_token from the latest inbound message.
   */
  private contextTokens = new Map<string, string>();

  get userName(): string {
    return this._userName;
  }

  get botUserId(): string | undefined {
    return this._botUserId;
  }

  constructor(config: WechatAdapterConfig & { userName?: string }) {
    this.api = new WechatApiClient(config.botToken, config.botId, config.baseUrl);
    this.formatConverter = new WechatFormatConverter();
    this.onBeforeSendMessage = config.onBeforeSendMessage;
    this.webhookToken = resolveWechatWebhookToken(config);
    this._userName = config.userName || 'wechat-bot';
    this._botUserId = config.botId;
  }

  async initialize(chat: ChatInstance): Promise<void> {
    this.chat = chat;
    this.logger = chat.getLogger(this.name);
    this._userName = chat.getUserName();

    this.logger.info('Initialized WeChat adapter (botUserId=%s)', this._botUserId);
  }

  // ------------------------------------------------------------------
  // Webhook handling — processes forwarded messages from the monitor
  // ------------------------------------------------------------------

  async handleWebhook(request: Request, options?: WebhookOptions): Promise<Response> {
    // Messages arrive from the polling relay, never from WeChat directly, and
    // the relay must prove it holds the bot credentials before any
    // sender-controlled ids reach the Chat SDK.
    if (!isAuthorizedWebhookRequest(request, this.webhookToken)) {
      this.logger?.warn('Rejected webhook request with missing or invalid authorization');
      return new Response('Unauthorized', { status: 401 });
    }

    const bodyText = await request.text();

    let msg: WechatRawMessage;
    try {
      msg = JSON.parse(bodyText);
    } catch {
      return new Response('Invalid JSON', { status: 400 });
    }

    // Skip bot's own messages and non-finished messages
    if (msg.message_type === MessageType.BOT) {
      return Response.json({ ok: true });
    }
    if (msg.message_state !== undefined && msg.message_state !== MessageState.FINISH) {
      return Response.json({ ok: true });
    }

    const text = extractText(msg);
    const hasMedia = msg.item_list.some(
      (item) =>
        item.type === MessageItemType.IMAGE ||
        item.type === MessageItemType.VIDEO ||
        item.type === MessageItemType.VOICE ||
        item.type === MessageItemType.FILE,
    );
    if (!text.trim() && !hasMedia) {
      return Response.json({ ok: true });
    }

    // Build thread ID and cache context token
    const threadId = this.encodeThreadId({ id: msg.from_user_id, type: 'single' });
    this.contextTokens.set(threadId, msg.context_token);

    const messageFactory = async () => this.parseRawEvent(msg, threadId, text);
    this.chat.processMessage(this, threadId, messageFactory, options);

    return Response.json({ ok: true });
  }

  // ------------------------------------------------------------------
  // Message operations
  // ------------------------------------------------------------------

  async postMessage(
    threadId: string,
    message: AdapterPostableMessage,
  ): Promise<RawMessage<WechatRawMessage>> {
    const { id } = this.decodeThreadId(threadId);
    const text = this.formatConverter.renderPostable(message);
    const contextToken = this.contextTokens.get(threadId) || '';

    const sentItems: MessageItem[] = [];

    if (text.trim()) {
      await this.onBeforeSendMessage?.({ count: getWechatTextSendCount(text), toUserId: id });
      await this.api.sendMessage(id, text, contextToken);
      sentItems.push({ text_item: { text }, type: MessageItemType.TEXT });
    }

    // Per protocol-spec §6.7, media items are sent as separate sendmessage calls
    // (one item per request). We collect attachments + files from the postable
    // payload, materialize their bytes, and upload each to the iLink CDN.
    const mediaSpecs = await this.collectMediaSpecs(message);
    for (const spec of mediaSpecs) {
      try {
        const item = await this.uploadAndBuildMediaItem(id, spec);
        await this.onBeforeSendMessage?.({ count: 1, toUserId: id });
        await this.api.sendItem(id, item, contextToken);
        sentItems.push(item);
      } catch (error) {
        // Single-attachment failure shouldn't abort the rest — log and continue.
        this.logger.warn(
          'Failed to send %s attachment "%s" to WeChat: %s',
          spec.type,
          spec.name ?? '(unnamed)',
          error,
        );
      }
    }

    // Fall back to an empty TEXT item if nothing was sent (preserves previous
    // behavior where postMessage always produced a raw message).
    const itemList =
      sentItems.length > 0 ? sentItems : [{ text_item: { text }, type: MessageItemType.TEXT }];

    return {
      id: `bot_${Date.now()}`,
      raw: {
        client_id: `lobehub_${Date.now()}`,
        context_token: contextToken,
        create_time_ms: Date.now(),
        from_user_id: this._botUserId || '',
        item_list: itemList,
        message_id: 0,
        message_state: MessageState.FINISH,
        message_type: MessageType.BOT,
        to_user_id: id,
      },
      threadId,
    };
  }

  /**
   * Pull `attachments` and `files` off a postable message (the shape varies by
   * union member) and normalize them into a flat list with the bytes we'll need.
   */
  private async collectMediaSpecs(message: AdapterPostableMessage): Promise<OutboundMediaSpec[]> {
    if (typeof message === 'string') return [];

    const attachments: Attachment[] = [];
    const files: FileUpload[] = [];

    // PostableRaw / PostableMarkdown / PostableAst all use the same `attachments` + `files` shape.
    // PostableCard only carries `files`. CardElement carries neither.
    if ('attachments' in message && Array.isArray(message.attachments)) {
      attachments.push(...message.attachments);
    }
    if ('files' in message && Array.isArray(message.files)) {
      files.push(...message.files);
    }

    const specs: OutboundMediaSpec[] = [];

    for (const attachment of attachments) {
      const buffer = await loadAttachmentBuffer(attachment, this.logger);
      if (!buffer) continue;
      specs.push({
        buffer,
        mimeType: attachment.mimeType,
        name: attachment.name,
        type: attachment.type,
      });
    }

    for (const file of files) {
      const buffer = await fileUploadToBuffer(file);
      if (!buffer) continue;
      specs.push({
        buffer,
        mimeType: file.mimeType,
        name: file.filename,
        type: inferAttachmentType(file.filename, file.mimeType),
      });
    }

    return specs;
  }

  /**
   * Upload one media buffer to the iLink CDN and build the corresponding
   * MessageItem to send via {@link WechatApiClient.sendItem}.
   */
  private async uploadAndBuildMediaItem(
    toUserId: string,
    spec: OutboundMediaSpec,
  ): Promise<MessageItem> {
    const mediaType = mapToUploadMediaType(spec.type);
    const result = await this.api.uploadCdnMedia(toUserId, mediaType, spec.buffer);
    const cdnMedia = {
      aes_key: result.aesKey,
      encrypt_query_param: result.encryptQueryParam,
      encrypt_type: 1 as const,
    };

    switch (mediaType) {
      case WechatUploadMediaType.IMAGE: {
        return {
          image_item: { media: cdnMedia },
          type: MessageItemType.IMAGE,
        };
      }
      case WechatUploadMediaType.VIDEO: {
        return {
          type: MessageItemType.VIDEO,
          video_item: { media: cdnMedia, video_size: result.cipherSize },
        };
      }
      case WechatUploadMediaType.VOICE: {
        return {
          type: MessageItemType.VOICE,
          voice_item: { media: cdnMedia },
        };
      }
      default: {
        return {
          file_item: {
            file_name: spec.name,
            len: String(spec.buffer.length),
            media: cdnMedia,
          },
          type: MessageItemType.FILE,
        };
      }
    }
  }

  async editMessage(
    threadId: string,
    _messageId: string,
    message: AdapterPostableMessage,
  ): Promise<RawMessage<WechatRawMessage>> {
    // WeChat doesn't support editing — fall back to posting a new message
    return this.postMessage(threadId, message);
  }

  async deleteMessage(_threadId: string, _messageId: string): Promise<void> {
    this.logger.warn('Message deletion not supported for WeChat');
  }

  async fetchMessages(
    _threadId: string,
    _options?: FetchOptions,
  ): Promise<FetchResult<WechatRawMessage>> {
    return { messages: [], nextCursor: undefined };
  }

  async fetchThread(threadId: string): Promise<ThreadInfo> {
    const { type, id } = this.decodeThreadId(threadId);
    return {
      channelId: threadId,
      id: threadId,
      isDM: type === 'single',
      metadata: { id, type },
    };
  }

  // ------------------------------------------------------------------
  // Message parsing
  // ------------------------------------------------------------------

  parseMessage(raw: WechatRawMessage): Message<WechatRawMessage> {
    const text = extractText(raw);
    const formatted = parseMarkdown(text);
    const threadId = this.encodeThreadId({ id: raw.from_user_id, type: 'single' });

    // No attachments here — neither this nor `parseRawEvent` downloads media
    // anymore. Server-side `WechatGatewayClient.extractFiles` is the sole
    // download path; it walks `message.raw.item_list` on demand.
    return new Message({
      attachments: [],
      author: {
        fullName: raw.from_user_id,
        isBot: raw.message_type === MessageType.BOT,
        isMe: raw.message_type === MessageType.BOT,
        userId: raw.from_user_id,
        userName: raw.from_user_id,
      },
      formatted,
      id: String(raw.message_id || 0),
      metadata: {
        dateSent: new Date(raw.create_time_ms || Date.now()),
        edited: false,
      },
      raw,
      text,
      threadId,
    });
  }

  private parseRawEvent(
    msg: WechatRawMessage,
    threadId: string,
    text: string,
  ): Message<WechatRawMessage> {
    const formatted = parseMarkdown(text);

    // Metadata-only attachments — actual binary download happens later, on
    // demand, in the server-side `WechatGatewayClient.extractFiles`. See
    // `extractMediaMetadata` for why we don't pre-download here.
    const attachments = extractMediaMetadata(msg);

    const author: Author = {
      fullName: msg.from_user_id,
      isBot: false,
      isMe: false,
      userId: msg.from_user_id,
      userName: msg.from_user_id,
    };

    return new Message({
      attachments,
      author,
      formatted,
      id: String(msg.message_id || 0),
      metadata: {
        dateSent: new Date(msg.create_time_ms || Date.now()),
        edited: false,
      },
      raw: msg,
      text,
      threadId,
    });
  }

  // ------------------------------------------------------------------
  // Reactions & typing (limited support)
  // ------------------------------------------------------------------

  async addReaction(
    _threadId: string,
    _messageId: string,
    _emoji: EmojiValue | string,
  ): Promise<void> {}

  async removeReaction(
    _threadId: string,
    _messageId: string,
    _emoji: EmojiValue | string,
  ): Promise<void> {}

  async startTyping(threadId: string): Promise<void> {
    const { id } = this.decodeThreadId(threadId);
    const contextToken = this.contextTokens.get(threadId);
    if (!contextToken) return;
    await this.api.startTyping(id, contextToken);
  }

  // ------------------------------------------------------------------
  // Thread ID encoding
  // ------------------------------------------------------------------

  encodeThreadId(data: WechatThreadId): string {
    return `wechat:${data.type}:${data.id}`;
  }

  decodeThreadId(threadId: string): WechatThreadId {
    const parts = threadId.split(':');
    if (parts.length < 3 || parts[0] !== 'wechat') {
      return { id: threadId, type: 'single' };
    }
    return { id: parts.slice(2).join(':'), type: parts[1] as WechatThreadId['type'] };
  }

  channelIdFromThreadId(threadId: string): string {
    return threadId;
  }

  isDM(threadId: string): boolean {
    const { type } = this.decodeThreadId(threadId);
    return type === 'single';
  }

  // ------------------------------------------------------------------
  // Format rendering
  // ------------------------------------------------------------------

  renderFormatted(content: FormattedContent): string {
    return this.formatConverter.fromAst(content);
  }

  // ------------------------------------------------------------------
  // Context token management (public for platform client use)
  // ------------------------------------------------------------------

  getContextToken(threadId: string): string | undefined {
    return this.contextTokens.get(threadId);
  }

  setContextToken(threadId: string, token: string): void {
    this.contextTokens.set(threadId, token);
  }
}

/**
 * Factory function to create a WechatAdapter.
 */
export function createWechatAdapter(
  config: WechatAdapterConfig & { userName?: string },
): WechatAdapter {
  return new WechatAdapter(config);
}
