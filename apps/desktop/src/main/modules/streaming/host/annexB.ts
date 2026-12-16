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

/** `avc1.PPCCLL` from an SPS NAL unit: profile_idc, constraint flags, level_idc (RFC 6381). */
export const h264CodecString = (sps: Uint8Array) =>
  `avc1.${[sps[1], sps[2], sps[3]].map((byte) => byte.toString(16).padStart(2, '0')).join('')}`;
