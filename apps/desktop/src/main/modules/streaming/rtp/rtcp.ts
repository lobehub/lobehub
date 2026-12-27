const RTPFB = 205;
const PSFB = 206;
const FMT_GENERIC_NACK = 1;
const FMT_PLI = 1;
const FMT_FIR = 4;

/**
 * Builds an RTCP generic NACK (RFC 4585 §6.2.1) for `sequences`: each FCI names a packet ID and a
 * bitmask of the 16 that follow it, so nearby losses share one FCI.
 */
export const buildGenericNack = (
  senderSsrc: number,
  mediaSsrc: number,
  sequences: number[],
): Buffer => {
  const fcis: Array<{ blp: number; pid: number }> = [];
  for (const sequence of sequences) {
    const last = fcis.at(-1);
    const offset = last ? (sequence - last.pid - 1 + 0x1_0000) & 0xffff : -1;
    if (last && offset >= 0 && offset < 16) last.blp |= 1 << offset;
    else fcis.push({ blp: 0, pid: sequence & 0xffff });
  }
  const packet = Buffer.alloc(12 + fcis.length * 4);
  packet[0] = 0x80 | FMT_GENERIC_NACK;
  packet[1] = RTPFB;
  packet.writeUInt16BE(packet.length / 4 - 1, 2);
  packet.writeUInt32BE(senderSsrc >>> 0, 4);
  packet.writeUInt32BE(mediaSsrc >>> 0, 8);
  fcis.forEach(({ blp, pid }, index) => {
    packet.writeUInt16BE(pid, 12 + index * 4);
    packet.writeUInt16BE(blp, 14 + index * 4);
  });
  return packet;
};

/** Builds an RTCP Picture Loss Indication (RFC 4585 §6.3.1): a keyframe request for `mediaSsrc`. */
export const buildPli = (senderSsrc: number, mediaSsrc: number): Buffer => {
  const packet = Buffer.alloc(12);
  packet[0] = 0x80 | FMT_PLI;
  packet[1] = PSFB;
  packet.writeUInt16BE(2, 2);
  packet.writeUInt32BE(senderSsrc >>> 0, 4);
  packet.writeUInt32BE(mediaSsrc >>> 0, 8);
  return packet;
};

/** Scans a (compound) RTCP packet for a keyframe request: PLI or FIR. */
export const parseFeedback = (packet: Uint8Array): { keyframe: boolean } => {
  for (let offset = 0; offset + 4 <= packet.length;) {
    const length = (((packet[offset + 2] << 8) | packet[offset + 3]) + 1) * 4;
    if (packet[offset] >> 6 !== 2 || offset + length > packet.length) break;
    const fmt = packet[offset] & 0x1f;
    if (packet[offset + 1] === PSFB && (fmt === FMT_PLI || fmt === FMT_FIR))
      return { keyframe: true };
    offset += length;
  }
  return { keyframe: false };
};

/** RTCP packet types 200–206 share the RTP payload-type byte (RFC 5761 demultiplexing). */
export const isRtcp = (packet: Uint8Array) =>
  packet.length >= 2 && packet[1] >= 200 && packet[1] <= 206;
