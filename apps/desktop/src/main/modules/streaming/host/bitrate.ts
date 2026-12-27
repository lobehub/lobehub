import type { StreamLink } from '@lobechat/electron-client-ipc/streaming';

export interface BitrateProfile {
  initial: number;
  max: number;
  min: number;
}

const PROFILES: Record<'display' | 'simulator', Record<'internet' | 'lan', BitrateProfile>> = {
  display: {
    internet: { initial: 12_000_000, max: 25_000_000, min: 1_000_000 },
    lan: { initial: 40_000_000, max: 100_000_000, min: 2_000_000 },
  },
  simulator: {
    internet: { initial: 8_000_000, max: 12_000_000, min: 1_000_000 },
    lan: { initial: 12_000_000, max: 30_000_000, min: 1_000_000 },
  },
};

export const bitrateProfile = (kind: 'display' | 'simulator', link: StreamLink | undefined) =>
  PROFILES[kind][link === 'lan' ? 'lan' : 'internet'];

/** The profile under the viewer's own ceiling, which may also lie above the path's usual one. */
export const limitBitrate = (
  profile: BitrateProfile,
  maxBitrate: number | undefined,
): BitrateProfile =>
  maxBitrate === undefined
    ? profile
    : {
        initial: Math.min(profile.initial, maxBitrate),
        max: maxBitrate,
        min: Math.min(profile.min, maxBitrate),
      };

/**
 * The viewer's ceiling, lowered to the plan's relay bitrate while the session goes through the
 * relay: relayed bytes are metered, direct and LAN ones are not.
 */
export const relayedCeiling = (
  link: StreamLink | undefined,
  maxBitrate: number | undefined,
  relayMbps: number | null | undefined,
): number | undefined => {
  if (link !== 'relay' || relayMbps === null || relayMbps === undefined) return maxBitrate;
  const relay = relayMbps * 1_000_000;
  return maxBitrate === undefined ? relay : Math.min(maxBitrate, relay);
};

const PACING_HEADROOM = 2.4;

export const pacingFor = (link: StreamLink | undefined, maxBitrate = 0) =>
  Math.max(link === 'lan' ? 250_000_000 : 60_000_000, maxBitrate * PACING_HEADROOM);
