import type { StreamQuality } from '@lobechat/electron-client-ipc/streaming';

const KEY_PREFIX = 'lobehub:streaming:quality:';

/** What the menu offers, best first. */
export const RESOLUTIONS = [1440, 1080, 720];
export const BITRATES = [50, 25, 10, 5, 2].map((mbps) => mbps * 1_000_000);

export interface QualityPreference {
  read: () => StreamQuality;
  write: (quality: StreamQuality) => void;
}

const offered = (options: number[], value: unknown) => options.find((option) => option === value);

/** The limits that are set; an automatic one has no key at all. */
export const compactQuality = ({ maxBitrate, maxShortSide }: StreamQuality): StreamQuality => ({
  ...(maxBitrate !== undefined && { maxBitrate }),
  ...(maxShortSide !== undefined && { maxShortSide }),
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
