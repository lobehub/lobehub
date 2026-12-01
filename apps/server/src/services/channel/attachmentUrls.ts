import pMap from 'p-map';

import type { FileService } from '@/server/services/file';

/**
 * How long a Channel attachment's signed URL stays valid, as Discord signs its attachment links:
 * about a day. Clients keep Channel messages and their URLs between fetches, and when a stored
 * URL does expire they ask `refreshAttachmentUrls` for a fresh one by file id. A stored URL is
 * never treated as permanent.
 */
export const CHANNEL_ATTACHMENT_URL_EXPIRE_IN = 24 * 60 * 60;

/** Replaces each attachment's storage path with a signed URL that lasts the day above. */
export const signChannelAttachments = <T extends { url: string }>(
  fileService: FileService,
  attachments: T[],
) =>
  pMap(
    attachments,
    async (file) => ({
      ...file,
      url: await fileService.getFullFileUrl(file.url, CHANNEL_ATTACHMENT_URL_EXPIRE_IN),
    }),
    { concurrency: 10 },
  );
