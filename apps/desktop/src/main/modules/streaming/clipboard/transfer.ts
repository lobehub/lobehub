import { z } from 'zod';

// The clipboard channel: JSON control messages, and clipboard contents as a JSON `data` header
// followed by exactly `size` bytes in binary messages. The channel is reliable and ordered, so the
// chunks of one transfer arrive together and in order.

export const CLIPBOARD_MAX_BYTES = 10 * 1024 * 1024;
/** Small enough for any SCTP peer's maximum message size. */
export const CLIPBOARD_CHUNK_BYTES = 16 * 1024;

export const clipboardMimeSchema = z.enum(['image/png', 'text/plain']);
export type ClipboardMime = z.infer<typeof clipboardMimeSchema>;

export interface ClipboardContent {
  bytes: Uint8Array;
  mime: ClipboardMime;
}

const id = z.number().int().nonnegative();
const messageSchema = z.discriminatedUnion('t', [
  /** viewer → publisher: send me your clipboard. */
  z.object({ id, t: z.literal('get') }),
  /** viewer → publisher: from now on (or no longer) send me what is copied there. */
  z.object({ active: z.boolean(), id, t: z.literal('sync') }),
  /** Either way: clipboard contents follow. Viewer → publisher means "put this on yours". */
  z.object({
    id,
    mime: clipboardMimeSchema,
    size: z.number().int().nonnegative().max(CLIPBOARD_MAX_BYTES),
    /** Sent by sync, not by a request; a peer that predates sync ignores this. */
    sync: z.boolean().optional(),
    t: z.literal('data'),
  }),
  /** publisher → viewer: something was copied there that is too large to sync. */
  z.object({ id, t: z.literal('too-large') }),
  /** publisher → viewer: written to the clipboard, or sync switched. */
  z.object({ id, t: z.literal('ok') }),
  /** publisher → viewer: its clipboard holds nothing that can be sent. */
  z.object({ id, t: z.literal('empty') }),
  z.object({ id, message: z.string().max(500), t: z.literal('error') }),
]);
export type ClipboardMessage = z.infer<typeof messageSchema>;

export type ClipboardWire = Buffer | string;

/** The channel messages that carry `content` as transfer `id`. */
export const encodeContent = (
  transferId: number,
  content: ClipboardContent,
  { sync }: { sync?: boolean } = {},
): ClipboardWire[] => {
  if (content.bytes.length > CLIPBOARD_MAX_BYTES) {
    throw new Error(
      `Clipboard contents over ${CLIPBOARD_MAX_BYTES / 1024 / 1024} MB cannot be sent.`,
    );
  }
  const messages: ClipboardWire[] = [
    JSON.stringify({
      id: transferId,
      mime: content.mime,
      size: content.bytes.length,
      sync,
      t: 'data',
    }),
  ];
  for (let offset = 0; offset < content.bytes.length; offset += CLIPBOARD_CHUNK_BYTES) {
    messages.push(Buffer.from(content.bytes.subarray(offset, offset + CLIPBOARD_CHUNK_BYTES)));
  }
  return messages;
};

export const encodeMessage = (message: Exclude<ClipboardMessage, { t: 'data' }>): ClipboardWire =>
  JSON.stringify(message);

export type ReceivedClipboard =
  | { kind: 'message'; message: Exclude<ClipboardMessage, { t: 'data' }> }
  | { content: ClipboardContent; id: number; kind: 'content'; sync?: boolean }
  /** Something the peer sent does not follow the protocol; whatever was in progress is dropped. */
  | { kind: 'invalid'; reason: string };

/**
 * Reads the clipboard channel: parses control messages and reassembles contents from their header
 * and chunks. Anything malformed (an unparsable or oversized header, bytes without a header, more
 * bytes than announced) is reported and dropped; the peer's input is never trusted.
 */
export class ClipboardReceiver {
  private pending?: {
    buffer: Uint8Array;
    id: number;
    mime: ClipboardMime;
    received: number;
    sync?: boolean;
  };

  push(raw: ArrayBuffer | ClipboardWire): ReceivedClipboard | undefined {
    if (typeof raw === 'string') return this.onText(raw);
    const bytes = raw instanceof ArrayBuffer ? new Uint8Array(raw) : raw;
    const pending = this.pending;
    if (!pending) return { kind: 'invalid', reason: 'clipboard bytes without a header' };
    if (pending.received + bytes.length > pending.buffer.length) {
      this.pending = undefined;
      return { kind: 'invalid', reason: 'more clipboard bytes than announced' };
    }
    pending.buffer.set(bytes, pending.received);
    pending.received += bytes.length;
    return this.completeIfDone();
  }

  private onText(text: string): ReceivedClipboard | undefined {
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      return { kind: 'invalid', reason: 'unreadable clipboard message' };
    }
    const parsed = messageSchema.safeParse(value);
    if (!parsed.success) return { kind: 'invalid', reason: 'unknown clipboard message' };
    const message = parsed.data;
    if (message.t !== 'data') return { kind: 'message', message };
    if (this.pending) {
      this.pending = undefined;
      return { kind: 'invalid', reason: 'a clipboard transfer started before the last one ended' };
    }
    this.pending = {
      buffer: new Uint8Array(message.size),
      id: message.id,
      mime: message.mime,
      received: 0,
      sync: message.sync,
    };
    return this.completeIfDone();
  }

  private completeIfDone(): ReceivedClipboard | undefined {
    const pending = this.pending;
    if (!pending || pending.received < pending.buffer.length) return undefined;
    this.pending = undefined;
    return {
      content: { bytes: pending.buffer, mime: pending.mime },
      id: pending.id,
      kind: 'content',
      sync: pending.sync,
    };
  }
}
