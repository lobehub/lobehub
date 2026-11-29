import { create, toBinary } from '@bufbuild/protobuf';

import { FsRequestSchema, FsResponseSchema } from './generated/rbep/v1/fs_pb';
import {
  type Frame,
  FrameSchema,
  type Hello,
  StatusCode,
  type StreamOpen,
} from './generated/rbep/v1/session_pb';
import { FrameDecoder, frameLimit, packEncodedFrames, WireError } from './wire';

export const PROTOCOL_MAJOR = 1;
export const PROTOCOL_MINOR = 0;

/** Spec §4: liveness. */
const PING_INTERVAL_MS = 15_000;
const MISSED_PONGS = 3;

export type FrameBody = Frame['body'];

/** Bytes a frame counts against credit (spec §4); control frames count nothing. */
export const creditedBytes = (frame: Frame): number => {
  const { body } = frame;
  switch (body.case) {
    case 'execInput': {
      return body.value.body.case === 'stdin' ? body.value.body.value.length : 0;
    }
    case 'execOutput': {
      const out = body.value.body;
      return out.case === 'stdout' || out.case === 'stderr' ? out.value.length : 0;
    }
    case 'fsRequest': {
      // The encoded size of the request itself, not of the frame around it:
      // both sides must count the same bytes or credit drifts.
      return toBinary(FsRequestSchema, body.value).length;
    }
    case 'fsResponse': {
      return toBinary(FsResponseSchema, body.value).length;
    }
    default: {
      return 0;
    }
  }
};

export class SessionClosed extends Error {}

/** What a stream handler sees of its stream. */
export interface StreamContext {
  /** Ends the stream with a status; later sends are dropped. */
  close: (code: StatusCode, message?: string) => void;
  /** The capabilities granted for the session. */
  readonly granted: ReadonlySet<string>;
  readonly id: number;
  /** This server's frame limit: no frame the client sends may exceed it. */
  readonly ownFrameLimit: number;
  /** The client's frame limit: no frame this server sends may exceed it. */
  readonly peerFrameLimit: number;
  /** Sends a frame body on this stream, waiting for credit when it carries data. */
  send: (body: FrameBody) => Promise<void>;
}

export interface StreamHandler {
  /** The client closed the stream, or the session ended. */
  closed: (reason: { code: StatusCode; message: string }) => void;
  /** A frame from the client on this stream, after `StreamOpen`. */
  frame: (frame: Frame) => void;
}

export interface ServerOptions {
  /** Capabilities this server has; it grants those the client asks for. */
  capabilities: string[];
  /** Checks `Hello.token` (spec §3.1); the session is refused when it fails. */
  checkToken: (token: Uint8Array) => boolean;
  /** Ends the transport. */
  end: () => void;
  /** Called once when the session ends. */
  ended?: (reason: { code: StatusCode; message: string }) => void;
  implementation: { name: string; version: string };
  /** The largest frame this server accepts. */
  maxFrameBytes?: number;
  /** Opens a handler for a stream the client opened. Throwing refuses it. */
  open: (open: StreamOpen, context: StreamContext) => StreamHandler;
  termGraceMs?: number;
  /** Writes encoded bytes to the transport. */
  write: (bytes: Uint8Array) => void;
}

interface Waiter {
  bytes: number;
  reject: (error: Error) => void;
  resolve: () => void;
  stream: OpenStream;
}

interface OpenStream {
  closedBySelf: boolean;
  handler?: StreamHandler;
  recvRemaining: number;
  sendAvailable: number;
}

/**
 * The server side of one RBEP session over a byte transport (stdio, or a
 * WebSocket whose messages the caller feeds whole through `message`).
 */
export class ServerSession {
  private readonly decoder: FrameDecoder;
  private readonly streams = new Map<number, OpenStream>();
  private sessionSendAvailable = 0;
  private sessionRecvRemaining: number;
  private readonly sendWaiters: Waiter[] = [];
  private granted = new Set<string>();
  private peerFrameLimit = frameLimit(0);
  private welcomed = false;
  private ended = false;
  private outbox: Frame[] = [];
  private flushScheduled = false;
  private pendingCredit = new Map<number, number>();
  private missedPongs = 0;
  private pinger?: NodeJS.Timeout;

  constructor(private readonly options: ServerOptions) {
    this.decoder = new FrameDecoder(() => this.ownFrameLimit);
    this.sessionRecvRemaining = initialSessionCredit(this.ownFrameLimit);
  }

  private get ownFrameLimit() {
    return frameLimit(this.options.maxFrameBytes ?? 0);
  }

  /** Bytes from a stream transport (stdio). */
  data(chunk: Uint8Array) {
    this.receive(() => this.decoder.push(chunk));
  }

  /** One WebSocket binary message. */
  message(data: Uint8Array) {
    this.receive(() => this.decoder.message(data));
  }

  /** The transport ended. */
  transportEnded() {
    this.finish(StatusCode.UNAVAILABLE, 'transport ended', false);
  }

  private receive(decode: () => Frame[]) {
    if (this.ended) return;
    let frames: Frame[];
    try {
      frames = decode();
    } catch (error) {
      this.finish(StatusCode.INVALID, error instanceof WireError ? error.message : String(error));
      return;
    }
    for (const frame of frames) {
      if (this.ended) return;
      try {
        this.dispatch(frame);
      } catch (error) {
        this.finish(StatusCode.INTERNAL, error instanceof Error ? error.message : String(error));
      }
    }
  }

  private dispatch(frame: Frame) {
    if (!this.welcomed) {
      if (frame.stream !== 0 || frame.body.case !== 'hello') {
        this.finish(StatusCode.INVALID, 'the first frame must be Hello on stream 0');
        return;
      }
      this.hello(frame.body.value);
      return;
    }
    if (frame.stream === 0) {
      this.sessionFrame(frame);
      return;
    }
    if (frame.body.case === 'open') {
      this.openStream(frame.stream, frame.body.value);
      return;
    }
    const stream = this.streams.get(frame.stream);
    if (!stream) {
      // A frame for a stream that already ended crossed its close; drop it.
      return;
    }
    switch (frame.body.case) {
      case 'credit': {
        stream.sendAvailable += Number(frame.body.value.bytes);
        this.drainSendWaiters();
        return;
      }
      case 'close': {
        this.streams.delete(frame.stream);
        this.rejectWaitersFor(stream, new SessionClosed('stream closed'));
        stream.handler?.closed({ code: frame.body.value.code, message: frame.body.value.message });
        return;
      }
      default: {
        if (!this.consumed(frame, stream)) return;
        stream.handler?.frame(frame);
      }
    }
  }

  private hello(hello: Hello) {
    const major = hello.versions.find((v) => v.major === PROTOCOL_MAJOR);
    if (!major) {
      this.finish(
        StatusCode.UNSUPPORTED,
        `no common major version (server speaks ${PROTOCOL_MAJOR})`,
      );
      return;
    }
    if (!this.options.checkToken(hello.token)) {
      this.finish(StatusCode.PERMISSION, 'session token refused');
      return;
    }
    const own = new Set(this.options.capabilities);
    this.granted = new Set(hello.capabilities.filter((c) => own.has(c)));
    this.peerFrameLimit = frameLimit(hello.maxFrameBytes);
    this.sessionSendAvailable = initialSessionCredit(this.peerFrameLimit);
    this.welcomed = true;
    this.enqueue(
      create(FrameSchema, {
        stream: 0,
        body: {
          case: 'welcome',
          value: {
            capabilities: [...this.granted],
            extensions: [],
            holdBufferBytes: 0n,
            holdMs: 0,
            implementation: this.options.implementation,
            maxFrameBytes: this.ownFrameLimit,
            termGraceMs: this.options.termGraceMs ?? 0,
            version: { major: PROTOCOL_MAJOR, minor: PROTOCOL_MINOR },
          },
        },
      }),
    );
    this.pinger = setInterval(() => this.ping(), PING_INTERVAL_MS);
    this.pinger.unref?.();
  }

  private sessionFrame(frame: Frame) {
    switch (frame.body.case) {
      case 'credit': {
        this.sessionSendAvailable += Number(frame.body.value.bytes);
        this.drainSendWaiters();
        return;
      }
      case 'ping': {
        this.enqueue(
          create(FrameSchema, {
            stream: 0,
            body: { case: 'pong', value: { timestampMs: frame.body.value.timestampMs } },
          }),
        );
        return;
      }
      case 'pong': {
        this.missedPongs = 0;
        return;
      }
      case 'close': {
        this.finish(frame.body.value.code, frame.body.value.message, false);
        return;
      }
      default: {
        this.finish(
          StatusCode.INVALID,
          `unexpected ${frame.body.case ?? 'empty'} frame on stream 0`,
        );
      }
    }
  }

  private openStream(id: number, open: StreamOpen) {
    if (id % 2 === 0 || this.streams.has(id)) {
      this.finish(StatusCode.INVALID, `stream ${id} cannot be opened by the client`);
      return;
    }
    const stream: OpenStream = {
      closedBySelf: false,
      recvRemaining: initialStreamCredit(this.ownFrameLimit),
      sendAvailable: initialStreamCredit(this.peerFrameLimit),
    };
    this.streams.set(id, stream);
    const context: StreamContext = {
      close: (code, message = '') => {
        if (stream.closedBySelf || !this.streams.has(id)) return;
        stream.closedBySelf = true;
        this.streams.delete(id);
        this.rejectWaitersFor(stream, new SessionClosed('stream closed'));
        this.enqueue(
          create(FrameSchema, { stream: id, body: { case: 'close', value: { code, message } } }),
        );
      },
      granted: this.granted,
      id,
      ownFrameLimit: this.ownFrameLimit,
      peerFrameLimit: this.peerFrameLimit,
      send: (body) => this.sendOnStream(id, stream, body),
    };
    try {
      stream.handler = this.options.open(open, context);
    } catch (error) {
      const refusal =
        error instanceof Refusal ? error : new Refusal(StatusCode.INTERNAL, String(error));
      context.close(refusal.code, refusal.message);
    }
  }

  private async sendOnStream(id: number, stream: OpenStream, body: FrameBody) {
    if (this.ended || stream.closedBySelf || !this.streams.has(id)) return;
    const frame = create(FrameSchema, { body, stream: id });
    const bytes = this.creditOf(frame);
    if (bytes > 0) {
      await this.acquireCredit(stream, bytes);
      if (this.ended || stream.closedBySelf || !this.streams.has(id)) return;
    }
    this.enqueue(frame);
  }

  private creditOf(frame: Frame): number {
    return creditedBytes(frame);
  }

  /** Atomically acquires both stream and session send credit without partial deduction. */
  private acquireCredit(stream: OpenStream, bytes: number): Promise<void> {
    const hasQueuedForStream = this.sendWaiters.some((w) => w.stream === stream);
    if (
      !hasQueuedForStream &&
      stream.sendAvailable >= bytes &&
      this.sessionSendAvailable >= bytes
    ) {
      stream.sendAvailable -= bytes;
      this.sessionSendAvailable -= bytes;
      return Promise.resolve();
    }
    return new Promise((resolve, reject) =>
      this.sendWaiters.push({ bytes, reject, resolve, stream }),
    );
  }

  private drainSendWaiters() {
    let i = 0;
    while (i < this.sendWaiters.length) {
      const w = this.sendWaiters[i];
      if (w.stream.sendAvailable >= w.bytes && this.sessionSendAvailable >= w.bytes) {
        this.sendWaiters.splice(i, 1);
        w.stream.sendAvailable -= w.bytes;
        this.sessionSendAvailable -= w.bytes;
        w.resolve();
      } else {
        i += 1;
      }
    }
  }

  private rejectWaitersFor(stream: OpenStream, error: Error) {
    for (let i = this.sendWaiters.length - 1; i >= 0; i -= 1) {
      if (this.sendWaiters[i].stream === stream) {
        const [w] = this.sendWaiters.splice(i, 1);
        w.reject(error);
      }
    }
  }

  /** Checks and returns credit for a data frame the server consumed (spec §4). */
  private consumed(frame: Frame, stream: OpenStream): boolean {
    const bytes = this.creditOf(frame);
    if (bytes <= 0) return true;
    if (bytes > stream.recvRemaining || bytes > this.sessionRecvRemaining) {
      this.finish(StatusCode.INVALID, 'peer exceeded credit');
      return false;
    }
    stream.recvRemaining -= bytes;
    this.sessionRecvRemaining -= bytes;
    this.pendingCredit.set(frame.stream, (this.pendingCredit.get(frame.stream) ?? 0) + bytes);
    this.pendingCredit.set(0, (this.pendingCredit.get(0) ?? 0) + bytes);
    this.scheduleFlush();
    return true;
  }

  private ping() {
    if (this.missedPongs >= MISSED_PONGS) {
      this.finish(StatusCode.UNAVAILABLE, `${MISSED_PONGS} pings were not answered`);
      return;
    }
    this.missedPongs += 1;
    this.enqueue(
      create(FrameSchema, {
        stream: 0,
        body: { case: 'ping', value: { timestampMs: BigInt(Date.now()) } },
      }),
    );
  }

  private enqueue(frame: Frame) {
    if (this.ended) return;
    this.outbox.push(frame);
    this.scheduleFlush();
  }

  /**
   * Frames queued in one turn of the event loop leave in one write, which on
   * the WebSocket binding is one message (spec §3).
   */
  private scheduleFlush() {
    if (this.flushScheduled) return;
    this.flushScheduled = true;
    setImmediate(() => this.flush());
  }

  private flush() {
    this.flushScheduled = false;
    if (this.ended) return;
    for (const [streamId, bytes] of this.pendingCredit) {
      if (streamId === 0) {
        this.sessionRecvRemaining += bytes;
      } else {
        const stream = this.streams.get(streamId);
        if (stream) stream.recvRemaining += bytes;
      }
      this.outbox.push(
        create(FrameSchema, {
          body: { case: 'credit', value: { bytes: BigInt(bytes) } },
          stream: streamId,
        }),
      );
    }
    this.pendingCredit.clear();
    if (this.outbox.length === 0) return;
    const limit = this.peerFrameLimit;
    let batch: Uint8Array[] = [];
    let size = 0;
    for (const frame of this.outbox.splice(0)) {
      const encoded = toBinary(FrameSchema, frame);
      const length = 4 + encoded.length;
      if (encoded.length > limit) {
        // A handler built a frame the client cannot accept; that is a bug here.
        this.finish(StatusCode.INTERNAL, `refusing to send a ${encoded.length}-byte frame`);
        return;
      }
      if (batch.length > 0 && size + length > limit + 4 * (batch.length + 1)) {
        this.options.write(packEncodedFrames(batch));
        batch = [];
        size = 0;
      }
      batch.push(encoded);
      size += length;
    }
    if (batch.length > 0) this.options.write(packEncodedFrames(batch));
  }

  /** Ends the session, telling the client why unless the transport is gone. */
  finish(code: StatusCode, message: string, tell = true) {
    if (this.ended) return;
    if (tell) {
      this.outbox.push(
        create(FrameSchema, { body: { case: 'close', value: { code, message } }, stream: 0 }),
      );
      this.flushScheduled = false;
      this.flush();
    }
    this.ended = true;
    clearInterval(this.pinger);
    const reason = { code, message };
    for (const stream of this.streams.values()) {
      stream.handler?.closed(reason);
    }
    this.streams.clear();
    this.sendWaiters.splice(0).forEach((w) => w.reject(new SessionClosed(message)));
    this.options.ended?.(reason);
    this.options.end();
  }
}

/** Thrown by `open` to refuse a stream with a status. */
export class Refusal extends Error {
  constructor(
    readonly code: StatusCode,
    message: string,
  ) {
    super(message);
  }
}

const initialStreamCredit = (frameBytes: number) => frameBytes;
const initialSessionCredit = (frameBytes: number) => 2 * frameBytes;
