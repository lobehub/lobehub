// @vitest-environment node
import { GoogleGenAI } from '@google/genai';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { type CreateImagePayload } from '../../types/image';
import {
  createGoogleImage,
  GOOGLE_IMAGE_GENERATION_SYSTEM_PROMPT,
  GOOGLE_IMAGE_LAYERS_SYSTEM_PROMPT,
  GOOGLE_IMAGE_LAYERS_USER_PROMPT_CONTRACT,
} from './createImage';

const reference = 'data:image/png;base64,cmVmZXJlbmNl';
const MODEL = 'gemini-nano-banana-3:image';

/** Final layer parts as Nano Banana 3 returns them, with a thinking draft in front. */
const layerResponse = {
  candidates: [
    {
      content: {
        parts: [
          { inlineData: { data: 'ZHJhZnQ=', mimeType: 'image/png' }, thought: true },
          { inlineData: { data: 'YmFja2dyb3VuZA==', mimeType: 'image/jpeg' } },
          { inlineData: { data: 'Y2hhcmFjdGVy', mimeType: 'image/png' } },
          { inlineData: { data: 'dGl0bGU=', mimeType: 'image/png' } },
        ],
      },
    },
  ],
};

async function generate(
  params: CreateImagePayload['params'],
  response: unknown = layerResponse,
  { vertexai = false }: { vertexai?: boolean } = {},
) {
  const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(Response.json(response));
  vi.stubGlobal('fetch', fetchMock);

  const client = new GoogleGenAI({ apiKey: 'test-key', vertexai });
  const result = await createGoogleImage(client, 'google', { model: MODEL, params });
  const body = fetchMock.mock.calls[0] ? JSON.parse(String(fetchMock.mock.calls[0][1]?.body)) : {};

  return { body, fetchMock, result };
}

describe('Google image layer decomposition', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('returns every final layer bottom to top and skips thinking drafts', async () => {
    const { result } = await generate({
      imageTask: 'layers',
      imageUrls: [reference],
      prompt: 'background, character, title',
    });

    expect(result.layers).toEqual([
      { imageUrl: 'data:image/jpeg;base64,YmFja2dyb3VuZA==' },
      { imageUrl: 'data:image/png;base64,Y2hhcmFjdGVy' },
      { imageUrl: 'data:image/png;base64,dGl0bGU=' },
    ]);
    expect(result.imageUrl).toBe('data:image/jpeg;base64,YmFja2dyb3VuZA==');
  });

  it('swaps the single-image contract for the layer contract and keeps the prompt verbatim', async () => {
    const { body } = await generate({
      imageTask: 'layers',
      imageUrls: [reference],
      prompt: 'background, character, title',
    });

    expect(body.systemInstruction.parts[0].text).toBe(GOOGLE_IMAGE_LAYERS_SYSTEM_PROMPT);
    const promptText = body.contents[0].parts[0].text as string;
    expect(promptText).toContain(GOOGLE_IMAGE_LAYERS_USER_PROMPT_CONTRACT);
    expect(promptText).toContain('<user_request>\nbackground, character, title\n</user_request>');
    // Transparency comes back as RGBA PNG under the default background mode, and
    // `imageOutputOptions` is Vertex-only, so the request must not force an output format.
    expect(body.generationConfig.imageConfig?.imageOutputOptions).toBeUndefined();
  });

  it('asks for the requested layer count, and leaves it to the model otherwise', async () => {
    const counted = await generate({
      imageTask: 'layers',
      imageUrls: [reference],
      layerCount: 4,
      prompt: 'background, character, title',
    });
    expect(counted.body.contents[0].parts[0].text).toContain('<layer_count>4</layer_count>');

    const automatic = await generate({
      imageTask: 'layers',
      imageUrls: [reference],
      layerCount: null,
      prompt: 'background, character, title',
    });
    expect(automatic.body.contents[0].parts[0].text).not.toContain('<layer_count>');
  });

  it('never sends a layer count with a normal generation', async () => {
    const { body } = await generate({ imageTask: 'generate', layerCount: 4, prompt: 'a boat' });

    expect(body.contents[0].parts[0].text).not.toContain('<layer_count>');
  });

  it('asks Vertex for PNG layers so the background is not JPEG', async () => {
    const { body } = await generate(
      { imageTask: 'layers', imageUrls: [reference], prompt: 'split it' },
      layerResponse,
      { vertexai: true },
    );

    expect(body.generationConfig.imageConfig.imageOutputOptions).toEqual({ mimeType: 'image/png' });
  });

  it('rejects a layer request without a reference image before calling Google', async () => {
    const fetchMock = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', fetchMock);
    const client = new GoogleGenAI({ apiKey: 'test-key' });

    await expect(
      createGoogleImage(client, 'google', {
        model: MODEL,
        params: { imageTask: 'layers', prompt: 'split it' },
      }),
    ).rejects.toMatchObject({ error: { message: expect.stringContaining('reference image') } });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('keeps a normal generation to one image even when the response has several', async () => {
    const { body, result } = await generate({ imageTask: 'generate', prompt: 'a paper boat' });

    expect(body.systemInstruction.parts[0].text).toBe(GOOGLE_IMAGE_GENERATION_SYSTEM_PROMPT);
    expect(result.layers).toBeUndefined();
    expect(result.imageUrl).toBe('data:image/jpeg;base64,YmFja2dyb3VuZA==');
  });
});
