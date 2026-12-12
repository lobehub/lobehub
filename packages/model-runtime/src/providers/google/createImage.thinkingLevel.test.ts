// @vitest-environment node
import { GoogleGenAI } from '@google/genai';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { type CreateImagePayload } from '../../types/image';
import { createGoogleImage } from './createImage';

const image =
  'iVBORw0KGgoAAAANSUhEUgAAAAUAAAAFCAYAAACNbyblAAAAHElEQVQI12P4//8/w38GIAXDIBKE0DHxgljNBAAO9TXL0Y4OHwAAAABJRU5ErkJggg==';

async function generateImage(model: string, thinkingLevel?: string) {
  const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
    Response.json({
      candidates: [
        { content: { parts: [{ inlineData: { data: image, mimeType: 'image/png' } }] } },
      ],
    }),
  );
  vi.stubGlobal('fetch', fetchMock);

  const client = new GoogleGenAI({ apiKey: 'test-key' });
  const params: CreateImagePayload['params'] = { prompt: 'A paper boat', thinkingLevel };
  await createGoogleImage(client, 'google', { model: model + ':image', params });

  expect(fetchMock).toHaveBeenCalledOnce();
  const [url, request] = fetchMock.mock.calls[0];
  expect(String(url)).toContain('/models/' + model + ':generateContent');

  return JSON.parse(String(request?.body)).generationConfig;
}

describe('Google image thinking levels', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each(['minimal', 'medium', 'high'])('sends %s for Nano Banana 2.1', async (level) => {
    expect(await generateImage('gemini-nano-banana-2.1', level)).toMatchObject({
      thinkingConfig: { thinkingLevel: level },
    });
  });

  it.each(['gemini-3.1-flash-image', 'gemini-3.1-flash-lite-image'])(
    'keeps forwarding the selected level for %s',
    async (model) => {
      expect(await generateImage(model, 'high')).toMatchObject({
        thinkingConfig: { thinkingLevel: 'high' },
      });
    },
  );

  it.each(['gemini-3-pro-image', 'gemini-3-pro-image-preview'])(
    'omits thinkingConfig for %s even when the saved request contains a level',
    async (model) => {
      expect(await generateImage(model, 'medium')).not.toHaveProperty('thinkingConfig');
    },
  );

  it('ignores a saved non-string level', async () => {
    expect(
      await generateImage('gemini-nano-banana-2.1', 2 as unknown as string),
    ).not.toHaveProperty('thinkingConfig');
  });

  it('omits thinkingConfig if no level was selected', async () => {
    expect(await generateImage('gemini-2.5-flash-image')).not.toHaveProperty('thinkingConfig');
  });
});
