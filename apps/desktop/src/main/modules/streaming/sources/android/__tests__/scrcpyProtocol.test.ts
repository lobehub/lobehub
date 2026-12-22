import { describe, expect, it } from 'vitest';

import {
  encodeKeycode,
  encodeResetVideo,
  encodeScroll,
  encodeSetClipboard,
  encodeTouch,
  isParameterSet,
  MOTION_ACTION,
  POINTER_ID_GENERIC_FINGER,
  ScrcpyVideoDemuxer,
  serverArguments,
  splitAnnexB,
  toAvcc,
} from '../scrcpyProtocol';

const u32 = (value: number) => {
  const buffer = Buffer.alloc(4);
  buffer.writeUInt32BE(value);
  return buffer;
};

const frameHeader = (ptsAndFlags: bigint, size: number) => {
  const buffer = Buffer.alloc(12);
  buffer.writeBigUInt64BE(ptsAndFlags);
  buffer.writeUInt32BE(size, 8);
  return buffer;
};

const sessionHeader = (width: number, height: number) => {
  const buffer = Buffer.alloc(12);
  buffer.writeUInt32BE(0x80_00_00_00);
  buffer.writeUInt32BE(width, 4);
  buffer.writeUInt32BE(height, 8);
  return buffer;
};

describe('ScrcpyVideoDemuxer', () => {
  const config = Buffer.from([0, 0, 0, 1, 0x67, 1, 2, 0, 0, 0, 1, 0x68, 3]);
  const frame = Buffer.from([0, 0, 0, 1, 0x65, 9, 9, 9]);
  const stream = Buffer.concat([
    Buffer.from([0]), // dummy byte
    u32(0x68_32_36_34), // h264
    sessionHeader(1080, 2400),
    frameHeader(1n << 62n, config.length),
    config,
    frameHeader((1n << 61n) | 33_333n, frame.length),
    frame,
  ]);

  it('parses the codec, the session size, config packets and keyframes', () => {
    const demuxer = new ScrcpyVideoDemuxer({ dummyByte: true });
    expect(demuxer.push(stream)).toEqual([
      { codec: 'h264', type: 'codec' },
      { height: 2400, type: 'session', width: 1080 },
      { config: true, data: config, key: false, pts: undefined, type: 'packet' },
      { config: false, data: frame, key: true, pts: 33_333, type: 'packet' },
    ]);
  });

  it('gives the same messages when the bytes arrive one at a time', () => {
    const demuxer = new ScrcpyVideoDemuxer({ dummyByte: true });
    const events = [...stream].flatMap((byte) => demuxer.push(Buffer.from([byte])));
    expect(events.map((event) => event.type)).toEqual(['codec', 'session', 'packet', 'packet']);
    expect(events.at(-1)).toMatchObject({ data: frame, key: true, pts: 33_333 });
  });

  it('reports a stream the server disabled, and an error code', () => {
    expect(new ScrcpyVideoDemuxer({ dummyByte: false }).push(u32(1))).toEqual([
      { error: true, type: 'disabled' },
    ]);
  });

  it('rejects a codec it cannot send and a corrupt length', () => {
    expect(() => new ScrcpyVideoDemuxer({ dummyByte: false }).push(u32(0x00_61_76_31))).toThrow(
      /unsupported video codec/,
    );
    const demuxer = new ScrcpyVideoDemuxer({ dummyByte: false });
    expect(() => demuxer.push(Buffer.concat([u32(0x68_32_36_34), frameHeader(0n, 0)]))).toThrow(
      /invalid packet length/,
    );
  });
});

describe('Annex-B handling', () => {
  it('splits on 3- and 4-byte start codes and rebuilds AVCC', () => {
    const nals = splitAnnexB(Buffer.from([0, 0, 0, 1, 0x67, 1, 0, 0, 1, 0x68, 2, 3]));
    expect(nals).toEqual([Buffer.from([0x67, 1]), Buffer.from([0x68, 2, 3])]);
    expect(toAvcc(nals)).toEqual(Buffer.from([0, 0, 0, 2, 0x67, 1, 0, 0, 0, 3, 0x68, 2, 3]));
  });

  it('recognises parameter sets', () => {
    expect(isParameterSet('h264', Buffer.from([0x67]))).toBe(true);
    expect(isParameterSet('h264', Buffer.from([0x68]))).toBe(true);
    expect(isParameterSet('h264', Buffer.from([0x65]))).toBe(false);
    expect(isParameterSet('h265', Buffer.from([0x40, 1]))).toBe(true); // VPS
    expect(isParameterSet('h265', Buffer.from([0x26, 1]))).toBe(false); // IDR
  });
});

describe('control messages', () => {
  const position = { height: 2400, width: 1080, x: 540, y: 1200 };

  it('lays out a touch as scrcpy expects (32 bytes)', () => {
    const message = encodeTouch(MOTION_ACTION.down, POINTER_ID_GENERIC_FINGER, position, 1);
    expect(message.length).toBe(32);
    expect(message[0]).toBe(2);
    expect(message[1]).toBe(0);
    expect(message.readBigInt64BE(2)).toBe(-2n);
    expect(message.readInt32BE(10)).toBe(540);
    expect(message.readInt32BE(14)).toBe(1200);
    expect(message.readUInt16BE(18)).toBe(1080);
    expect(message.readUInt16BE(20)).toBe(2400);
    expect(message.readUInt16BE(22)).toBe(0xff_ff);
    expect(message.readUInt32BE(24)).toBe(0);
    expect(message.readUInt32BE(28)).toBe(0);
  });

  it('lays out key, scroll, clipboard and reset messages', () => {
    expect(encodeKeycode(1, 4, 1)).toEqual(Buffer.from([0, 1, 0, 0, 0, 4, 0, 0, 0, 0, 0, 0, 0, 1]));
    const scroll = encodeScroll(position, 0, -1);
    expect(scroll.length).toBe(21);
    expect(scroll.readInt16BE(13)).toBe(0);
    expect(scroll.readInt16BE(15)).toBe(-2048); // -1/16 of full scale
    const clipboard = encodeSetClipboard(7n, '你好', true);
    expect(clipboard[0]).toBe(9);
    expect(clipboard.readBigUInt64BE(1)).toBe(7n);
    expect(clipboard[9]).toBe(1);
    expect(clipboard.readUInt32BE(10)).toBe(6);
    expect(clipboard.subarray(14).toString('utf8')).toBe('你好');
    expect(encodeResetVideo()).toEqual(Buffer.from([17]));
  });

  it('starts the server version it speaks, over a forward tunnel, without audio', () => {
    const args = serverArguments({
      bitRate: 8_000_000,
      codec: 'h264',
      maxFps: 60,
      maxSize: 1920,
      scid: '0abc1234',
    });
    expect(args[0]).toBe('5.1');
    expect(args).toEqual(
      expect.arrayContaining([
        'scid=0abc1234',
        'tunnel_forward=true',
        'audio=false',
        'video_codec=h264',
        'video_bit_rate=8000000',
        'max_size=1920',
      ]),
    );
  });
});
