import type { StreamQuality, StreamScale } from '@lobechat/electron-client-ipc/streaming';

const KEY_PREFIX = 'lobehub:streaming:quality:';

/** What the menu offers, best first. */
export const RESOLUTIONS = [1440, 1080, 720];
export const BITRATES = [50, 25, 10, 5, 2].map((mbps) => mbps * 1_000_000);
export const SCALES: StreamScale[] = [2, 1];

export interface QualityPreference {
  read: () => StreamQuality;
  write: (quality: StreamQuality) => void;
}

const offered = <T extends number>(options: T[], value: unknown) =>
  options.find((option) => option === value);

/** The limits that are set; an automatic one has no key at all. */
export const compactQuality = ({
  maxBitrate,
  maxShortSide,
  scale,
}: StreamQuality): StreamQuality => ({
  ...(maxBitrate !== undefined && { maxBitrate }),
  ...(maxShortSide !== undefined && { maxShortSide }),
  ...(scale !== undefined && { scale }),
});

/** The picture limits chosen for `deviceId`: how good the way to it is differs per device. */
export const qualityPreference = (deviceId: string): QualityPreference => {
  const key = `${KEY_PREFIX}${deviceId}`;
  return {
    read: () => {
      try {
        const stored = JSON.parse(localStorage.getItem(key) ?? '{}');
        return compactQuality({
          maxBitrate: offered(BITRATES, stored.maxBitrate),
          maxShortSide: offered(RESOLUTIONS, stored.maxShortSide),
          scale: offered(SCALES, stored.scale),
        });
      } catch {
        return {};
      }
    },
    write: (quality) => {
      const set = compactQuality(quality);
      try {
        if (Object.keys(set).length > 0) localStorage.setItem(key, JSON.stringify(set));
        else localStorage.removeItem(key);
      } catch {
        // Without storage the choice lasts as long as the window.
      }
    },
  };
};
