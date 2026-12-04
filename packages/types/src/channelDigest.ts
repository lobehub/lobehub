import type { ChannelMessageMetadata } from './channel';

/** The messages one entry of a digest was written from, as the reader's client links them. */
export interface ChannelDigestSource {
  /** Channel member ids of the people and Agents behind the entry, most relevant first. */
  memberIds: string[];
  messageId: string;
  /** Thread of `messageId`; absent on the main timeline. */
  threadId?: string;
}

/** Something in the unread messages that concerns the reader. */
export interface ChannelDigestItem extends ChannelDigestSource {
  detail: string;
  /** One of its messages @mentions the reader. */
  mentioned: boolean;
  title: string;
  /** It waits for the reader's decision or answer. */
  waiting: boolean;
}

/** Something else people talked about. */
export interface ChannelDigestTopic extends ChannelDigestSource {
  detail: string;
  title: string;
}

/**
 * `metadata.digest` of a `digest` message: what its author missed in the Channel, written for them
 * alone. Nobody else, Agents included, ever reads the message.
 */
export interface ChannelDigest {
  items: ChannelDigestItem[];
  topics: ChannelDigestTopic[];
}

export const channelMessageDigest = (
  metadata: ChannelMessageMetadata | null | undefined,
): ChannelDigest | undefined => {
  const digest = metadata?.digest as Partial<ChannelDigest> | undefined;
  return Array.isArray(digest?.items) && Array.isArray(digest.topics)
    ? (digest as ChannelDigest)
    : undefined;
};
