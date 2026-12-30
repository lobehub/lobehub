import type { StreamQuality, StreamSource } from '@lobechat/electron-client-ipc/streaming';

/**
 * What new limits ask of the running source. A Mac encoder takes a new bitrate as it runs, but its
 * picture size is set when capture opens; a phone's encoder keeps the bitrate it started with. A
 * Simulator is always captured at its own size, and so is a phone.
 */
export const qualityChange = (
  kind: StreamSource['kind'],
  previous: StreamQuality,
  next: StreamQuality,
): 'none' | 'reopen' | 'retune' => {
  const bitrate = previous.maxBitrate !== next.maxBitrate;
  if (kind === 'android') return bitrate ? 'reopen' : 'none';
  const resized = previous.maxShortSide !== next.maxShortSide || previous.scale !== next.scale;
  if (resized && (kind === 'display' || kind === 'window')) return 'reopen';
  return bitrate ? 'retune' : 'none';
};
