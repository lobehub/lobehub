import { describe, expect, it } from 'vitest';

import { codecStringOf, h264CodecString, hevcCodecString, ownBuffer, toAnnexB } from '../annexB';

// ROOT CAUSE:
// Audio payloads were posted as `payload.slice().buffer`; on a Buffer that is the whole RTP packet's
// memory, so the window decoded the header and neighbouring bytes as Opus and played loud noise.
describe('ownBuffer', () => {
  it('holds exactly the bytes of a view into a larger buffer', () => {
    const packet = Buffer.from([0x80, 111, 0, 1, 9, 9, 9, 9, 0xaa, 0xbb, 0xcc, 0xdd, 1, 2, 3]);
    const payload = packet.subarray(12);
    expect([...new Uint8Array(ownBuffer(payload))]).toEqual([1, 2, 3]);
  });
});

/** Inserts emulation prevention bytes, as an encoder writes them into a NAL unit. */
const escape = (header: number[], rbsp: number[]) => {
  const out = [...header];
  let zeros = 0;
  for (const byte of rbsp) {
    if (zeros >= 2 && byte <= 3) {
      out.push(3);
      zeros = 0;
    }
    out.push(byte);
    zeros = byte === 0 ? zeros + 1 : 0;
  }
  return Uint8Array.from(out);
};

// Main profile, Main/Main10 compatible, progressive + frame-only constraint flags, level 5.1.
const HEVC_MAIN_SPS = escape(
  [0x42, 0x01],
  [0x01, 0x01, 0x60, 0, 0, 0, 0xb0, 0, 0, 0, 0, 0, 153, 0xa0],
);

describe('toAnnexB', () => {
  it('prefixes every NAL unit with a 4-byte start code', () => {
    const out = new Uint8Array(toAnnexB([Uint8Array.of(0x67, 1), Uint8Array.of(0x65, 2, 3)]));
    expect([...out]).toEqual([0, 0, 0, 1, 0x67, 1, 0, 0, 0, 1, 0x65, 2, 3]);
  });
});

describe('h264CodecString', () => {
  it('reads profile, constraint flags and level from the SPS', () => {
    // High profile (100), no constraints, level 4.0 (40).
    expect(h264CodecString(Uint8Array.of(0x67, 100, 0, 40, 0xff))).toBe('avc1.640028');
    // Constrained baseline (66, constraint_set1), level 3.1.
    expect(h264CodecString(Uint8Array.of(0x67, 66, 0x40, 31))).toBe('avc1.42401f');
  });
});

describe('hevcCodecString', () => {
  it('reads profile_tier_level through emulation prevention bytes', () => {
    expect(HEVC_MAIN_SPS.length).toBeGreaterThan(16);
    expect(hevcCodecString(HEVC_MAIN_SPS)).toBe('hvc1.1.6.L153.B0');
  });

  it('writes the high tier and a profile space', () => {
    const sps = escape([0x42, 0x01], [0x01, 0x62, 0x20, 0, 0, 0, 0x90, 0, 0, 0, 0, 0x01, 120]);
    expect(hevcCodecString(sps)).toBe('hvc1.A2.4.H120.90.0.0.0.0.1');
  });
});

describe('codecStringOf', () => {
  it('finds the SPS among the parameter sets of either codec', () => {
    const h264 = [Uint8Array.of(0x67, 100, 0, 40), Uint8Array.of(0x68, 1)];
    expect(codecStringOf('h264', h264)).toBe('avc1.640028');
    const vps = Uint8Array.of(0x40, 0x01, 0x0c);
    const pps = Uint8Array.of(0x44, 0x01, 0xc1);
    expect(codecStringOf('h265', [vps, HEVC_MAIN_SPS, pps])).toBe('hvc1.1.6.L153.B0');
    expect(codecStringOf('h265', [vps, pps])).toBeUndefined();
  });
});
