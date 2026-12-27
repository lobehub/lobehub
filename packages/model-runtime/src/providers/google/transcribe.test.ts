// @vitest-environment node
import { expect, it, vi } from 'vitest';

import { createGoogleTranscription } from './transcribe';

it('refuses timed video before sending any data to the text-only transcription adapter', async () => {
  const client = { files: { upload: vi.fn() }, models: { generateContent: vi.fn() } };

  await expect(
    createGoogleTranscription(client as any, {
      file: new File(['mock'], 'video.mp4', { type: 'video/mp4' }),
      model: 'test',
      responseFormat: 'verbose_json',
    }),
  ).rejects.toThrow(/timestamp/i);
  expect(client.models.generateContent).not.toHaveBeenCalled();
  expect(client.files.upload).not.toHaveBeenCalled();
});
