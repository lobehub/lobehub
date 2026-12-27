import {
  FETCH_IMAGES_BATCH_MAX_BASE64_BYTES,
  FETCH_IMAGES_BATCH_SKIPPED_ERROR,
  type FetchImageResultItem,
} from '@lobechat/builtin-tool-web-browsing/executionRuntime';
import { isSSRFBlockedError } from '@lobechat/ssrf-safe-fetch';
import { TRPCError } from '@trpc/server';
import pMap from 'p-map';
import { z } from 'zod';

import {
  requireWorkspaceRoleWhenScoped,
  wsCompatProcedure,
} from '@/business/server/trpc-middlewares/workspaceAuth';
import { router } from '@/libs/trpc/lambda';
import { serverDatabase } from '@/libs/trpc/lambda/middleware';
import {
  decodeWebImageDataUrl,
  downloadImage,
  estimateWebImageBase64Bytes,
  isImageDownloadTimeout,
  MAX_WEB_IMAGE_DATA_URL_CHARS,
  storeWebImageBuffer,
  WEB_IMAGE_STORE_CONCURRENCY,
} from '@/server/services/toolExecution/serverRuntimes/storeWebImages';
import { WebBrowsingDocumentService } from '@/server/services/webBrowsing';

// Matches `CRAWL_MAX_URLS` / `fetchMultiImage`'s batch cap.
const STORE_REMOTE_IMAGES_MAX_ITEMS = 12;
type StoreRemoteImageResult = FetchImageResultItem & { url: string };

const REMOTE_IMAGE_VALIDATION_ERRORS = new Set([
  'empty image response',
  'image data URL must be base64-encoded',
  'image URLs with embedded credentials are not supported',
  'invalid base64 image data',
  'invalid image URL',
  'only http(s) image URLs are supported',
  'only image data URLs are supported',
]);

const describeRemoteImageError = (error: unknown): string => {
  if (error instanceof RangeError) return 'image exceeds the 5 MB size limit';
  if (isSSRFBlockedError(error)) return 'image URL is blocked by SSRF protection';
  if (isImageDownloadTimeout(error)) return 'image download timed out after 15s';
  if (error instanceof Error) {
    if (error.message.startsWith('unsupported image format')) {
      return 'unsupported image format; only JPEG, PNG, WebP, and GIF are supported';
    }
    if (REMOTE_IMAGE_VALIDATION_ERRORS.has(error.message)) return error.message;
  }
  return 'failed to fetch image';
};

const storeRemoteImageItemSchema = z.union([
  z.object({
    /** Public http(s) URL; the server downloads it through the SSRF guard. */
    url: z.string().url(),
  }),
  z.object({
    /**
     * Desktop-local attachment already read and size-checked by the client.
     * Decoding it here lets the server persist it without ever returning base64.
     */
    dataUrl: z.string().min(1).max(MAX_WEB_IMAGE_DATA_URL_CHARS),
    /** Original attachment URL, used for result mapping and error messages only. */
    sourceUrl: z.string().min(1),
  }),
]);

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
   * Persist fetched web images and return small file URLs for `state.images`.
   * Browsers cannot always fetch image hosts directly because of CORS, and
   * base64 must never survive into the persisted tool state.
   */
  storeRemoteImages: wsCompatProcedure
    // Persists new files/S3 objects — workspace viewers are read-only.
    .use(requireWorkspaceRoleWhenScoped('member'))
    .use(serverDatabase)
    .input(
      z.object({
        items: z.array(storeRemoteImageItemSchema).min(1).max(STORE_REMOTE_IMAGES_MAX_ITEMS),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      if (!ctx.userId) {
        throw new TRPCError({
          code: 'UNAUTHORIZED',
          message: 'Sign in to store web images.',
        });
      }

      const storeContext = {
        serverDB: ctx.serverDB,
        userId: ctx.userId,
        workspaceId: ctx.workspaceId ?? undefined,
      };

      let committedBase64Bytes = 0;
      let budgetExceeded = false;

      const preparedImages = await pMap(
        input.items,
        async (item) => {
          const sourceUrl = 'url' in item ? item.url : item.sourceUrl;

          try {
            if ('dataUrl' in item) {
              const { buffer } = decodeWebImageDataUrl(item.dataUrl);
              return { buffer, sourceUrl };
            }

            const { buffer } = await downloadImage(item.url);
            return { buffer, sourceUrl };
          } catch (error) {
            return { error: describeRemoteImageError(error), sourceUrl };
          }
        },
        { concurrency: WEB_IMAGE_STORE_CONCURRENCY },
      );

      const results: StoreRemoteImageResult[] = [];

      for (const prepared of preparedImages) {
        const { sourceUrl } = prepared;

        if ('error' in prepared) {
          results.push({ error: prepared.error, sourceUrl, url: sourceUrl });
          continue;
        }
        if (budgetExceeded) {
          results.push({ error: FETCH_IMAGES_BATCH_SKIPPED_ERROR, sourceUrl, url: sourceUrl });
          continue;
        }

        const bytes = estimateWebImageBase64Bytes(prepared.buffer.byteLength);
        if (committedBase64Bytes + bytes > FETCH_IMAGES_BATCH_MAX_BASE64_BYTES) {
          budgetExceeded = true;
          results.push({ error: FETCH_IMAGES_BATCH_SKIPPED_ERROR, sourceUrl, url: sourceUrl });
          continue;
        }

        try {
          const stored = await storeWebImageBuffer(prepared.buffer, storeContext);
          committedBase64Bytes += bytes;
          results.push({ ...stored, sourceUrl });
        } catch (error) {
          results.push({
            error: (error instanceof Error && error.message) || 'failed to store image',
            sourceUrl,
            url: sourceUrl,
          });
        }
      }

      return { results };
    }),
});
