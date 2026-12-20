// The wire format of scrcpy-server (https://github.com/Genymobile/scrcpy, Apache-2.0), pinned to
// SCRCPY_SERVER_VERSION: the server refuses a client that announces another version. Pure functions
// only, so the byte layouts are unit-tested without a phone.

/** The server jar this client speaks to; bump together with its digest in `scrcpyServer.ts`. */
export const SCRCPY_SERVER_VERSION = '5.1';

const CODEC_IDS = { 0x68_32_36_34: 'h264', 0x68_32_36_35: 'h265' } as const;
export type ScrcpyVideoCodec = (typeof CODEC_IDS)[keyof typeof CODEC_IDS];

const PACKET_FLAG_SESSION = 1n << 63n;
const PACKET_FLAG_CONFIG = 1n << 62n;
const PACKET_FLAG_KEY_FRAME = 1n << 61n;
const PTS_MASK = PACKET_FLAG_KEY_FRAME - 1n;
/** The client's own cap (`SC_PACKET_MAX_SIZE`): a larger length means the stream is out of sync. */
const MAX_PACKET_SIZE = 1 << 24;

export type ScrcpyVideoEvent =
  | { codec: ScrcpyVideoCodec; type: 'codec' }
  /** The server could not encode (`error`) or explicitly disabled video. */
  | { error: boolean; type: 'disabled' }
  /** A new encoding session: the size changed (rotation) or the encoder was reset. */
  | { height: number; type: 'session'; width: number }
  /** `config` packets hold parameter sets only; `pts` is absent on them. */
  | { config: boolean; data: Buffer; key: boolean; pts?: number; type: 'packet' };

/**
 * Splits the video socket's byte stream into scrcpy's messages. The first socket of a forward
 * tunnel starts with one dummy byte; then come the codec id (4 bytes), and 12-byte headers each
 * followed, for a frame, by its payload. A session header has its top bit set and carries the size.
 */
export class ScrcpyVideoDemuxer {
  private chunks: Buffer[] = [];
  private buffered = 0;
  private state: 'dummy' | 'codec' | 'header' | 'payload';
  private pending?: { config: boolean; key: boolean; pts?: number; size: number };

  constructor(options: { dummyByte: boolean }) {
    this.state = options.dummyByte ? 'dummy' : 'codec';
  }

  /** Feeds bytes read from the socket; returns every message they complete, in order. */
  push(chunk: Buffer): ScrcpyVideoEvent[] {
    this.chunks.push(chunk);
    this.buffered += chunk.length;
    const events: ScrcpyVideoEvent[] = [];
    for (;;) {
      const event = this.next();
      if (event === undefined) return events;
      if (event !== null) events.push(event);
    }
  }

  /** One step of the state machine: an event, `null` for a step without one, or `undefined` when
   * more bytes are needed. */
  private next(): ScrcpyVideoEvent | null | undefined {
    switch (this.state) {
      case 'dummy': {
        if (!this.take(1)) return undefined;
        this.state = 'codec';
        return null;
      }
      case 'codec': {
        const bytes = this.take(4);
        if (!bytes) return undefined;
        const id = bytes.readUInt32BE(0);
        if (id === 0 || id === 1) return { error: id === 1, type: 'disabled' };
        const codec = CODEC_IDS[id as keyof typeof CODEC_IDS];
        if (!codec) throw new Error(`scrcpy: unsupported video codec 0x${id.toString(16)}`);
        this.state = 'header';
        return { codec, type: 'codec' };
      }
      case 'header': {
        const header = this.take(12);
        if (!header) return undefined;
        const ptsAndFlags = header.readBigUInt64BE(0);
        if (ptsAndFlags & PACKET_FLAG_SESSION) {
          return { height: header.readUInt32BE(8), type: 'session', width: header.readUInt32BE(4) };
        }
        const size = header.readUInt32BE(8);
        if (size === 0 || size > MAX_PACKET_SIZE) {
          throw new Error(`scrcpy: invalid packet length ${size}`);
        }
        const config = (ptsAndFlags & PACKET_FLAG_CONFIG) !== 0n;
        this.pending = {
          config,
          key: (ptsAndFlags & PACKET_FLAG_KEY_FRAME) !== 0n,
          pts: config ? undefined : Number(ptsAndFlags & PTS_MASK),
          size,
        };
        this.state = 'payload';
        return null;
      }
      case 'payload': {
        const pending = this.pending!;
        const data = this.take(pending.size);
        if (!data) return undefined;
        this.pending = undefined;
        this.state = 'header';
        return { config: pending.config, data, key: pending.key, pts: pending.pts, type: 'packet' };
      }
    }
  }

  /** The next `count` bytes as one Buffer, or undefined while fewer are buffered. */
  private take(count: number): Buffer | undefined {
    if (this.buffered < count) return undefined;
    const joined = this.chunks.length === 1 ? this.chunks[0] : Buffer.concat(this.chunks);
    const taken = joined.subarray(0, count);
    const rest = joined.subarray(count);
    this.chunks = rest.length > 0 ? [rest] : [];
    this.buffered = rest.length;
    return taken;
  }
}

/** The NAL units of an Annex-B byte stream (3- or 4-byte start codes), without their start codes. */
export const splitAnnexB = (data: Buffer): Buffer[] => {
  const starts: Array<{ at: number; length: number }> = [];
  for (let index = 0; index + 2 < data.length; index++) {
    if (data[index] !== 0 || data[index + 1] !== 0) continue;
    if (data[index + 2] === 1) {
      starts.push({ at: index, length: 3 });
      index += 2;
    } else if (data[index + 2] === 0 && data[index + 3] === 1) {
      starts.push({ at: index, length: 4 });
      index += 3;
    }
  }
  return starts
    .map(({ at, length }, position) =>
      data.subarray(at + length, starts[position + 1]?.at ?? data.length),
    )
    .filter((nal) => nal.length > 0);
};

/** Whether a NAL unit is a parameter set: SPS/PPS for H.264, VPS/SPS/PPS for H.265. */
export const isParameterSet = (codec: ScrcpyVideoCodec, nal: Buffer) => {
  if (codec === 'h264') {
    const type = nal[0] & 0x1f;
    return type === 7 || type === 8;
  }
  const type = (nal[0] >> 1) & 0x3f;
  return type >= 32 && type <= 34;
};

/** NAL units as an AVCC access unit: each prefixed by its 4-byte big-endian length. */
export const toAvcc = (nalUnits: Buffer[]): Buffer => {
  const out = Buffer.alloc(nalUnits.reduce((sum, nal) => sum + 4 + nal.length, 0));
  let offset = 0;
  for (const nal of nalUnits) {
    out.writeUInt32BE(nal.length, offset);
    nal.copy(out, offset + 4);
    offset += 4 + nal.length;
  }
  return out;
};

// Control messages (client → server), byte layouts from scrcpy's app/src/control_msg.c.

const TYPE_INJECT_KEYCODE = 0;
const TYPE_INJECT_TOUCH_EVENT = 2;
const TYPE_INJECT_SCROLL_EVENT = 3;
const TYPE_SET_CLIPBOARD = 9;
const TYPE_RESET_VIDEO = 17;

export const MOTION_ACTION = { down: 0, move: 2, up: 1 } as const;
export const KEY_ACTION = { down: 0, up: 1 } as const;

/** scrcpy's ids for touches that do not come from a mouse; the server maps them to pointers. */
export const POINTER_ID_GENERIC_FINGER = -2n;
export const POINTER_ID_VIRTUAL_FINGER = -3n;

/** `sc_float_to_u16fp`: [0, 1] as 16-bit fixed point, 1.0 saturating to 0xffff. */
const toU16fp = (value: number) =>
  Math.min(0xff_ff, Math.round(Math.min(1, Math.max(0, value)) * 0x1_00_00));

/** `sc_float_to_i16fp`: [-1, 1] as signed 16-bit fixed point. */
const toI16fp = (value: number) =>
  Math.max(-0x80_00, Math.min(0x7f_ff, Math.round(Math.min(1, Math.max(-1, value)) * 0x80_00)));

export interface ScrcpyPosition {
  /** The video size the coordinates refer to: the server drops events for a size it no longer has. */
  height: number;
  width: number;
  x: number;
  y: number;
}

const writePosition = (buffer: Buffer, offset: number, position: ScrcpyPosition) => {
  buffer.writeInt32BE(Math.round(position.x), offset);
  buffer.writeInt32BE(Math.round(position.y), offset + 4);
  buffer.writeUInt16BE(position.width, offset + 8);
  buffer.writeUInt16BE(position.height, offset + 10);
};

export const encodeTouch = (
  action: (typeof MOTION_ACTION)[keyof typeof MOTION_ACTION],
  pointerId: bigint,
  position: ScrcpyPosition,
  pressure: number,
): Buffer => {
  const buffer = Buffer.alloc(32);
  buffer[0] = TYPE_INJECT_TOUCH_EVENT;
  buffer[1] = action;
  buffer.writeBigInt64BE(pointerId, 2);
  writePosition(buffer, 10, position);
  buffer.writeUInt16BE(toU16fp(pressure), 22);
  // action_button and buttons stay 0: a finger, not a mouse.
  return buffer;
};

export const encodeKeycode = (
  action: (typeof KEY_ACTION)[keyof typeof KEY_ACTION],
  keycode: number,
  metaState = 0,
): Buffer => {
  const buffer = Buffer.alloc(14);
  buffer[0] = TYPE_INJECT_KEYCODE;
  buffer[1] = action;
  buffer.writeUInt32BE(keycode, 2);
  buffer.writeUInt32BE(0, 6); // repeat
  buffer.writeUInt32BE(metaState, 10);
  return buffer;
};

/** Scroll amounts in wheel "clicks", clamped to [-16, 16] as the server expects. */
export const encodeScroll = (
  position: ScrcpyPosition,
  hscroll: number,
  vscroll: number,
): Buffer => {
  const buffer = Buffer.alloc(21);
  buffer[0] = TYPE_INJECT_SCROLL_EVENT;
  writePosition(buffer, 1, position);
  buffer.writeInt16BE(toI16fp(hscroll / 16), 13);
  buffer.writeInt16BE(toI16fp(vscroll / 16), 15);
  return buffer;
};

/** Sets the phone's clipboard; with `paste` it also pastes into the focused field (any language). */
export const encodeSetClipboard = (sequence: bigint, text: string, paste: boolean): Buffer => {
  const utf8 = Buffer.from(text, 'utf8');
  const buffer = Buffer.alloc(14 + utf8.length);
  buffer[0] = TYPE_SET_CLIPBOARD;
  buffer.writeBigUInt64BE(sequence, 1);
  buffer[9] = paste ? 1 : 0;
  buffer.writeUInt32BE(utf8.length, 10);
  utf8.copy(buffer, 14);
  return buffer;
};

/** Restarts the encoder: a new session header, parameter sets and a keyframe follow. */
export const encodeResetVideo = (): Buffer => Buffer.from([TYPE_RESET_VIDEO]);

/** The server's command-line options, `key=value` after the version. */
export const serverArguments = (options: {
  bitRate: number;
  codec: ScrcpyVideoCodec;
  maxFps: number;
  maxSize: number;
  scid: string;
}): string[] => [
  SCRCPY_SERVER_VERSION,
  `scid=${options.scid}`,
  'log_level=info',
  'tunnel_forward=true',
  'audio=false',
  'control=true',
  'send_device_meta=false',
  `video_codec=${options.codec}`,
  `video_bit_rate=${options.bitRate}`,
  `max_size=${options.maxSize}`,
  `max_fps=${options.maxFps}`,
  // Keeps the phone awake while plugged in and streamed; restored when the server exits.
  'stay_awake=true',
  'clipboard_autosync=false',
];
