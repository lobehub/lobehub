import { describe, expect, it } from 'vitest';

import { depacketizeH264 } from '../h264';
import { depacketizeH265 } from '../h265';
import { parseRtp } from '../rtp';
import { bytes, fuA, h264Nal, h265Ap, h265Fu, h265Nal, rtpPacket, stapA } from './packets';

describe('parseRtp', () => {
  it('reads the fixed header', () => {
    const packet = parseRtp(
      rtpPacket(
        { marker: true, payloadType: 102, sequence: 65_535, timestamp: 0xffff_fff0 },
        bytes(1, 2, 3),
      ),
    );
    expect(packet).toMatchObject({
      marker: true,
      payloadType: 102,
      sequence: 65_535,
      timestamp: 0xffff_fff0,
    });
    expect([...packet!.payload]).toEqual([1, 2, 3]);
  });

  it('skips CSRCs and a header extension and strips padding', () => {
    const raw = rtpPacket({ sequence: 1, timestamp: 1 }, bytes());
    const withExtras = new Uint8Array([
      ...raw.subarray(0, 12),
      0,
      0,
      0,
      7, // one CSRC
      0xbe,
      0xde,
      0,
      1,
      0x10,
      0xff,
      0,
      0, // one-word extension
      9,
      8, // payload
      0,
      0,
      3, // three bytes of padding, count in the last byte
    ]);
    withExtras[0] = 0x80 | 0x20 | 0x10 | 0x01; // padding, extension, CC=1
    expect([...parseRtp(withExtras)!.payload]).toEqual([9, 8]);
  });

  it('rejects packets that are too short or not version 2', () => {
    expect(parseRtp(bytes(0x80, 96))).toBeUndefined();
    const v1 = rtpPacket({ sequence: 1, timestamp: 1 }, bytes(1));
    v1[0] = 0x40;
    expect(parseRtp(v1)).toBeUndefined();
  });
});

describe('depacketizeH264', () => {
  it('passes single NAL units through', () => {
    const nal = h264Nal(1);
    expect(depacketizeH264([nal])).toEqual([nal]);
  });

  it('splits a STAP-A into its NAL units', () => {
    const sps = h264Nal(7, 3);
    const pps = h264Nal(8, 2);
    expect(depacketizeH264([stapA(sps, pps)])).toEqual([sps, pps]);
  });

  it('reassembles FU-A fragments into one NAL unit with its original header', () => {
    const idr = h264Nal(5, 10, 0x11);
    expect(depacketizeH264(fuA(idr, 4))).toEqual([idr]);
  });

  it('refuses a fragmented NAL missing its start or end', () => {
    const fragments = fuA(h264Nal(5, 10), 4);
    expect(depacketizeH264(fragments.slice(1))).toBeUndefined();
    expect(depacketizeH264(fragments.slice(0, -1))).toBeUndefined();
  });

  it('refuses packetization modes it does not implement', () => {
    expect(depacketizeH264([bytes(0x60 | 25, 0, 0)])).toBeUndefined(); // STAP-B
  });
});

describe('depacketizeH265', () => {
  it('splits an aggregation packet and reassembles fragmentation units', () => {
    const vps = h265Nal(32, 3);
    const sps = h265Nal(33, 3);
    const pps = h265Nal(34, 2);
    const idr = h265Nal(19, 12, 0x22);
    expect(depacketizeH265([h265Ap(vps, sps, pps), ...h265Fu(idr, 5)])).toEqual([
      vps,
      sps,
      pps,
      idr,
    ]);
  });

  it('refuses a fragmented NAL missing a piece', () => {
    expect(depacketizeH265(h265Fu(h265Nal(1, 12), 5).slice(1))).toBeUndefined();
  });
});
