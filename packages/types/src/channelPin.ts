import type { ChannelMemberActorType } from './channel';

/** Maximum pinned messages allowed on a Channel's main timeline. */
export const CHANNEL_PIN_LIMIT = 5;

export interface ChannelPinnedThumbnail {
  fileType: string;
  thumbhash?: string | null;
  url: string;
  /** Server-only reference for authenticated delivery, removed when resolving the URL. */
  visitorFileId?: string;
}

export interface ChannelPinnedMessage {
  attachmentCount: number;
  author: {
    avatar: string | null;
    id: string | null;
    name: string | null;
    type: ChannelMemberActorType;
  };
  /** Bounded message excerpt; attachments still preserve any accompanying caption. */
  content: string;
  createdAt: Date;
  messageId: string;
  pinnedAt: Date;
  pinnedBy: {
    avatar: string | null;
    id: string;
    name: string | null;
    type: ChannelMemberActorType;
  } | null;
  sequence: number;
  thumbnail?: ChannelPinnedThumbnail | null;
}

/** Pinned message projection passed into `buildChannelPrompt`. */
export interface ChannelPromptPinnedMessage {
  author: {
    name: string | null;
    type: ChannelMemberActorType;
  };
  content: string;
  messageId: string;
  pinnedBy?: {
    name: string | null;
    type: ChannelMemberActorType;
  } | null;
  sequence: number;
}

/** Agent tool input for pinning (or atomically replacing) a main-timeline message. */
export interface ChannelPinParams {
  messageId: string;
  /** Optional existing pinned message ID to unpin atomically in the same transaction. */
  replaceMessageId?: string;
}

/** Agent tool input for unpinning a main-timeline message. */
export interface ChannelUnpinParams {
  messageId: string;
}

export interface ChannelPinnedResult {
  currentPins?: Array<{
    author: string | null;
    content: string;
    messageId: string;
    sequence: number;
  }>;
  limit?: number;
  messageId: string;
  ok: boolean;
  pinnedCount?: number;
  reason?: 'PIN_LIMIT_REACHED';
  replacedMessageId?: string | null;
}

export interface ChannelUnpinnedResult {
  messageId: string;
  ok: boolean;
  pinnedCount: number;
  removed: boolean;
}
