// ---- Adapter config ----

export interface DingTalkAdapterConfig {
  /** Client ID (formerly AppKey) of the internal app */
  clientId: string;
  /** Client Secret (formerly AppSecret) of the internal app */
  clientSecret: string;
  /**
   * Robot code used by the robot send APIs. For an internal-app robot it is the
   * same value as the Client ID, which is the default.
   */
  robotCode?: string;
}

/**
 * Thread identity.
 *
 * - `single`: one-on-one chat, `id` is the sender's `senderStaffId` (the
 *   recipient used by `oToMessages/batchSend`).
 * - `group`: group chat, `id` is the `openConversationId` (callback
 *   `conversationId`, the target used by `groupMessages/send`).
 */
export interface DingTalkThreadId {
  id: string;
  type: 'single' | 'group';
}

// ---- Stream mode (WebSocket) ----

export const DINGTALK_STREAM_TOPICS = {
  /** Robot message callback */
  BOT_MESSAGE: '/v1.0/im/bot/messages/get',
  /** Interactive card callback: a member clicked a button / submitted a form on a card */
  CARD_CALLBACK: '/v1.0/card/instances/callback',
  /** System: graceful close, server drops TCP ~10s later */
  DISCONNECT: 'disconnect',
  /** System: health check, echo `opaque` back */
  PING: 'ping',
} as const;

export const DINGTALK_STREAM_FRAME_TYPES = {
  CALLBACK: 'CALLBACK',
  EVENT: 'EVENT',
  SYSTEM: 'SYSTEM',
} as const;

export interface DingTalkStreamSubscription {
  topic: string;
  type: 'CALLBACK' | 'EVENT';
}

export interface DingTalkConnectionOpenRequest {
  clientId: string;
  clientSecret: string;
  localIp?: string;
  subscriptions: DingTalkStreamSubscription[];
  ua?: string;
}

export interface DingTalkConnectionOpenResponse {
  /** WebSocket endpoint (wss://...) */
  endpoint: string;
  /** One-shot ticket, valid for 90 seconds */
  ticket: string;
}

export interface DingTalkStreamFrameHeaders {
  [key: string]: string | undefined;
  contentType?: string;
  messageId: string;
  time?: string;
  topic: string;
}

/** A frame pushed by the server over the Stream WebSocket */
export interface DingTalkStreamFrame {
  /** JSON string; shape depends on the topic */
  data: string;
  headers: DingTalkStreamFrameHeaders;
  specVersion?: string;
  type: 'SYSTEM' | 'EVENT' | 'CALLBACK';
}

/** ACK frame sent back by the client */
export interface DingTalkStreamAck {
  code: number;
  /** JSON string */
  data: string;
  headers: { contentType: 'application/json'; messageId: string };
  message: string;
}

// ---- Robot message callback ----

export const DINGTALK_CONVERSATION_TYPE = {
  GROUP: '2',
  SINGLE: '1',
} as const;

export interface DingTalkAtUser {
  dingtalkId: string;
  staffId?: string;
}

export interface DingTalkRichTextItem {
  downloadCode?: string;
  pictureDownloadCode?: string;
  text?: string;
  type?: string;
}

export interface DingTalkMessageContent {
  downloadCode?: string;
  /** audio / video duration */
  duration?: number | string;
  /** file name (msgtype=file) */
  fileName?: string;
  pictureDownloadCode?: string;
  /** speech-to-text result (msgtype=audio) */
  recognition?: string;
  richText?: DingTalkRichTextItem[];
  videoType?: string;
}

export type DingTalkInboundMsgType = 'text' | 'richText' | 'picture' | 'audio' | 'video' | 'file';

/**
 * Robot message callback payload (`data` of the `/v1.0/im/bot/messages/get`
 * frame, or the body of an HTTP-mode callback).
 */
export interface DingTalkRawMessage {
  atUsers?: DingTalkAtUser[];
  chatbotCorpId?: string;
  chatbotUserId?: string;
  content?: DingTalkMessageContent;
  conversationId: string;
  conversationTitle?: string;
  /** '1' = single chat, '2' = group chat */
  conversationType: string;
  createAt?: number;
  isAdmin?: boolean;
  isInAtList?: boolean;
  msgId: string;
  msgtype: string;
  robotCode?: string;
  senderCorpId?: string;
  senderId: string;
  senderNick?: string;
  /** Present for members of the robot's organization */
  senderStaffId?: string;
  sessionWebhook?: string;
  /** Unix ms */
  sessionWebhookExpiredTime?: number;
  text?: { content: string };
}

// ---- Card interaction callback (interactive cards) ----

/** `spaceType` of a card callback: the kind of chat the card was delivered to. */
export const DINGTALK_CARD_SPACE_TYPES = {
  /** Group chat — `spaceId` is the group's `openConversationId` */
  GROUP: 'IM_GROUP',
  /** Robot 1:1 chat — `spaceId` is the member's staffId */
  ROBOT: 'IM_ROBOT',
} as const;

/** `content` of a card callback (a JSON string in the payload) */
export interface DingTalkCardActionContent {
  cardPrivateData?: {
    /** IDs of the interactive components that fired */
    actionIds?: string[];
    /** Parameters configured on the component (回传请求) */
    params?: Record<string, unknown>;
  };
}

/**
 * Card interaction callback — `data` of a `/v1.0/card/instances/callback`
 * Stream frame, or the body of an HTTP-mode card callback.
 *
 * There is no message here: a member clicked a button on an interactive card.
 * `spaceType` + `spaceId` locate the conversation the card lives in.
 */
export interface DingTalkCardCallback {
  /** JSON string of DingTalkCardActionContent */
  content?: string;
  corpId?: string;
  /** JSON string */
  extension?: string;
  /** Card instance id (the `outTrackId` the card was delivered with) */
  outTrackId: string;
  /** IM_GROUP: openConversationId; IM_ROBOT: staffId */
  spaceId: string;
  spaceType: string;
  /** e.g. `actionCallback` */
  type?: string;
  /** staffId of the member who clicked */
  userId: string;
  userIdType?: number;
}

/**
 * Card update carried in the Stream ACK (`{"response": ...}`). Omitted
 * (`response: null`) when there is nothing to update.
 */
export interface DingTalkCardCallbackResponse {
  cardData?: { cardParamMap: Record<string, string> };
  cardUpdateOptions?: { updateCardDataByKey?: boolean; updatePrivateDataByKey?: boolean };
  userPrivateData?: { cardParamMap: Record<string, string> };
}

// ---- OpenAPI ----

export interface DingTalkAccessTokenResponse {
  accessToken: string;
  /** seconds */
  expireIn: number;
}

/** Robot message template keys (`msgKey`) */
export const DINGTALK_MSG_KEYS = {
  IMAGE: 'sampleImageMsg',
  MARKDOWN: 'sampleMarkdown',
  TEXT: 'sampleText',
} as const;

export type DingTalkOutboundMessage =
  | { msgKey: 'sampleText'; msgParam: { content: string } }
  | { msgKey: 'sampleMarkdown'; msgParam: { text: string; title: string } }
  | { msgKey: 'sampleImageMsg'; msgParam: { photoURL: string } };

export interface DingTalkBatchSendResponse {
  flowControlledStaffIdList?: string[];
  invalidStaffIdList?: string[];
  processQueryKey: string;
}

export interface DingTalkGroupSendResponse {
  processQueryKey: string;
}

export interface DingTalkFileDownloadResponse {
  downloadUrl: string;
}

/** Error body of the v1.0 OpenAPI */
export interface DingTalkApiErrorBody {
  code?: string;
  message?: string;
  requestid?: string;
}

/** Response of a sessionWebhook POST */
export interface DingTalkSessionWebhookResponse {
  errcode?: number;
  errmsg?: string;
}
