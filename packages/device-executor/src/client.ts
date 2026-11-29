import { create, type MessageInitShape, toBinary } from '@bufbuild/protobuf';

import {
  type ExecInputSchema,
  type ExecOutput,
  type ExecStart,
  ExecStartSchema,
} from './generated/rbep/v1/exec_pb';
import { FsRequestSchema, FsResponseSchema } from './generated/rbep/v1/fs_pb';
import { type Frame, FrameSchema, StatusCode, type Welcome } from './generated/rbep/v1/session_pb';
import { PROTOCOL_MAJOR, PROTOCOL_MINOR, SessionClosed } from './session';
import { FrameDecoder, frameLimit, packEncodedFrames, WireError } from './wire';

const PING_INTERVAL_MS = 15_000;
const MISSED_PONGS = 3;

export type ClientFrameBody = MessageInitShape<typeof FrameSchema>['body'];

const creditedBytes = (frame: Frame): number => {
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

export interface ClientSessionOptions {
  /** Capabilities to request in `Hello`. */
  capabilities: string[];
  /** Ends the underlying transport. */
  end: () => void;
  /** Called once when the session ends. */
  ended?: (reason: { code: StatusCode; message: string }) => void;
  implementation: { name: string; version: string };
  maxFrameBytes?: number;
  /** Session token presented in `Hello`. */
  token: Uint8Array;
  /** Writes length-prefixed frames to the transport. */
  write: (bytes: Uint8Array) => void;
}

export interface ExecStreamHandlers {
  onClose?: (reason: { code: StatusCode; message: string }) => void;
  onOutput: (output: ExecOutput) => void;
}

export interface ExecStreamHandle {
  close: (code?: StatusCode, message?: string) => void;
  readonly id: number;
  resize: (rows: number, cols: number) => Promise<void>;
  sendInput: (
    body: MessageInitShape<typeof FrameSchema>['body'] & { case: 'execInput' },
  ) => Promise<void>;
  sendStdin: (data: Uint8Array) => Promise<void>;
  sendStdinEof: () => Promise<void>;
  signal: (name: string) => Promise<void>;
}

interface ClientStream {
  closedBySelf: boolean;
  onClose?: (reason: { code: StatusCode; message: string }) => void;
  onFrame: (frame: Frame) => void;
  recvRemaining: number;
  sendAvailable: number;
}

interface SendWaiter {
  bytes: number;
  reject: (error: Error) => void;
  resolve: () => void;
  stream: ClientStream;
}

/**
 * The client side of one RBEP v1 session over a byte transport (stdio via
 * `data`, or WebSocket binary messages via `message`).
 */
export class ClientSession {
  private readonly decoder: FrameDecoder;
  private readonly streams = new Map<number, ClientStream>();
  private readonly sendWaiters: SendWaiter[] = [];
  private readonly pendingCredit = new Map<number, number>();
  private outbox: Frame[] = [];
  private flushScheduled = false;
  private nextStreamId = 1;
  private peerFrameLimit = frameLimit(0);
  private sessionSendAvailable = 0;
  private sessionRecvRemaining: number;
  private welcomeValue?: Welcome;
  private welcomeResolve?: (welcome: Welcome) => void;
  private welcomeReject?: (error: Error) => void;
  private ended = false;
  private missedPongs = 0;
  private pinger?: NodeJS.Timeout;

  constructor(private readonly options: ClientSessionOptions) {
    this.decoder = new FrameDecoder(() => this.ownFrameLimit);
    this.sessionRecvRemaining = 2 * this.ownFrameLimit;
  }

  private get ownFrameLimit() {
    return frameLimit(this.options.maxFrameBytes ?? 0);
  }

  get welcome(): Welcome | undefined {
    return this.welcomeValue;
  }

  /** Sends `Hello` on stream 0 and resolves with `Welcome`. */
  connect(): Promise<Welcome> {
    if (this.ended) return Promise.reject(new SessionClosed('session already ended'));
    const promise = new Promise<Welcome>((resolve, reject) => {
      this.welcomeResolve = resolve;
      this.welcomeReject = reject;
    });
    this.enqueue(
      create(FrameSchema, {
        body: {
          case: 'hello',
          value: {
            capabilities: this.options.capabilities,
            extensions: [],
            implementation: this.options.implementation,
            maxFrameBytes: this.ownFrameLimit,
            token: this.options.token,
            versions: [{ major: PROTOCOL_MAJOR, minor: PROTOCOL_MINOR }],
          },
        },
        stream: 0,
      }),
    );
    return promise;
  }

  /** Feeds bytes from a stream transport (stdio). */
  data(chunk: Uint8Array) {
    this.receive(() => this.decoder.push(chunk));
  }

  /** Feeds one WebSocket binary message. */
  message(data: Uint8Array) {
    this.receive(() => this.decoder.message(data));
  }

  /** Notifies that the transport closed. */
  transportEnded() {
    this.finish(StatusCode.UNAVAILABLE, 'transport ended', false);
  }

  /** Opens an exec stream and returns a handle for sending stdin/resize/signals. */
  openExec(
    start: MessageInitShape<typeof ExecStartSchema>,
    handlers: ExecStreamHandlers,
  ): ExecStreamHandle {
    if (this.ended) throw new SessionClosed('session ended');
    if (!this.welcomeValue) throw new Error('cannot open stream before Welcome');
    const id = this.nextStreamId;
    this.nextStreamId += 2;
    const stream: ClientStream = {
      closedBySelf: false,
      onClose: handlers.onClose,
      onFrame: (frame) => {
        if (frame.body.case === 'execOutput') handlers.onOutput(frame.body.value);
      },
      recvRemaining: this.ownFrameLimit,
      sendAvailable: this.peerFrameLimit,
    };
    this.streams.set(id, stream);
    this.enqueue(
      create(FrameSchema, {
        body: {
          case: 'open',
          value: { kind: { case: 'exec', value: create(ExecStartSchema, start) as ExecStart } },
        },
        stream: id,
      }),
    );

    const sendExec = (body: MessageInitShape<typeof ExecInputSchema>['body']) =>
      this.sendOnStream(id, stream, { case: 'execInput', value: { body } });

    return {
      close: (code = StatusCode.OK, message = '') => {
        if (stream.closedBySelf || !this.streams.has(id)) return;
        stream.closedBySelf = true;
        this.streams.delete(id);
        this.rejectWaitersFor(stream, new SessionClosed('stream closed'));
        this.enqueue(
          create(FrameSchema, { body: { case: 'close', value: { code, message } }, stream: id }),
        );
      },
      id,
      resize: (rows, cols) => sendExec({ case: 'resize', value: { cols, rows } }),
      sendInput: (body) => this.sendOnStream(id, stream, body),
      sendStdin: (data) => sendExec({ case: 'stdin', value: data }),
      sendStdinEof: () => sendExec({ case: 'stdinEof', value: true }),
      signal: (name) => sendExec({ case: 'signal', value: name }),
    };
  }

  close(code = StatusCode.OK, message = '') {
    this.finish(code, message, true);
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
      this.dispatch(frame);
    }
  }

  private dispatch(frame: Frame) {
    if (!this.welcomeValue) {
      if (frame.stream === 0 && frame.body.case === 'welcome') {
        this.welcomeValue = frame.body.value;
        this.peerFrameLimit = frameLimit(this.welcomeValue.maxFrameBytes);
        this.sessionSendAvailable = 2 * this.peerFrameLimit;
        this.pinger = setInterval(() => this.ping(), PING_INTERVAL_MS);
        this.pinger.unref?.();
        this.welcomeResolve?.(this.welcomeValue);
        this.welcomeResolve = undefined;
        this.welcomeReject = undefined;
        return;
      }
      if (frame.stream === 0 && frame.body.case === 'close') {
        const msg = frame.body.value.message || `refused (${frame.body.value.code})`;
        this.finish(frame.body.value.code, msg, false);
        return;
      }
      this.finish(StatusCode.INVALID, 'expected Welcome on stream 0');
      return;
    }

    if (frame.stream === 0) {
      this.sessionFrame(frame);
      return;
    }

    const stream = this.streams.get(frame.stream);
    if (!stream) return;

    switch (frame.body.case) {
      case 'credit': {
        stream.sendAvailable += Number(frame.body.value.bytes);
        this.drainSendWaiters();
        return;
      }
      case 'close': {
        this.streams.delete(frame.stream);
        this.rejectWaitersFor(stream, new SessionClosed('stream closed'));
        stream.onClose?.({ code: frame.body.value.code, message: frame.body.value.message });
        return;
      }
      default: {
        const bytes = creditedBytes(frame);
        if (bytes > 0) {
          if (bytes > stream.recvRemaining || bytes > this.sessionRecvRemaining) {
            this.finish(StatusCode.INVALID, 'peer exceeded credit');
            return;
          }
          stream.recvRemaining -= bytes;
          this.sessionRecvRemaining -= bytes;
          this.pendingCredit.set(frame.stream, (this.pendingCredit.get(frame.stream) ?? 0) + bytes);
          this.pendingCredit.set(0, (this.pendingCredit.get(0) ?? 0) + bytes);
          this.scheduleFlush();
        }
        stream.onFrame(frame);
      }
    }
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
            body: { case: 'pong', value: { timestampMs: frame.body.value.timestampMs } },
            stream: 0,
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

  private async sendOnStream(id: number, stream: ClientStream, body: ClientFrameBody) {
    if (this.ended || stream.closedBySelf || !this.streams.has(id)) return;
    const frame = create(FrameSchema, { body, stream: id });
    const bytes = creditedBytes(frame);
    if (bytes > 0) {
      await this.acquireCredit(stream, bytes);
      if (this.ended || stream.closedBySelf || !this.streams.has(id)) return;
    }
    this.enqueue(frame);
  }

  /** Atomically acquires both stream and session send credit without partial deduction. */
  private acquireCredit(stream: ClientStream, bytes: number): Promise<void> {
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
    return new Promise<void>((resolve, reject) => {
      this.sendWaiters.push({ bytes, reject, resolve, stream });
    });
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

  private rejectWaitersFor(stream: ClientStream, error: Error) {
    for (let i = this.sendWaiters.length - 1; i >= 0; i -= 1) {
      if (this.sendWaiters[i].stream === stream) {
        const [w] = this.sendWaiters.splice(i, 1);
        w.reject(error);
      }
    }
  }

  private ping() {
    if (this.missedPongs >= MISSED_PONGS) {
      this.finish(StatusCode.UNAVAILABLE, `${MISSED_PONGS} pings were not answered`);
      return;
    }
    this.missedPongs += 1;
    this.enqueue(
      create(FrameSchema, {
        body: { case: 'ping', value: { timestampMs: BigInt(Date.now()) } },
        stream: 0,
      }),
    );
  }

  private enqueue(frame: Frame) {
    if (this.ended) return;
    this.outbox.push(frame);
    this.scheduleFlush();
  }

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

  private finish(code: StatusCode, message: string, tell = true) {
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
    const err = new SessionClosed(message || `session closed (${code})`);
    if (this.welcomeReject) {
      this.welcomeReject(err);
      this.welcomeResolve = undefined;
      this.welcomeReject = undefined;
    }
    for (const w of this.sendWaiters.splice(0)) w.reject(err);
    const reason = { code, message };
    for (const stream of this.streams.values()) stream.onClose?.(reason);
    this.streams.clear();
    this.options.ended?.(reason);
    this.options.end();
  }
}
