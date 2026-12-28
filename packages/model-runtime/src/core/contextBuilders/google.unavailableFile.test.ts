// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { UserMessageContentPart } from '../../types';
import { imageUrlToBase64 } from '../../utils/imageToBase64';
import { RemoteBinaryTooLargeError } from '../../utils/readBlobWithLimit';
import { buildGooglePart, GEMINI_MAGIC_THOUGHT_SIGNATURE } from './google';

vi.mock('../../utils/imageToBase64', () => ({ imageUrlToBase64: vi.fn() }));

const url = 'https://example.com/file';
const image: UserMessageContentPart = { image_url: { url }, type: 'image_url' };

describe('buildGooglePart with a file that cannot be downloaded', () => {
  beforeEach(() => {
    vi.mocked(imageUrlToBase64).mockReset();
  });

  it.each<[string, UserMessageContentPart]>([
    ['image', image],
    ['video', { type: 'video_url', video_url: { url } }],
    ['audio', { audio_url: { url }, type: 'audio_url' }],
  ])('replaces the %s with text', async (kind, part) => {
    vi.mocked(imageUrlToBase64).mockRejectedValue(new Error('Failed to download file: HTTP 404'));

    expect(await buildGooglePart(part)).toEqual({
      text: `[${kind} omitted: the ${kind} could not be downloaded]`,
      thoughtSignature: GEMINI_MAGIC_THOUGHT_SIGNATURE,
    });
  });

  it('still reports a file over the download limit', async () => {
    vi.mocked(imageUrlToBase64).mockRejectedValue(new RemoteBinaryTooLargeError(10));

    await expect(buildGooglePart(image)).rejects.toThrow(RemoteBinaryTooLargeError);
  });
});
