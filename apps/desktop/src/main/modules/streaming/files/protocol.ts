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

const viewerMessageSchema = z.discriminatedUnion('t', [
  z.object({
    id,
    name: z.string().min(1).max(1024),
    size: z.number().int().nonnegative(),
    t: z.literal('offer'),
  }),
  z.object({ id, t: z.literal('cancel') }),
  z.object({ id, t: z.literal('reveal') }),
]);
export type ViewerFileMessage = z.infer<typeof viewerMessageSchema>;

const publisherMessageSchema = z.discriminatedUnion('t', [
  z.object({ id, t: z.literal('accept') }),
  z.object({ id, received: z.number().int().nonnegative(), t: z.literal('ack') }),
  z.object({ id, name: z.string().max(1024), t: z.literal('done') }),
  z.object({
    code: z.enum(['downloads_denied', 'not_allowed', 'write_failed']),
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
