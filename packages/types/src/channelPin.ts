import type { ChannelMemberActorType } from './channel';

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
