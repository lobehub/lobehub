import { resolveMimeType } from '@lobechat/utils/mimeType';

import type { TrpcClient } from '../../api/client';
import type { EmojiApi } from '../../api/emoji';
import { uploadLocalFile } from '../../utils/uploadLocalFile';

export const EMOJI_ID = /^emj_[\dA-Za-z]{12}$/;

const POLL_INTERVAL_MS = 3000;

export interface StickerSpec {
  name?: string;
  prompt: string;
}

/** `name=description` names the emoji; without a valid name in front, it is all description. */
export const parseStickerSpec = (value: string): StickerSpec => {
  const match = /^([\p{L}\p{M}\p{N}_]{1,32})=(.+)$/su.exec(value.trim());
  return match ? { name: match[1], prompt: match[2].trim() } : { prompt: value.trim() };
};

/** The drawing rules that make an image read well at sticker size. */
export const stickerPrompt = (prompt: string, style?: string) =>
  [
    `A single chat sticker: ${prompt}`,
    ...(style ? [`Character and art style: ${style}`] : []),
    'Square 1:1 image. One subject, centered and filling the frame, with a clear expression, cut out with an even white sticker border on a transparent background. No frame, watermark or mockup. No text unless the description asks for it.',
  ].join('\n');

/** A reference image the model can load: a local file, an image URL, or an existing emoji. */
export const resolveReference = async (
  client: TrpcClient,
  api: EmojiApi,
  reference: string,
): Promise<string> => {
  if (/^https?:\/\//.test(reference)) return reference;
  if (EMOJI_ID.test(reference)) {
    const { data } = await api['emoji.resolve'].query({ ids: [reference] });
    if (!data[0]) throw new Error(`Emoji not found: ${reference}`);
    return data[0].url;
  }
  const file = (await uploadLocalFile(client, reference, { source: 'tool-result' })) as {
    url: string;
  };
  return file.url;
};

export interface DrawOptions {
  generationTopicId: string;
  model?: string;
  params: Record<string, unknown>;
  provider?: string;
  timeoutMs: number;
}

interface GenerationStatus {
  error?: { body?: { detail?: string }; message?: string } | null;
  generation?: { asset?: { thumbnailUrl?: string; url?: string } | null } | null;
  status: string;
}

/**
 * Draws one image and returns its 512px WebP rendition, which the server makes for every
 * generation: sticker sized, and far below the emoji file limit.
 */
export const drawSticker = async (client: TrpcClient, prompt: string, options: DrawOptions) => {
  const { data } = (await client.image.createImage.mutate({
    generationTopicId: options.generationTopicId,
    imageNum: 1,
    model: options.model,
    params: { ...options.params, prompt },
    provider: options.provider,
  })) as { data: { generations?: { asyncTaskId?: string | null; id: string }[] } };
  const generation = data.generations?.[0];
  // Insufficient credits and similar refusals come back as a batch that never started.
  if (!generation?.asyncTaskId)
    throw new Error('The image could not be started; check your credits and image model');

  const deadline = Date.now() + options.timeoutMs;
  for (;;) {
    const result = (await client.generation.getGenerationStatus.query({
      asyncTaskId: generation.asyncTaskId,
      generationId: generation.id,
    })) as GenerationStatus;

    if (result.status === 'error')
      throw new Error(
        result.error?.body?.detail || result.error?.message || 'Image generation failed',
      );
    if (result.status === 'success') {
      const url = result.generation?.asset?.thumbnailUrl || result.generation?.asset?.url;
      if (!url) throw new Error('The generation finished without an image');
      const response = await fetch(url);
      if (!response.ok) throw new Error(`Image download failed: ${response.status}`);
      const buffer = Buffer.from(await response.arrayBuffer());
      const extension = /\.(gif|jpe?g|png|webp)(?:$|\?)/i.exec(url)?.[1] ?? 'webp';
      return { buffer, extension, fileType: await resolveMimeType(`a.${extension}`, buffer) };
    }
    if (Date.now() >= deadline)
      throw new Error(
        `Timed out; the image may still finish: lh gen status ${generation.id} ${generation.asyncTaskId}`,
      );
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
  }
};
