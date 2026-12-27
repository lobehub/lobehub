import { isSSRFBlockedError, ssrfSafeFetch } from '@lobechat/ssrf-safe-fetch';
import { resolveMimeTypeFromBytes } from '@lobechat/utils/imageMimeType';
import { readBlobWithLimit } from '@lobechat/utils/imageToBase64';
import pMap from 'p-map';
import { z } from 'zod';

import {
  requireWorkspaceRoleWhenScoped,
  wsCompatProcedure,
} from '@/business/server/trpc-middlewares/workspaceAuth';
import { router } from '@/libs/trpc/lambda';
import { serverDatabase } from '@/libs/trpc/lambda/middleware';
import { WebBrowsingDocumentService } from '@/server/services/webBrowsing';

const READ_REMOTE_IMAGE_MAX_BYTES = 5 * 1024 * 1024;
const READ_REMOTE_IMAGE_TIMEOUT_MS = 15_000;
const READ_REMOTE_IMAGES_CONCURRENCY = 4;
const READ_REMOTE_IMAGES_MAX_URLS = 12;
const ALLOWED_IMAGE_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);

interface ReadRemoteImageResult {
  base64?: string;
  error?: string;
  mimeType?: string;
  url: string;
}

const describeRemoteImageError = (error: unknown): string => {
  if (error instanceof RangeError) return 'image exceeds the 5 MB size limit';
  if (isSSRFBlockedError(error)) return 'image URL is blocked by SSRF protection';
  if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
    return 'image download timed out after 15s';
  }
  return 'failed to fetch image';
};

const readRemoteImage = async (url: string): Promise<ReadRemoteImageResult> => {
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(url);
  } catch {
    return { error: 'invalid image URL', url };
  }

  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    return { error: 'only http(s) image URLs are supported', url };
  }
  if (parsedUrl.username || parsedUrl.password) {
    return { error: 'image URLs with embedded credentials are not supported', url };
  }

  try {
    const response = await ssrfSafeFetch(
      url,
      { signal: AbortSignal.timeout(READ_REMOTE_IMAGE_TIMEOUT_MS) },
      { maxContentLength: READ_REMOTE_IMAGE_MAX_BYTES + 1 },
    );

    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      return { error: 'failed to fetch image', url };
    }

    const blob = await readBlobWithLimit(response, READ_REMOTE_IMAGE_MAX_BYTES, 'readRemoteImage');
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const mimeType = await resolveMimeTypeFromBytes(blob.type, bytes);

    if (!ALLOWED_IMAGE_MIME_TYPES.has(mimeType)) {
      return {
        error: 'unsupported image format; only JPEG, PNG, WebP, and GIF are supported',
        url,
      };
    }

    return { base64: Buffer.from(bytes).toString('base64'), mimeType, url };
  } catch (error) {
    return { error: describeRemoteImageError(error), url };
  }
};

const webBrowsingProcedure = wsCompatProcedure.use(serverDatabase).use(async (opts) => {
  const { ctx } = opts;
  return opts.next({
    ctx: {
      webBrowsingService: new WebBrowsingDocumentService(
        ctx.serverDB,
        ctx.userId,
        ctx.workspaceId ?? undefined,
      ),
    },
  });
});

export const webBrowsingRouter = router({
  /**
   * Persist a crawled page as a `documents` row, deduping by URL and
   * short-circuiting on byte-identical content. See
   * `WebBrowsingDocumentService.upsertCrawledDocument` for the dispatch.
   */
  upsertCrawledDocument: webBrowsingProcedure
    // Writes a `documents` row — workspace viewers are read-only.
    .use(requireWorkspaceRoleWhenScoped('member'))
    .input(
      z.object({
        content: z.string(),
        /** Crawler content type; `json` bodies get wrapped in a fenced code block before persisting. */
        contentType: z.literal('json').optional(),
        description: z.string().optional(),
        title: z.string(),
        topicId: z.string().optional(),
        url: z.string().url(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      return ctx.webBrowsingService.upsertCrawledDocument(input);
    }),

  /**
   * Download public images for the client runtime without persisting them.
   * Browsers cannot always fetch image hosts directly because of CORS.
   */
  readRemoteImages: wsCompatProcedure
    .input(
      z.object({
        urls: z.array(z.string().url()).min(1).max(READ_REMOTE_IMAGES_MAX_URLS),
      }),
    )
    .mutation(async ({ input }) => ({
      results: await pMap(input.urls, readRemoteImage, {
        concurrency: READ_REMOTE_IMAGES_CONCURRENCY,
      }),
    })),
});
