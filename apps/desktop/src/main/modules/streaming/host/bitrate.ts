import type { StreamLink } from '@lobechat/electron-client-ipc/streaming';

interface BitrateProfile {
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

export const pacingFor = (link: StreamLink | undefined) =>
  link === 'lan' ? 250_000_000 : 60_000_000;
