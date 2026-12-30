import { z } from 'zod';

// The files channel: the viewer offers one file at a time as JSON, then sends exactly `size` bytes
// in binary messages once the publisher accepted it. The channel is reliable and ordered, so bytes
// always belong to the last offer.

export const FILE_CHUNK_BYTES = 16 * 1024;

/**
 * Bytes sent but not yet written on the other side. Every DataChannel shares one SCTP association,
 * so whatever a file has queued is also in front of the next mouse move or key press.
 */
export const FILE_WINDOW_BYTES = 256 * 1024;

const id = z.number().int().nonnegative();
/** 0..1 of the streamed picture. */
const unit = z.number().min(0).max(1);

const viewerMessageSchema = z.discriminatedUnion('t', [
  z.object({
    /** Files dropped together; they are placed together once `place` names the batch. */
    batch: id.optional(),
    id,
    name: z.string().min(1).max(1024),
    size: z.number().int().nonnegative(),
    t: z.literal('offer'),
  }),
  z.object({ id, t: z.literal('cancel') }),
  z.object({ id, t: z.literal('reveal') }),
  /**
   * Drop the saved files of a batch into whatever is at this point of the picture. A Mac without
   * this message ignores it and the files stay in Downloads.
   */
  z.object({
    batch: id,
    t: z.literal('place'),
    /** A point of that streamed window's picture (a native viewer's window of its own) instead. */
    windowId: z.number().int().positive().max(0xff_ff_ff_ff).optional(),
    x: unit,
    y: unit,
  }),
]);
export type ViewerFileMessage = z.infer<typeof viewerMessageSchema>;

const publisherMessageSchema = z.discriminatedUnion('t', [
  z.object({ id, t: z.literal('accept') }),
  z.object({ id, received: z.number().int().nonnegative(), t: z.literal('ack') }),
  z.object({ id, name: z.string().max(1024), t: z.literal('done') }),
  /** `app` is what was under the point, when the Mac could tell. */
  z.object({
    app: z.string().max(256).optional(),
    batch: id,
    dropped: z.boolean(),
    t: z.literal('placed'),
  }),
  z.object({
    // `too_large_for_relay`: `message` is the relay's file limit in bytes.
    code: z.enum(['downloads_denied', 'not_allowed', 'too_large_for_relay', 'write_failed']),
    id,
    message: z.string().max(500),
    t: z.literal('error'),
  }),
]);
export type PublisherFileMessage = z.infer<typeof publisherMessageSchema>;

export type FileWire = Buffer | string;

const parseWith =
  <T>(schema: z.ZodType<T>) =>
  (text: string): T | undefined => {
    try {
      return schema.safeParse(JSON.parse(text)).data;
    } catch {
      return undefined;
    }
  };

export const parseViewerFileMessage = parseWith(viewerMessageSchema);
export const parsePublisherFileMessage = parseWith(publisherMessageSchema);
