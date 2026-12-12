import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import { getFfmpegPath } from '@/server/services/generation/ffmpegPath';

const execFileAsync = promisify(execFile);

/**
 * Explains a missing ffmpeg to whoever deployed LobeHub. Vercel functions have no ffmpeg and cannot
 * install one, so the only fix there is to deploy with Docker.
 */
const getFfmpegUnavailableMessage = (ffmpegPath: string): string =>
  process.env.VERCEL
    ? 'Video generation needs ffmpeg to process the generated video, and Vercel deployments do not include it. Deploy LobeHub with Docker: the image ships ffmpeg.'
    : `Video generation needs ffmpeg to process the generated video, but "${ffmpegPath}" was not found. Install ffmpeg on PATH or set FFMPEG_PATH to its binary, or deploy LobeHub with Docker: the image ships ffmpeg.`;

/** Runs ffmpeg with `args`; a missing binary rejects with {@link getFfmpegUnavailableMessage}. */
export const execFfmpeg = async (args: string[]): Promise<{ stderr: string; stdout: string }> => {
  const ffmpegPath = getFfmpegPath();

  try {
    return await execFileAsync(ffmpegPath, args);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new Error(getFfmpegUnavailableMessage(ffmpegPath), { cause: error });
    }
    throw error;
  }
};

let ffmpegAvailable = false;

/**
 * Rejects with the ffmpeg-unavailable message when ffmpeg cannot run. Video generation calls it
 * before submitting to the provider, which would otherwise generate (and bill) a video that could
 * not be processed. Only a successful check is remembered, so installing ffmpeg needs no restart.
 */
export const assertFfmpegAvailable = async (): Promise<void> => {
  if (ffmpegAvailable) return;

  await execFfmpeg(['-hide_banner', '-version']);
  ffmpegAvailable = true;
};
