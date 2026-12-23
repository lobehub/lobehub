import { rewriteImagePlaceholders, type UploadedImageOutcome } from '../imageEcho';
import type { HeterogeneousAgentEvent, HeterogeneousToolResultImage } from '../types';
import { readImageDimensions } from './imageDimensions';

/**
 * Runtime-side hook that uploads a base64 image echoed by a tool_result to the
 * file store and returns its reference. Injected by whichever runtime actually
 * spawns the CLI (desktop main / `lh hetero exec`), because only they hold the
 * authenticated file-store client. Return `undefined` (or throw) to signal the
 * upload could not be done — the pipeline drops the image and leaves the
 * `[Image: …]` text placeholder as the fallback.
 */
export type UploadHeterogeneousImage = (image: {
  data: string;
  height?: number;
  mediaType: string;
  name?: string;
  width?: number;
}) => Promise<{ fileId: string; url: string } | undefined>;

/**
 * Rewrite any `tool_result` `pluginState.images` from base64 into uploaded
 * `{ fileId, url }` references, mutating the events in place before they are
 * serialized. Runs on the runtime that spawned the CLI (the only place with
 * an authenticated file-store client), so the heavy base64 never reaches the
 * persistence sinks. Uploads that fail — or that have no injected uploader —
 * drop the image entry; the `[Image: …]` text placeholder is the fallback.
 *
 * On success it also rewrites the matching `[Image: …]` placeholder in the
 * tool_result `content` into a markdown image, so a downstream model handed
 * this history (e.g. a summarizer, or continuing the topic on another model)
 * knows an image is here and where — not just an opaque token.
 */
export const uploadToolResultImages = async (
  events: HeterogeneousAgentEvent[],
  uploadImage: UploadHeterogeneousImage | undefined,
): Promise<void> => {
  for (const event of events) {
    if (event.type !== 'tool_result') continue;
    const pluginState = event.data?.pluginState as Record<string, any> | undefined;
    const images = pluginState?.images as HeterogeneousToolResultImage[] | undefined;
    if (!images?.length) continue;

    const uploaded: HeterogeneousToolResultImage[] = [];
    // One entry per original image, in emission order, so the content
    // placeholders can be rewritten position-for-position (a failed upload
    // leaves its `url` unset → its placeholder is kept).
    const outcomes: UploadedImageOutcome[] = [];
    for (const image of images) {
      // Already an uploaded reference (or nothing to upload) — pass through.
      if (!image.data || image.fileId) {
        uploaded.push(image);
        outcomes.push({ mediaType: image.mediaType, url: image.url });
        continue;
      }
      if (!uploadImage) {
        outcomes.push({ mediaType: image.mediaType });
        continue;
      }
      try {
        // Best-effort: lets renders reserve the image box before it loads.
        const dims = readImageDimensions(image.data);
        const ref = await uploadImage({
          data: image.data,
          mediaType: image.mediaType,
          ...(image.name ? { name: image.name } : {}),
          ...dims,
        });
        // `undefined` → uploader declined; drop the entry rather than persist base64.
        if (ref) {
          uploaded.push({
            fileId: ref.fileId,
            mediaType: image.mediaType,
            url: ref.url,
            ...dims,
          });
          outcomes.push({ mediaType: image.mediaType, url: ref.url });
        } else {
          outcomes.push({ mediaType: image.mediaType });
        }
      } catch (error) {
        console.warn('Failed to upload a tool-result image:', error);
        // Degrade to the `[Image: …]` placeholder rather than failing the stream.
        outcomes.push({ mediaType: image.mediaType });
      }
    }

    if (uploaded.length > 0) pluginState!.images = uploaded;
    else delete pluginState!.images;

    if (typeof event.data?.content === 'string') {
      event.data.content = rewriteImagePlaceholders(event.data.content, outcomes);
    }
  }
};
