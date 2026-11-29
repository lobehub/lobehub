import { fromBinary, toBinary } from '@bufbuild/protobuf';

import { type Frame, FrameSchema } from './generated/rbep/v1/session_pb';

/** The frame limit every peer accepts, and the value of a `max_frame_bytes` of 0 (spec §4). */
export const MIN_FRAME_BYTES = 1024 * 1024;

export class WireError extends Error {}

/** A peer's stated frame limit, with 0 read as the 1 MiB minimum. */
export const frameLimit = (stated: number): number => Math.max(stated || 0, MIN_FRAME_BYTES);

/**
 * The stdio binding, and the WebSocket binding's message body: a big-endian
 * uint32 length before each `Frame` (spec §3).
 */
export const packEncodedFrames = (bodies: Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(bodies.reduce((sum, body) => sum + 4 + body.length, 0));
  const view = new DataView(out.buffer);
  let at = 0;
  for (const body of bodies) {
    view.setUint32(at, body.length);
    out.set(body, at + 4);
    at += 4 + body.length;
  }
  return out;
};

export const encodeFrames = (frames: Frame[]): Uint8Array =>
  packEncodedFrames(frames.map((frame) => toBinary(FrameSchema, frame)));

/**
 * Encodes a sequence of frames once each and groups them into length-prefixed
 * batches whose total payload stays within `maxFrameBytes`. Throws `WireError`
 * if any single frame exceeds `maxFrameBytes`.
 */
export const encodeFrameBatches = (frames: Frame[], maxFrameBytes: number): Uint8Array[] => {
  const batches: Uint8Array[] = [];
  let batch: Uint8Array[] = [];
  let size = 0;

  for (const frame of frames) {
    const encoded = toBinary(FrameSchema, frame);
    if (encoded.length > maxFrameBytes) {
      throw new WireError(
        `refusing to send a ${encoded.length}-byte frame (limit ${maxFrameBytes})`,
      );
    }
    const length = 4 + encoded.length;
    if (batch.length > 0 && size + length > maxFrameBytes + 4 * (batch.length + 1)) {
      batches.push(packEncodedFrames(batch));
      batch = [];
      size = 0;
    }
    batch.push(encoded);
    size += length;
  }

  if (batch.length > 0) {
    batches.push(packEncodedFrames(batch));
  }
  return batches;
};

/**
 * Splits a byte stream into frames. A frame larger than `limit` ends the
 * session (spec §4), so the decoder refuses it before it buffers the body.
 */
export class FrameDecoder {
  private buffered: Uint8Array = new Uint8Array(0);

  constructor(private readonly limit: () => number) {}

  push(chunk: Uint8Array): Frame[] {
    this.buffered = this.buffered.length === 0 ? chunk : concat(this.buffered, chunk);
    const frames: Frame[] = [];
    while (this.buffered.length >= 4) {
      const view = new DataView(this.buffered.buffer, this.buffered.byteOffset, 4);
      const length = view.getUint32(0);
      if (length > this.limit()) {
        throw new WireError(`frame of ${length} bytes exceeds the limit of ${this.limit()}`);
      }
      if (this.buffered.length < 4 + length) break;
      frames.push(fromBinary(FrameSchema, this.buffered.subarray(4, 4 + length)));
      this.buffered = this.buffered.subarray(4 + length);
    }
    return frames;
  }

  /** A WebSocket message holds whole frames only: none may span two messages (spec §3). */
  message(data: Uint8Array): Frame[] {
    if (this.buffered.length > 0) throw new WireError('a frame spans two WebSocket messages');
    const frames = this.push(data);
    if (this.buffered.length > 0) {
      this.buffered = new Uint8Array(0);
      throw new WireError('a WebSocket message ends inside a frame');
    }
    return frames;
  }
}

const concat = (a: Uint8Array, b: Uint8Array) => {
  const out = new Uint8Array(a.length + b.length);
  out.set(a);
  out.set(b, a.length);
  return out;
};
