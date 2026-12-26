/** An Agent adding or removing its own reaction on a message of its current conversation. */
export interface ChannelReactParams {
  emoji: string;
  messageId: string;
  /** The Thread `readMessages({ threadId })` returned the message from. */
  threadId?: string;
}

export interface ChannelReacted {
  added: boolean;
  emoji: string;
  messageId: string;
}
