import type { AgentAccountContextItem } from '@lobechat/types';

export const AgentEmailIdentifier = 'lobe-agent-email';

/**
 * The mail tool's surface, in mail terms: mailboxes, messages, threads.
 *
 * The account layer underneath (credentials, routing keys, inbound webhooks,
 * wake rules) stays generic — but this is the only face the model sees, and
 * the only kind a deployment can open today is mail. Naming the tool after the
 * thing it does keeps every API honest: `readThread` has no meaning for a
 * wallet, and pretending otherwise only made the mail half say less.
 */
export const AgentEmailApiName = {
  /** List the mailboxes this agent owns. */
  listMailboxes: 'listMailboxes',
  /** Open a new mailbox for this agent (approval-gated). */
  createMailbox: 'createMailbox',
  /** Read the newest messages (or only the unread ones). */
  readInbox: 'readInbox',
  /** Search an inbox: sender, subject, body text, time window, keyset cursor. */
  searchMessages: 'searchMessages',
  /** One message in full, by id. */
  readMessage: 'readMessage',
  /** Every message of one conversation, oldest first. */
  readThread: 'readThread',
  /** Send a message, or reply within a thread. */
  sendMessage: 'sendMessage',
  /** Block until a message arrives (the verification-code primitive). */
  waitForMessage: 'waitForMessage',
} as const;

export interface ListMailboxesArgs {}

export interface CreateMailboxArgs {
  /** Preferred local part for the new address, when the provider can honour one. */
  prefix?: string;
  /** How the address is labelled in the UI. */
  displayName?: string;
}

export interface ReadInboxArgs {
  /** Only read this mailbox (id or address). Omit to read every mailbox. */
  mailbox?: string;
  /** How many messages, newest first. Defaults to 10, at most 20. */
  limit?: number;
  /** Only unread messages. Defaults to true. */
  unreadOnly?: boolean;
}

export interface SearchMessagesArgs {
  /** Only search this mailbox (id or address). Omit to search every mailbox. */
  mailbox?: string;
  /** Case-insensitive substring of the sender. */
  from?: string;
  /** Case-insensitive substring of the subject. */
  subjectIncludes?: string;
  /** Case-insensitive substring of the subject, sender or preview. */
  query?: string;
  /** Only messages received at or after this ISO timestamp. */
  since?: string;
  /** Only messages received before this ISO timestamp. */
  until?: string;
  /** Only unread messages. Defaults to false. */
  unreadOnly?: boolean;
  /** How many messages per page. Defaults to 10, at most 20. */
  limit?: number;
  /** The `nextCursor` of the previous page: returns what is older than it. */
  cursor?: string;
}

/** What a list or search returns: metadata only, never bodies. */
export interface MailSummary {
  /** Pass to `readMessage`. */
  id: string;
  from: string;
  subject?: string | null;
  preview?: string | null;
  threadKey?: string | null;
  receivedAt: string;
  readAt?: string | null;
  mailbox?: string | null;
}

export interface SearchMessagesResult {
  messages: MailSummary[];
  /** Pass back as `cursor` to read the next (older) page. Absent on the last page. */
  nextCursor?: string;
}

export interface ReadMessageArgs {
  /** The `id` a list or search returned. */
  messageId: string;
}

export interface ReadThreadArgs {
  threadKey: string;
  /** Only read this mailbox. Omit to search every mailbox. */
  mailbox?: string;
  /** How many messages, newest first. Defaults to 20, at most 50. */
  limit?: number;
}

export interface SendMessageArgs {
  /** Which mailbox to send from. Defaults to the agent's first send-capable one. */
  mailbox?: string;
  subject?: string;
  text: string;
  /**
   * The thread being replied to. Replies to their sender run directly;
   * anything else waits for the user to approve it.
   */
  threadKey?: string;
  /** The address to send to. */
  to: string;
}

export interface SendMessageResult {
  providerMessageId: string;
}

export interface WaitForMessageArgs {
  mailbox?: string;
  /** Only match a message from this sender. */
  from?: string;
  /** Only messages that arrived after this ISO timestamp; defaults to the start of this run. */
  since?: string;
  /** Case-insensitive substring the subject must contain. */
  subjectIncludes?: string;
  /** How long to wait, in ms. Clamped to the tool's own budget. */
  timeoutMs?: number;
}

/** One message handed back by a read. */
export interface ReadMessageResult {
  /** Verification codes found in the body (usually a single one). */
  codes: string[];
  from: string;
  id: string;
  receivedAt: string;
  subject?: string;
  text: string;
  /** Pass to `sendMessage` to reply within this thread. */
  threadKey?: string;
  to: string;
}

export interface WaitForMessageResult =
  | { matched: true; message: ReadMessageResult }
  | { matched: false; reason: 'timed-out' };

export interface ListMailboxesResult {
  mailboxes: AgentAccountContextItem[];
}

export interface CreateMailboxResult {
  address: string;
  id: string;
  status: string;
}
