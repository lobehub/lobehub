import { describe, expect, it } from 'vitest';

import { h264CodecString, toAnnexB } from '../annexB';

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
