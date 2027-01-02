import type { MockInstance } from 'vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createWechatAdapter, downloadMediaFromRawMessage, WechatAdapter } from './adapter';
import { WechatApiClient, WechatUploadMediaType } from './api';
import type { WechatRawMessage } from './types';
import { MessageItemType, MessageState, MessageType } from './types';
import { deriveWechatWebhookToken } from './webhookAuth';

const { mockDecodeWechatVoice } = vi.hoisted(() => ({ mockDecodeWechatVoice: vi.fn() }));

vi.mock('./voice', () => ({ decodeWechatVoice: mockDecodeWechatVoice }));

// ---- helpers ----

function makeRawMessage(overrides: Partial<WechatRawMessage> = {}): WechatRawMessage {
  return {
    client_id: 'client_1',
    context_token: 'ctx_tok',
    create_time_ms: 1700000000000,
    from_user_id: 'user_abc@im.wechat',
    item_list: [{ text_item: { text: 'hello' }, type: MessageItemType.TEXT }],
    message_id: 42,
    message_state: MessageState.FINISH,
    message_type: MessageType.USER,
    to_user_id: 'bot_id',
    ...overrides,
  };
}

const WEBHOOK_AUTH = `Bearer ${deriveWechatWebhookToken('tok')}`;

function makeRequest(body: unknown, authorization: string | null = WEBHOOK_AUTH): Request {
  return new Request('http://localhost/webhook', {
    body: JSON.stringify(body),
    headers: {
      'Content-Type': 'application/json',
      ...(authorization ? { Authorization: authorization } : {}),
    },
    method: 'POST',
  });
}

// ---- tests ----

describe('WechatAdapter', () => {
  let adapter: WechatAdapter;

  const mockChat = {
    getLogger: vi.fn(() => ({
      debug: vi.fn(),
      error: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
    })),
    getUserName: vi.fn(() => 'TestBot'),
    processMessage: vi.fn(),
  };

  beforeEach(() => {
    vi.resetAllMocks();
    adapter = new WechatAdapter({ botId: 'bot_123', botToken: 'tok' });
    adapter.initialize(mockChat as any);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  // ---------- constructor & initialize ----------

  describe('constructor', () => {
    it('should set botUserId from config', () => {
      expect(adapter.botUserId).toBe('bot_123');
    });

    it('should default userName to "wechat-bot"', () => {
      const a = new WechatAdapter({ botToken: 'tok' });
      // Before initialize, userName comes from config
      expect(a.userName).toBe('wechat-bot');
    });

    it('should use custom userName if provided', () => {
      const a = new WechatAdapter({ botToken: 'tok', userName: 'MyBot' });
      expect(a.userName).toBe('MyBot');
    });
  });

  describe('initialize', () => {
    it('should set userName from chat instance', () => {
      expect(adapter.userName).toBe('TestBot');
    });
  });

  // ---------- thread ID encoding/decoding ----------

  describe('encodeThreadId / decodeThreadId', () => {
    it('should encode thread ID with wechat prefix', () => {
      const encoded = adapter.encodeThreadId({ id: 'user_abc@im.wechat', type: 'single' });
      expect(encoded).toBe('wechat:single:user_abc@im.wechat');
    });

    it('should encode group thread ID', () => {
      const encoded = adapter.encodeThreadId({ id: 'group_1', type: 'group' });
      expect(encoded).toBe('wechat:group:group_1');
    });

    it('should decode valid thread ID', () => {
      const decoded = adapter.decodeThreadId('wechat:single:user_abc@im.wechat');
      expect(decoded).toEqual({ id: 'user_abc@im.wechat', type: 'single' });
    });

    it('should decode thread ID with colons in user ID', () => {
      const decoded = adapter.decodeThreadId('wechat:single:id:with:colons');
      expect(decoded).toEqual({ id: 'id:with:colons', type: 'single' });
    });

    it('should fallback for invalid thread ID', () => {
      const decoded = adapter.decodeThreadId('some-random-id');
      expect(decoded).toEqual({ id: 'some-random-id', type: 'single' });
    });

    it('should round-trip encode/decode', () => {
      const original = { id: 'user_xyz@im.wechat', type: 'single' as const };
      const encoded = adapter.encodeThreadId(original);
      const decoded = adapter.decodeThreadId(encoded);
      expect(decoded).toEqual(original);
    });
  });

  // ---------- isDM ----------

  describe('isDM', () => {
    it('should return true for single type', () => {
      const threadId = adapter.encodeThreadId({ id: 'u', type: 'single' });
      expect(adapter.isDM(threadId)).toBe(true);
    });

    it('should return false for group type', () => {
      const threadId = adapter.encodeThreadId({ id: 'g', type: 'group' });
      expect(adapter.isDM(threadId)).toBe(false);
    });
  });

  // ---------- channelIdFromThreadId ----------

  describe('channelIdFromThreadId', () => {
    it('should return threadId as-is', () => {
      expect(adapter.channelIdFromThreadId('wechat:single:u')).toBe('wechat:single:u');
    });
  });

  // ---------- handleWebhook ----------

  describe('handleWebhook', () => {
    it('should return 400 for invalid JSON', async () => {
      const req = new Request('http://localhost/webhook', {
        body: 'not json',
        headers: { Authorization: WEBHOOK_AUTH },
        method: 'POST',
      });

      const res = await adapter.handleWebhook(req);
      expect(res.status).toBe(400);
    });

    it('should reject requests without authorization', async () => {
      const res = await adapter.handleWebhook(makeRequest(makeRawMessage(), null));
      expect(res.status).toBe(401);
      expect(mockChat.processMessage).not.toHaveBeenCalled();
    });

    it('should reject requests with a wrong token', async () => {
      const res = await adapter.handleWebhook(
        makeRequest(makeRawMessage(), `Bearer ${deriveWechatWebhookToken('other')}`),
      );
      expect(res.status).toBe(401);
      expect(mockChat.processMessage).not.toHaveBeenCalled();
    });

    it('should accept an explicitly configured webhook token', async () => {
      const a = new WechatAdapter({ botToken: 'tok', webhookToken: 'explicit' });
      await a.initialize(mockChat as any);
      const res = await a.handleWebhook(makeRequest(makeRawMessage(), 'Bearer explicit'));
      expect(res.status).toBe(200);
      expect(mockChat.processMessage).toHaveBeenCalledTimes(1);

      const derived = await a.handleWebhook(makeRequest(makeRawMessage()));
      expect(derived.status).toBe(401);
    });

    it('should skip bot messages', async () => {
      const msg = makeRawMessage({ message_type: MessageType.BOT });
      const res = await adapter.handleWebhook(makeRequest(msg));

      expect(res.status).toBe(200);
      expect(mockChat.processMessage).not.toHaveBeenCalled();
    });

    it('should skip non-finished messages', async () => {
      const msg = makeRawMessage({ message_state: MessageState.GENERATING });
      const res = await adapter.handleWebhook(makeRequest(msg));

      expect(res.status).toBe(200);
      expect(mockChat.processMessage).not.toHaveBeenCalled();
    });

    it('should skip empty text messages', async () => {
      const msg = makeRawMessage({
        item_list: [{ text_item: { text: '  ' }, type: MessageItemType.TEXT }],
      });
      const res = await adapter.handleWebhook(makeRequest(msg));

      expect(res.status).toBe(200);
      expect(mockChat.processMessage).not.toHaveBeenCalled();
    });

    it('should process valid user message', async () => {
      const msg = makeRawMessage();
      const res = await adapter.handleWebhook(makeRequest(msg));

      expect(res.status).toBe(200);
      expect(mockChat.processMessage).toHaveBeenCalledTimes(1);
      expect(mockChat.processMessage).toHaveBeenCalledWith(
        adapter,
        'wechat:single:user_abc@im.wechat',
        expect.any(Function),
        undefined,
      );
    });

    it('should cache context token from message', async () => {
      const msg = makeRawMessage({ context_token: 'new_ctx' });
      await adapter.handleWebhook(makeRequest(msg));

      const threadId = adapter.encodeThreadId({ id: msg.from_user_id, type: 'single' });
      expect(adapter.getContextToken(threadId)).toBe('new_ctx');
    });
  });

  // ---------- parseMessage ----------

  describe('parseMessage', () => {
    it('should parse text message', () => {
      const raw = makeRawMessage();
      const message = adapter.parseMessage(raw);

      expect(message.text).toBe('hello');
      expect(message.id).toBe('42');
      expect(message.author.userId).toBe('user_abc@im.wechat');
      expect(message.author.isBot).toBe(false);
    });

    it('should parse bot message', () => {
      const raw = makeRawMessage({ message_type: MessageType.BOT });
      const message = adapter.parseMessage(raw);

      expect(message.author.isBot).toBe(true);
    });

    it('should extract image placeholder text (parseMessage is sync, no CDN download)', () => {
      const raw = makeRawMessage({
        item_list: [
          {
            image_item: {
              media: { aes_key: 'ABEiM0RVZneImaq7zN3u/w==', encrypt_query_param: 'AAFFtest' },
            },
            type: MessageItemType.IMAGE,
          },
        ],
      });
      const message = adapter.parseMessage(raw);
      expect(message.text).toBe('');
      // parseMessage is sync — CDN download only happens in parseRawEvent
      expect(message.attachments).toEqual([]);
    });

    it('should extract voice text or placeholder', () => {
      const raw = makeRawMessage({
        item_list: [
          {
            type: MessageItemType.VOICE,
            voice_item: {
              media: { aes_key: '', encrypt_query_param: '' },
              text: 'transcribed text',
            },
          },
        ],
      });
      const message = adapter.parseMessage(raw);
      expect(message.text).toBe('transcribed text');
    });

    it('should extract file name', () => {
      const raw = makeRawMessage({
        item_list: [
          {
            file_item: { file_name: 'doc.pdf', media: { aes_key: '', encrypt_query_param: '' } },
            type: MessageItemType.FILE,
          },
        ],
      });
      const message = adapter.parseMessage(raw);
      expect(message.text).toBe('[file: doc.pdf]');
    });

    it('should extract video placeholder', () => {
      const raw = makeRawMessage({
        item_list: [
          {
            type: MessageItemType.VIDEO,
            video_item: { media: { aes_key: '', encrypt_query_param: '' } },
          },
        ],
      });
      const message = adapter.parseMessage(raw);
      expect(message.text).toBe('');
    });

    it('should join multiple items with newline', () => {
      const raw = makeRawMessage({
        item_list: [
          { text_item: { text: 'line1' }, type: MessageItemType.TEXT },
          { text_item: { text: 'line2' }, type: MessageItemType.TEXT },
        ],
      });
      const message = adapter.parseMessage(raw);
      expect(message.text).toBe('line1\nline2');
    });

    // -------------------- parseRawEvent (webhook path) --------------------
    //
    // The inbound parse path is metadata-only — it does NOT call the WeChat
    // CDN. Eager downloading was removed because the chat-sdk's
    // `Message.toJSON` strips `att.buffer` whenever the message is enqueued,
    // making any pre-downloaded buffer pure waste. Server-side
    // `WechatGatewayClient.extractFiles` is now the sole download path; it
    // walks `message.raw.item_list` on demand via the standalone
    // `downloadMediaFromRawMessage` helper (separately tested below).

    it('should produce metadata-only image attachment without calling CDN', async () => {
      const downloadSpy = vi.spyOn((adapter as any).api, 'downloadCdnMedia');

      const raw = makeRawMessage({
        item_list: [
          {
            image_item: {
              aeskey: '00112233445566778899aabbccddeeff',
              media: { aes_key: 'ABEiM0RVZneImaq7zN3u/w==', encrypt_query_param: 'AAFFtest' },
            },
            type: MessageItemType.IMAGE,
          },
        ],
      });

      await adapter.handleWebhook(makeRequest(raw));

      const factory = vi.mocked(mockChat.processMessage).mock.calls[0]?.[2];
      const message = await factory?.();

      expect(downloadSpy).not.toHaveBeenCalled();
      expect(message?.attachments).toEqual([
        {
          mimeType: 'image/jpeg',
          name: 'image.jpg',
          type: 'image',
          url: '',
        },
      ]);
      expect(message?.text).toBe('');
      // raw is preserved so server-side extractFiles can re-fetch from file_id.
      expect(message?.raw).toBeDefined();
    });

    it('should produce metadata-only file attachment with inferred mimeType + size', async () => {
      const downloadSpy = vi.spyOn((adapter as any).api, 'downloadCdnMedia');

      const raw = makeRawMessage({
        item_list: [
          {
            file_item: {
              file_name: 'report.pdf',
              len: '4',
              media: { aes_key: 'ABEiM0RVZneImaq7zN3u/w==', encrypt_query_param: 'AAFFtest' },
            },
            type: MessageItemType.FILE,
          },
        ],
      });

      await adapter.handleWebhook(makeRequest(raw));

      const factory = vi.mocked(mockChat.processMessage).mock.calls[0]?.[2];
      const message = await factory?.();

      expect(downloadSpy).not.toHaveBeenCalled();
      expect(message?.attachments).toEqual([
        {
          mimeType: 'application/pdf',
          name: 'report.pdf',
          size: 4,
          type: 'file',
          url: '',
        },
      ]);
    });

    it('should infer MIME type for xlsx files (metadata-only)', async () => {
      const raw = makeRawMessage({
        item_list: [
          {
            file_item: {
              file_name: 'data.xlsx',
              media: { aes_key: 'ABEiM0RVZneImaq7zN3u/w==', encrypt_query_param: 'AAFFtest' },
            },
            type: MessageItemType.FILE,
          },
        ],
      });

      await adapter.handleWebhook(makeRequest(raw));

      const factory = vi.mocked(mockChat.processMessage).mock.calls[0]?.[2];
      const message = await factory?.();

      expect(message?.attachments?.[0]?.mimeType).toBe(
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      );
    });

    it('should fall back to application/octet-stream for unknown file extensions', async () => {
      const raw = makeRawMessage({
        item_list: [
          {
            file_item: {
              file_name: 'data.xyz123',
              media: { aes_key: 'ABEiM0RVZneImaq7zN3u/w==', encrypt_query_param: 'AAFFtest' },
            },
            type: MessageItemType.FILE,
          },
        ],
      });

      await adapter.handleWebhook(makeRequest(raw));

      const factory = vi.mocked(mockChat.processMessage).mock.calls[0]?.[2];
      const message = await factory?.();

      expect(message?.attachments?.[0]?.mimeType).toBe('application/octet-stream');
    });

    it('should produce metadata-only video attachment with size', async () => {
      const downloadSpy = vi.spyOn((adapter as any).api, 'downloadCdnMedia');

      const raw = makeRawMessage({
        item_list: [
          {
            type: MessageItemType.VIDEO,
            video_item: {
              media: { aes_key: 'k', encrypt_query_param: 'q' },
              video_size: '12345',
            },
          },
        ],
      });

      await adapter.handleWebhook(makeRequest(raw));

      const factory = vi.mocked(mockChat.processMessage).mock.calls[0]?.[2];
      const message = await factory?.();

      expect(downloadSpy).not.toHaveBeenCalled();
      expect(message?.attachments).toEqual([
        { mimeType: 'video/mp4', size: 12_345, type: 'video', url: '' },
      ]);
    });

    it('should produce metadata-only audio attachment for voice items', async () => {
      const downloadSpy = vi.spyOn((adapter as any).api, 'downloadCdnMedia');

      const raw = makeRawMessage({
        item_list: [
          {
            type: MessageItemType.VOICE,
            voice_item: { media: { aes_key: 'k', encrypt_query_param: 'q' } },
          },
        ],
      });

      await adapter.handleWebhook(makeRequest(raw));

      const factory = vi.mocked(mockChat.processMessage).mock.calls[0]?.[2];
      const message = await factory?.();

      expect(downloadSpy).not.toHaveBeenCalled();
      expect(message?.attachments).toEqual([
        { mimeType: 'audio/wav', name: 'voice.wav', type: 'audio', url: '' },
      ]);
    });

    it('should send only the text when WeChat transcribed the voice', async () => {
      const raw = makeRawMessage({
        item_list: [
          {
            type: MessageItemType.VOICE,
            voice_item: {
              media: { aes_key: 'k', encrypt_query_param: 'q' },
              text: 'transcribed',
            },
          },
        ],
      });

      await adapter.handleWebhook(makeRequest(raw));

      const factory = vi.mocked(mockChat.processMessage).mock.calls[0]?.[2];
      const message = await factory?.();

      expect(message?.attachments).toEqual([]);
      expect(message?.text).toBe('transcribed');
    });
  });

  // ---------- context token management ----------

  describe('context token management', () => {
    it('should get and set context tokens', () => {
      adapter.setContextToken('thread_1', 'token_a');
      expect(adapter.getContextToken('thread_1')).toBe('token_a');
    });

    it('should return undefined for unknown thread', () => {
      expect(adapter.getContextToken('unknown')).toBeUndefined();
    });
  });

  // ---------- fetchThread ----------

  describe('fetchThread', () => {
    it('should return thread info for single chat', async () => {
      const threadId = adapter.encodeThreadId({ id: 'user_1', type: 'single' });
      const info = await adapter.fetchThread(threadId);

      expect(info.id).toBe(threadId);
      expect(info.isDM).toBe(true);
      expect(info.metadata).toEqual({ id: 'user_1', type: 'single' });
    });

    it('should return thread info for group chat', async () => {
      const threadId = adapter.encodeThreadId({ id: 'group_1', type: 'group' });
      const info = await adapter.fetchThread(threadId);

      expect(info.isDM).toBe(false);
    });
  });

  // ---------- fetchMessages ----------

  describe('fetchMessages', () => {
    it('should return empty result', async () => {
      const result = await adapter.fetchMessages('any');
      expect(result).toEqual({ messages: [], nextCursor: undefined });
    });
  });

  // ---------- no-op methods ----------

  describe('no-op methods', () => {
    it('addReaction should resolve', async () => {
      await expect(adapter.addReaction('t', 'm', 'emoji')).resolves.toBeUndefined();
    });

    it('removeReaction should resolve', async () => {
      await expect(adapter.removeReaction('t', 'm', 'emoji')).resolves.toBeUndefined();
    });

    it('startTyping should resolve', async () => {
      await expect(adapter.startTyping('t')).resolves.toBeUndefined();
    });
  });

  // ---------- postMessage (outbound text + attachments) ----------

  describe('postMessage', () => {
    const threadId = 'wechat:single:user_x@im.wechat';
    let sendMessageSpy: MockInstance<WechatApiClient['sendMessage']>;
    let sendItemSpy: MockInstance<WechatApiClient['sendItem']>;
    let uploadSpy: MockInstance<WechatApiClient['uploadCdnMedia']>;

    beforeEach(() => {
      adapter.setContextToken(threadId, 'ctx_tok');
      sendMessageSpy = vi
        .spyOn((adapter as any).api, 'sendMessage')
        .mockResolvedValue({ ret: 0 }) as MockInstance<WechatApiClient['sendMessage']>;
      sendItemSpy = vi
        .spyOn((adapter as any).api, 'sendItem')
        .mockResolvedValue({ ret: 0 }) as MockInstance<WechatApiClient['sendItem']>;
      uploadSpy = vi.spyOn((adapter as any).api, 'uploadCdnMedia').mockResolvedValue({
        aesKey: 'AES_B64',
        cipherSize: 64,
        encryptQueryParam: 'ENC_QP',
        rawSize: 50,
      }) as MockInstance<WechatApiClient['uploadCdnMedia']>;
    });

    it('sends pure text via sendMessage and never touches the media path', async () => {
      const raw = await adapter.postMessage(threadId, 'hello world');

      expect(sendMessageSpy).toHaveBeenCalledWith('user_x@im.wechat', 'hello world', 'ctx_tok');
      expect(uploadSpy).not.toHaveBeenCalled();
      expect(sendItemSpy).not.toHaveBeenCalled();
      expect(raw.raw.item_list).toHaveLength(1);
      expect(raw.raw.item_list[0].type).toBe(MessageItemType.TEXT);
    });

    it('reports each outbound text request before Chat SDK messages are sent', async () => {
      const onBeforeSendMessage = vi.fn();
      const trackedAdapter = new WechatAdapter({
        botId: 'bot_123',
        botToken: 'tok',
        onBeforeSendMessage,
      });
      await trackedAdapter.initialize(mockChat as any);
      trackedAdapter.setContextToken(threadId, 'ctx_tok');
      const trackedSendMessage = vi
        .spyOn((trackedAdapter as any).api, 'sendMessage')
        .mockResolvedValue({ ret: 0 });

      await trackedAdapter.postMessage(threadId, 'a'.repeat(4500));

      expect(onBeforeSendMessage).toHaveBeenCalledWith({
        count: 3,
        toUserId: 'user_x@im.wechat',
      });
      expect(onBeforeSendMessage.mock.invocationCallOrder[0]).toBeLessThan(
        trackedSendMessage.mock.invocationCallOrder[0],
      );
    });

    it('uploads and sends an image attachment as a separate IMAGE item', async () => {
      const bytes = Buffer.from('pretend image bytes');

      await adapter.postMessage(threadId, {
        attachments: [
          { data: bytes, mimeType: 'image/png', name: 'pic.png', type: 'image', url: '' },
        ],
        markdown: 'check this out',
      });

      // Text should be sent first via sendMessage, image as a separate sendItem.
      expect(sendMessageSpy).toHaveBeenCalledTimes(1);
      expect(uploadSpy).toHaveBeenCalledWith(
        'user_x@im.wechat',
        WechatUploadMediaType.IMAGE,
        bytes,
      );
      expect(sendItemSpy).toHaveBeenCalledTimes(1);

      const [, item, contextToken] = sendItemSpy.mock.calls[0];
      expect(contextToken).toBe('ctx_tok');
      expect(item.type).toBe(MessageItemType.IMAGE);
      expect(item.image_item?.media).toEqual({
        aes_key: 'AES_B64',
        encrypt_query_param: 'ENC_QP',
        encrypt_type: 1,
      });
    });

    it('routes a file attachment to a FILE item carrying file_name + len', async () => {
      const bytes = Buffer.from('pdf bytes here');

      await adapter.postMessage(threadId, {
        attachments: [
          { data: bytes, mimeType: 'application/pdf', name: 'report.pdf', type: 'file', url: '' },
        ],
        raw: '',
      });

      expect(uploadSpy).toHaveBeenCalledWith('user_x@im.wechat', WechatUploadMediaType.FILE, bytes);
      expect(sendMessageSpy).not.toHaveBeenCalled(); // empty raw text → skip
      const [, item] = sendItemSpy.mock.calls[0];
      expect(item.type).toBe(MessageItemType.FILE);
      expect(item.file_item?.file_name).toBe('report.pdf');
      expect(item.file_item?.len).toBe(String(bytes.length));
    });

    it('falls back to attachment.url when data is absent', async () => {
      const remoteBytes = Buffer.from([1, 2, 3, 4, 5]);
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValueOnce(new Response(new Uint8Array(remoteBytes), { status: 200 })),
      );

      await adapter.postMessage(threadId, {
        attachments: [
          {
            mimeType: 'image/jpeg',
            name: 'photo.jpg',
            type: 'image',
            url: 'https://cdn.example/photo.jpg',
          },
        ],
        raw: '',
      });

      expect(uploadSpy).toHaveBeenCalledTimes(1);
      const uploadedBytes = uploadSpy.mock.calls[0][2];
      expect(Buffer.from(uploadedBytes).equals(remoteBytes)).toBe(true);
    });

    it('normalizes a fetchData() result that resolves to an ArrayBuffer', async () => {
      const bytes = Buffer.from([9, 8, 7, 6]);
      const arrayBuffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);

      // chat 4.38.x types `fetchData` as `() => Promise<Buffer>`; 4.39 widens it to
      // `Buffer | ArrayBuffer`. The adapter normalizes both at runtime, so keep
      // exercising the ArrayBuffer path whichever version the range resolves to.
      const fetchData = (async () => arrayBuffer) as unknown as () => Promise<Buffer>;

      await adapter.postMessage(threadId, {
        attachments: [
          {
            fetchData,
            mimeType: 'image/png',
            name: 'lazy.png',
            type: 'image',
            url: '',
          },
        ],
        raw: '',
      });

      expect(uploadSpy).toHaveBeenCalledTimes(1);
      const uploadedBytes = uploadSpy.mock.calls[0][2];
      expect(Buffer.isBuffer(uploadedBytes)).toBe(true);
      expect(Buffer.from(uploadedBytes).equals(bytes)).toBe(true);
    });

    it('promotes a FileUpload (no type field) to FILE based on mimeType', async () => {
      const bytes = Buffer.from('arbitrary bytes');

      await adapter.postMessage(threadId, {
        files: [{ data: bytes, filename: 'notes.md', mimeType: 'text/markdown' }],
        raw: '',
      });

      expect(uploadSpy).toHaveBeenCalledWith('user_x@im.wechat', WechatUploadMediaType.FILE, bytes);
      const [, item] = sendItemSpy.mock.calls[0];
      expect(item.type).toBe(MessageItemType.FILE);
      expect(item.file_item?.file_name).toBe('notes.md');
    });

    it('keeps sending other attachments when one upload fails', async () => {
      uploadSpy.mockRejectedValueOnce(new Error('CDN exploded')).mockResolvedValueOnce({
        aesKey: 'AES_B64',
        cipherSize: 16,
        encryptQueryParam: 'ENC_OK',
        rawSize: 4,
      });

      await adapter.postMessage(threadId, {
        attachments: [
          { data: Buffer.from('first'), name: 'a.png', type: 'image', url: '' },
          { data: Buffer.from('ok'), name: 'b.png', type: 'image', url: '' },
        ],
        raw: '',
      });

      expect(uploadSpy).toHaveBeenCalledTimes(2);
      expect(sendItemSpy).toHaveBeenCalledTimes(1); // second one succeeded
    });
  });
});

// ---------- createWechatAdapter factory ----------

describe('createWechatAdapter', () => {
  it('should return a WechatAdapter instance', () => {
    const adapter = createWechatAdapter({ botToken: 'tok' });
    expect(adapter).toBeInstanceOf(WechatAdapter);
    expect(adapter.name).toBe('wechat');
  });
});

// ---------- downloadMediaFromRawMessage (the on-demand download path) ----------
//
// This is the helper called by server-side `WechatGatewayClient.extractFiles`
// to materialize media after a chat-sdk Redis round-trip has stripped any
// in-memory buffers. It walks `msg.item_list` and downloads each media item
// via the `WechatApiClient.downloadCdnMedia` method, returning attachments
// with `buffer` populated.

describe('downloadMediaFromRawMessage', () => {
  let api: WechatApiClient;
  let downloadSpy: MockInstance<WechatApiClient['downloadCdnMedia']>;

  beforeEach(() => {
    api = new WechatApiClient('tok', 'bot_123');
    downloadSpy = vi.spyOn(api, 'downloadCdnMedia') as MockInstance<
      WechatApiClient['downloadCdnMedia']
    >;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('downloads an image via CDN main media', async () => {
    const imageBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
    downloadSpy.mockResolvedValueOnce(imageBytes);

    const result = await downloadMediaFromRawMessage(
      api,
      makeRawMessage({
        item_list: [
          {
            image_item: {
              aeskey: '00112233445566778899aabbccddeeff',
              media: { aes_key: 'k', encrypt_query_param: 'q' },
            },
            type: MessageItemType.IMAGE,
          },
        ],
      }),
    );

    expect(downloadSpy).toHaveBeenCalledTimes(1);
    expect(result).toEqual([
      {
        buffer: imageBytes,
        mimeType: 'image/jpeg',
        name: 'image.jpg',
        type: 'image',
        url: '',
      },
    ]);
  });

  it('falls back to CDN thumbnail when main media download fails', async () => {
    const thumbBytes = Buffer.from([0x47, 0x49, 0x46, 0x38]);
    downloadSpy
      .mockRejectedValueOnce(new Error('main CDN failed'))
      .mockResolvedValueOnce(thumbBytes);

    const result = await downloadMediaFromRawMessage(
      api,
      makeRawMessage({
        item_list: [
          {
            image_item: {
              aeskey: 'aeskey',
              media: { aes_key: 'k', encrypt_query_param: 'main' },
              thumb_media: { aes_key: 'k', encrypt_query_param: 'thumb' },
            },
            type: MessageItemType.IMAGE,
          },
        ],
      }),
    );

    expect(downloadSpy).toHaveBeenCalledTimes(2);
    expect((result?.[0] as any)?.buffer).toEqual(thumbBytes);
  });

  it('downloads a file with inferred mimeType + size', async () => {
    const pdfBytes = Buffer.from([0x25, 0x50, 0x44, 0x46]);
    downloadSpy.mockResolvedValueOnce(pdfBytes);

    const result = await downloadMediaFromRawMessage(
      api,
      makeRawMessage({
        item_list: [
          {
            file_item: {
              file_name: 'doc.pdf',
              len: '4',
              media: { aes_key: 'k', encrypt_query_param: 'q' },
            },
            type: MessageItemType.FILE,
          },
        ],
      }),
    );

    expect(result).toEqual([
      {
        buffer: pdfBytes,
        mimeType: 'application/pdf',
        name: 'doc.pdf',
        size: 4,
        type: 'file',
        url: '',
      },
    ]);
  });

  it('downloads a video', async () => {
    const videoBytes = Buffer.from([0x00, 0x00, 0x00, 0x18]);
    downloadSpy.mockResolvedValueOnce(videoBytes);

    const result = await downloadMediaFromRawMessage(
      api,
      makeRawMessage({
        item_list: [
          {
            type: MessageItemType.VIDEO,
            video_item: {
              media: { aes_key: 'k', encrypt_query_param: 'q' },
              video_size: '24',
            },
          },
        ],
      }),
    );

    expect(result).toEqual([
      { buffer: videoBytes, mimeType: 'video/mp4', size: 24, type: 'video', url: '' },
    ]);
  });

  it('downloads voice and decodes SILK into a playable WAV', async () => {
    const silkBytes = Buffer.from([0x02, ...Buffer.from('#!SILK_V3'), 0x01]);
    const wavBytes = Buffer.from('RIFF....WAVE');
    downloadSpy.mockResolvedValueOnce(silkBytes);
    mockDecodeWechatVoice.mockResolvedValueOnce({
      buffer: wavBytes,
      durationMs: 1200,
      mimeType: 'audio/wav',
      name: 'voice.wav',
    });

    const voiceItem = {
      encode_type: 6,
      media: { aes_key: 'k', encrypt_query_param: 'q' },
      sample_rate: 24_000,
    };
    const result = await downloadMediaFromRawMessage(
      api,
      makeRawMessage({ item_list: [{ type: MessageItemType.VOICE, voice_item: voiceItem }] }),
    );

    expect(mockDecodeWechatVoice).toHaveBeenCalledWith(silkBytes, voiceItem, expect.any(Function));
    expect(result).toEqual([
      {
        buffer: wavBytes,
        mimeType: 'audio/wav',
        name: 'voice.wav',
        size: wavBytes.length,
        type: 'audio',
        url: '',
      },
    ]);
  });

  it('does not download a voice that WeChat transcribed', async () => {
    const media = { aes_key: 'k', encrypt_query_param: 'q' };
    const imageBytes = Buffer.from([0xff, 0xd8]);
    downloadSpy.mockResolvedValueOnce(imageBytes);

    const result = await downloadMediaFromRawMessage(
      api,
      makeRawMessage({
        item_list: [
          { type: MessageItemType.VOICE, voice_item: { media, text: 'transcribed' } },
          { image_item: { media }, type: MessageItemType.IMAGE },
        ],
      }),
    );

    expect(downloadSpy).toHaveBeenCalledTimes(1);
    expect(mockDecodeWechatVoice).not.toHaveBeenCalled();
    expect(result.map(({ type }) => type)).toEqual(['image']);
  });

  it('downloads a voice whose transcript is blank', async () => {
    const wav = Buffer.from('RIFF');
    downloadSpy.mockResolvedValueOnce(Buffer.from([0x02]));
    mockDecodeWechatVoice.mockResolvedValueOnce({
      buffer: wav,
      mimeType: 'audio/wav',
      name: 'voice.wav',
    });

    const result = await downloadMediaFromRawMessage(
      api,
      makeRawMessage({
        item_list: [
          {
            type: MessageItemType.VOICE,
            voice_item: { media: { aes_key: 'k', encrypt_query_param: 'q' }, text: ' ' },
          },
        ],
      }),
    );

    expect(result).toHaveLength(1);
  });

  it('keeps raw bytes when voice decoding falls back', async () => {
    const rawBytes = Buffer.from([0x46]);
    downloadSpy.mockResolvedValueOnce(rawBytes);
    mockDecodeWechatVoice.mockResolvedValueOnce({
      buffer: rawBytes,
      mimeType: 'audio/silk',
      name: 'voice.silk',
    });

    const result = await downloadMediaFromRawMessage(
      api,
      makeRawMessage({
        item_list: [
          {
            type: MessageItemType.VOICE,
            voice_item: { media: { aes_key: 'k', encrypt_query_param: 'q' } },
          },
        ],
      }),
    );

    expect(result).toEqual([
      {
        buffer: rawBytes,
        mimeType: 'audio/silk',
        name: 'voice.silk',
        size: 1,
        type: 'audio',
        url: '',
      },
    ]);
  });

  it('returns empty array when CDN media is missing on every item', async () => {
    const result = await downloadMediaFromRawMessage(
      api,
      makeRawMessage({
        item_list: [
          { image_item: {}, type: MessageItemType.IMAGE },
          { type: MessageItemType.VIDEO, video_item: {} },
        ],
      }),
    );
    expect(downloadSpy).not.toHaveBeenCalled();
    expect(result).toEqual([]);
  });

  it('skips a single failing item without dropping the others', async () => {
    const goodBytes = Buffer.from([0xff, 0xd8]);
    downloadSpy.mockRejectedValueOnce(new Error('first failed')).mockResolvedValueOnce(goodBytes);

    const result = await downloadMediaFromRawMessage(
      api,
      makeRawMessage({
        item_list: [
          {
            type: MessageItemType.VOICE,
            voice_item: { media: { aes_key: 'k', encrypt_query_param: 'bad' } },
          },
          {
            file_item: {
              file_name: 'good.bin',
              media: { aes_key: 'k', encrypt_query_param: 'good' },
            },
            type: MessageItemType.FILE,
          },
        ],
      }),
    );

    expect(downloadSpy).toHaveBeenCalledTimes(2);
    expect(result).toEqual([
      {
        buffer: goodBytes,
        mimeType: 'application/octet-stream',
        name: 'good.bin',
        size: undefined,
        type: 'file',
        url: '',
      },
    ]);
  });

  it('forwards warnings to the optional logger', async () => {
    downloadSpy.mockRejectedValue(new Error('boom'));
    const warn = vi.fn();

    await downloadMediaFromRawMessage(
      api,
      makeRawMessage({
        item_list: [
          {
            image_item: { media: { aes_key: 'k', encrypt_query_param: 'q' } },
            type: MessageItemType.IMAGE,
          },
        ],
      }),
      { warn },
    );

    expect(warn).toHaveBeenCalled();
  });
});
