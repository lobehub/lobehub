const STAP_A = 24;
const FU_A = 28;

/**
 * Turns the RTP payloads of one access unit, in sequence order, into its NAL units (RFC 6184:
 * single NAL unit, STAP-A, FU-A). Returns undefined when a fragmented NAL unit is missing its start,
 * middle or end, or when the payload uses a mode this receiver does not implement.
 */
export const depacketizeH264 = (payloads: Uint8Array[]): Uint8Array[] | undefined => {
  const nalUnits: Uint8Array[] = [];
  let fragments: Uint8Array[] | undefined;
  let fragmentHeader = 0;

  for (const payload of payloads) {
    if (payload.length === 0) return undefined;
    const type = payload[0] & 0x1f;

    if (type === FU_A) {
      if (payload.length < 2) return undefined;
      const start = (payload[1] & 0x80) !== 0;
      const end = (payload[1] & 0x40) !== 0;
      if (start) {
        if (fragments) return undefined;
        fragments = [];
        fragmentHeader = (payload[0] & 0xe0) | (payload[1] & 0x1f);
      } else if (!fragments) {
        return undefined;
      }
      fragments.push(payload.subarray(2));
      if (end) {
        nalUnits.push(concat([Uint8Array.of(fragmentHeader), ...fragments]));
        fragments = undefined;
      }
      continue;
    }

    if (fragments) return undefined; // a fragmented NAL unit never got its end
    if (type >= 1 && type <= 23) {
      nalUnits.push(payload);
    } else if (type === STAP_A) {
      const units = splitAggregate(payload, 1);
      if (!units) return undefined;
      nalUnits.push(...units);
    } else {
      return undefined; // STAP-B, MTAP, FU-B: not produced by our sender
    }
  }
  return fragments ? undefined : nalUnits;
};

/** `[u16 size][NAL]…` after a `headerLength`-byte aggregation header (STAP-A, H.265 AP). */
export const splitAggregate = (
  payload: Uint8Array,
  headerLength: number,
): Uint8Array[] | undefined => {
  const units: Uint8Array[] = [];
  for (let offset = headerLength; offset < payload.length;) {
    if (offset + 2 > payload.length) return undefined;
    const size = (payload[offset] << 8) | payload[offset + 1];
    offset += 2;
    if (size === 0 || offset + size > payload.length) return undefined;
    units.push(payload.subarray(offset, offset + size));
    offset += size;
  }
  return units;
};

export const concat = (parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
};
