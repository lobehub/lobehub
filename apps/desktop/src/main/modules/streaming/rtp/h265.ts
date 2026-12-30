import { concat, splitAggregate } from './h264';

const AP = 48;
const FU = 49;

/**
 * Turns the RTP payloads of one access unit, in sequence order, into its NAL units (RFC 7798:
 * single NAL unit, aggregation packet, fragmentation unit; no DONL, as sprop-max-don-diff is 0).
 * Returns undefined when a fragmented NAL unit is incomplete or the payload type is unsupported.
 */
export const depacketizeH265 = (payloads: Uint8Array[]): Uint8Array[] | undefined => {
  const nalUnits: Uint8Array[] = [];
  let fragments: Uint8Array[] | undefined;
  let fragmentHeader: Uint8Array | undefined;

  for (const payload of payloads) {
    if (payload.length < 2) return undefined;
    const type = (payload[0] >> 1) & 0x3f;

    if (type === FU) {
      if (payload.length < 3) return undefined;
      const start = (payload[2] & 0x80) !== 0;
      const end = (payload[2] & 0x40) !== 0;
      if (start) {
        if (fragments) return undefined;
        fragments = [];
        fragmentHeader = Uint8Array.of(
          (payload[0] & 0x81) | ((payload[2] & 0x3f) << 1),
          payload[1],
        );
      } else if (!fragments) {
        return undefined;
      }
      fragments.push(payload.subarray(3));
      if (end) {
        nalUnits.push(concat([fragmentHeader!, ...fragments]));
        fragments = undefined;
      }
      continue;
    }

    if (fragments) return undefined;
    if (type < AP) {
      nalUnits.push(payload);
    } else if (type === AP) {
      const units = splitAggregate(payload, 2);
      if (!units) return undefined;
      nalUnits.push(...units);
    } else {
      return undefined; // PACI and reserved types
    }
  }
  return fragments ? undefined : nalUnits;
};
