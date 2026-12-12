import { afterEach, describe, expect, it, vi } from 'vitest';

import { VideoGenerationService } from './video';

const uploadMedia = vi.fn();

vi.mock('@/server/services/file', () => ({
  FileService: vi.fn(function () {
    return { uploadMedia };
  }),
}));

const VIDEO_DATA_URI = `data:video/mp4;base64,${Buffer.from('not really a video').toString('base64')}`;

/**
 * Generated videos go through ffmpeg for their size, frame count and cover. A deployment without
 * ffmpeg must fail the generation with a message its operator can act on, not a bare ENOENT.
 */
describe('VideoGenerationService without ffmpeg', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    uploadMedia.mockReset();
  });

  it('fails the generation on Vercel with a request to deploy with Docker', async () => {
    vi.stubEnv('VERCEL', '1');
    vi.stubEnv('FFMPEG_PATH', '/nonexistent/lobehub-test/ffmpeg');
    const service = new VideoGenerationService({} as any, 'user-1');

    await expect(service.processVideoForGeneration(VIDEO_DATA_URI)).rejects.toThrow(
      'Deploy LobeHub with Docker: the image ships ffmpeg.',
    );
    expect(uploadMedia).not.toHaveBeenCalled();
  });
});
