const START_CODE = [0, 0, 0, 1];

/**
 * Joins NAL units into an Annex-B byte stream: the format WebCodecs expects for H.264 when the
 * decoder is configured without an avcC description, so in-band SPS/PPS reconfigure it.
 */
export const toAnnexB = (nalUnits: Uint8Array[]): ArrayBuffer => {
  const out = new Uint8Array(nalUnits.reduce((sum, nal) => sum + 4 + nal.length, 0));
  let offset = 0;
  for (const nal of nalUnits) {
    out.set(START_CODE, offset);
    out.set(nal, offset + 4);
    offset += 4 + nal.length;
  }
  return out.buffer;
};

/**
 * The bytes of `view` in an ArrayBuffer of their own, to post to the window. `.buffer` of a view is
 * its whole backing store, and Buffer's `slice()` returns another view of it, not a copy.
 */
export const ownBuffer = (view: Uint8Array): ArrayBuffer => new Uint8Array(view).buffer;

/** `avc1.PPCCLL` from an SPS NAL unit: profile_idc, constraint flags, level_idc (RFC 6381). */
export const h264CodecString = (sps: Uint8Array) =>
  `avc1.${[sps[1], sps[2], sps[3]].map((byte) => byte.toString(16).padStart(2, '0')).join('')}`;

/** The first `count` RBSP bytes after the 2-byte HEVC NAL header, emulation prevention removed. */
const hevcRbsp = (nal: Uint8Array, count: number) => {
  const out: number[] = [];
  let zeros = 0;
  for (let index = 2; index < nal.length && out.length < count; index++) {
    const byte = nal[index];
    if (zeros >= 2 && byte === 3) {
      zeros = 0;
      continue;
    }
    out.push(byte);
    zeros = byte === 0 ? zeros + 1 : 0;
  }
  return out;
};

/**
 * `hvc1.<space><profile>.<compat>.<tier><level>.<constraints>` from an SPS NAL unit's
 * profile_tier_level (ISO/IEC 14496-15 E.3): the compatibility flags bit-reversed in hex, the
 * constraint bytes in hex with trailing zero bytes dropped.
 */
export const hevcCodecString = (sps: Uint8Array) => {
  // [0] VPS id / max sub-layers / nesting, [1] space-tier-profile, [2..5] compat, [6..11]
  // constraint flags, [12] level_idc.
  const rbsp = hevcRbsp(sps, 13);
  const space = ['', 'A', 'B', 'C'][rbsp[1] >> 6];
  const tier = (rbsp[1] >> 5) & 1 ? 'H' : 'L';
  let compat = ((rbsp[2] << 24) | (rbsp[3] << 16) | (rbsp[4] << 8) | rbsp[5]) >>> 0;
  let reversed = 0;
  for (let bit = 0; bit < 32; bit++) {
    reversed = ((reversed << 1) | (compat & 1)) >>> 0;
    compat >>>= 1;
  }
  const constraints = rbsp.slice(6, 12);
  while (constraints.length > 0 && constraints.at(-1) === 0) constraints.pop();
  return [
    'hvc1',
    `${space}${rbsp[1] & 0x1f}`,
    reversed.toString(16).toUpperCase(),
    `${tier}${rbsp[12]}`,
    ...constraints.map((byte) => byte.toString(16).toUpperCase()),
  ].join('.');
};

/** The WebCodecs codec string of a keyframe's parameter sets, read from its SPS. */
export const codecStringOf = (codec: 'h264' | 'h265', paramSets: Uint8Array[]) => {
  if (codec === 'h264') {
    const sps = paramSets.find((set) => (set[0] & 0x1f) === 7);
    return sps && h264CodecString(sps);
  }
  const sps = paramSets.find((set) => ((set[0] >> 1) & 0x3f) === 33);
  return sps && hevcCodecString(sps);
};
