// Builders for RTP packets in tests: the shapes a libdatachannel packetizer produces, written out by
// hand so the depacketizer is checked against the RFCs rather than against itself.

export interface PacketOptions {
  marker?: boolean;
  payloadType?: number;
  sequence: number;
  ssrc?: number;
  timestamp: number;
}

export const rtpPacket = (options: PacketOptions, payload: Uint8Array): Uint8Array => {
  const out = new Uint8Array(12 + payload.length);
  const view = new DataView(out.buffer);
  out[0] = 0x80; // version 2
  out[1] = (options.marker ? 0x80 : 0) | (options.payloadType ?? 96);
  view.setUint16(2, options.sequence & 0xffff);
  view.setUint32(4, options.timestamp >>> 0);
  view.setUint32(8, options.ssrc ?? 0x1234_5678);
  out.set(payload, 12);
  return out;
};

export const bytes = (...values: number[]) => Uint8Array.from(values);

/** A H.264 NAL unit of `type` whose body is `length` bytes of `fill`. */
export const h264Nal = (type: number, length = 4, fill = 0xaa) =>
  Uint8Array.from([0x60 | type, ...Array.from({ length }, () => fill)]);

/** A H.265 NAL unit of `type` (layer 0, tid 1) whose body is `length` bytes of `fill`. */
export const h265Nal = (type: number, length = 4, fill = 0xbb) =>
  Uint8Array.from([type << 1, 0x01, ...Array.from({ length }, () => fill)]);

export const stapA = (...nals: Uint8Array[]) => {
  const parts: number[] = [0x78]; // F=0 NRI=3 type=24
  for (const nal of nals) parts.push(nal.length >> 8, nal.length & 0xff, ...nal);
  return Uint8Array.from(parts);
};

/** Splits a H.264 NAL into FU-A payloads of at most `chunk` body bytes. */
export const fuA = (nal: Uint8Array, chunk: number) => {
  const indicator = (nal[0] & 0xe0) | 28;
  const type = nal[0] & 0x1f;
  const body = nal.subarray(1);
  const out: Uint8Array[] = [];
  for (let offset = 0; offset < body.length; offset += chunk) {
    const start = offset === 0 ? 0x80 : 0;
    const end = offset + chunk >= body.length ? 0x40 : 0;
    out.push(
      Uint8Array.from([indicator, start | end | type, ...body.subarray(offset, offset + chunk)]),
    );
  }
  return out;
};

export const h265Ap = (...nals: Uint8Array[]) => {
  const parts: number[] = [48 << 1, 0x01];
  for (const nal of nals) parts.push(nal.length >> 8, nal.length & 0xff, ...nal);
  return Uint8Array.from(parts);
};

/** Splits a H.265 NAL into FU payloads of at most `chunk` body bytes. */
export const h265Fu = (nal: Uint8Array, chunk: number) => {
  const type = (nal[0] >> 1) & 0x3f;
  const header = [(nal[0] & 0x81) | (49 << 1), nal[1]];
  const body = nal.subarray(2);
  const out: Uint8Array[] = [];
  for (let offset = 0; offset < body.length; offset += chunk) {
    const start = offset === 0 ? 0x80 : 0;
    const end = offset + chunk >= body.length ? 0x40 : 0;
    out.push(
      Uint8Array.from([...header, start | end | type, ...body.subarray(offset, offset + chunk)]),
    );
  }
  return out;
};

/** RTP packets for one access unit made of `payloads`, marker on the last. */
export const frame = (firstSequence: number, timestamp: number, payloads: Uint8Array[]) =>
  payloads.map((payload, index) =>
    rtpPacket(
      { marker: index === payloads.length - 1, sequence: firstSequence + index, timestamp },
      payload,
    ),
  );
