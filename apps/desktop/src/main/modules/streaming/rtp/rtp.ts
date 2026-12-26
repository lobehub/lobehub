export interface RtpPacket {
  marker: boolean;
  payload: Uint8Array;
  payloadType: number;
  sequence: number;
  ssrc: number;
  timestamp: number;
}

/** Parses an RTP packet (RFC 3550), skipping CSRCs and header extensions and stripping padding. */
export const parseRtp = (data: Uint8Array): RtpPacket | undefined => {
  if (data.length < 12 || data[0] >> 6 !== 2) return undefined;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const csrcCount = data[0] & 0x0f;
  let offset = 12 + csrcCount * 4;
  if (data[0] & 0x10) {
    if (data.length < offset + 4) return undefined;
    offset += 4 + view.getUint16(offset + 2) * 4;
  }
  let end = data.length;
  if (data[0] & 0x20) end -= data.at(-1)!;
  if (offset > end) return undefined;
  return {
    marker: (data[1] & 0x80) !== 0,
    payload: data.subarray(offset, end),
    payloadType: data[1] & 0x7f,
    sequence: view.getUint16(2),
    ssrc: view.getUint32(8),
    timestamp: view.getUint32(4),
  };
};
