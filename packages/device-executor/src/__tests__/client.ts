import { create, type MessageInitShape } from '@bufbuild/protobuf';

import { type FsRequest, FsRequestSchema, type FsResponse } from '../generated/rbep/v1/fs_pb';
import { type Frame, FrameSchema, type Welcome } from '../generated/rbep/v1/session_pb';
import type { ExecutorServer } from '../server';
import { creditedBytes, type ServerSession } from '../session';
import { encodeFrames, FrameDecoder } from '../wire';

type Body = MessageInitShape<typeof FrameSchema>['body'];

/**
 * A minimal RBEP client for tests: it connects to a server in process over
 * the stdio binding, grants credit back as it reads, and records frames by
 * stream.
 */
export class TestClient {
  readonly session: ServerSession;
  readonly frames = new Map<number, Frame[]>();
  private readonly decoder = new FrameDecoder(() => 64 * 1024 * 1024);
  private waiters: (() => void)[] = [];
  private nextStream = 1;
  private nextId = 1n;
  ended = false;
  writes = 0;

  constructor(
    server: ExecutorServer,
    private readonly autoCredit = true,
  ) {
    this.session = server.session({
      end: () => {
        this.ended = true;
        this.wake();
      },
      write: (bytes) => {
        this.writes += 1;
        for (const frame of this.decoder.push(bytes)) this.received(frame);
      },
    });
  }

  private received(frame: Frame) {
    const list = this.frames.get(frame.stream) ?? [];
    list.push(frame);
    this.frames.set(frame.stream, list);
    if (this.autoCredit && frame.stream !== 0) {
      const size = creditedBytes(frame);
      if (size > 0) {
        this.send(frame.stream, { case: 'credit', value: { bytes: BigInt(size) } });
        this.send(0, { case: 'credit', value: { bytes: BigInt(size) } });
      }
    }
    this.wake();
  }

  private wake() {
    for (const w of this.waiters.splice(0)) w();
  }

  send(stream: number, body: Body) {
    this.session.data(encodeFrames([create(FrameSchema, { body, stream })]));
  }

  async hello(
    capabilities: string[],
    token = new Uint8Array([1]),
    maxFrameBytes = 0,
  ): Promise<Welcome> {
    this.send(0, {
      case: 'hello',
      value: {
        capabilities,
        implementation: { name: 'test', version: '0' },
        maxFrameBytes,
        token,
        versions: [{ major: 1, minor: 0 }],
      },
    });
    const frame = await this.until(0, (f) => f.body.case === 'welcome' || f.body.case === 'close');
    if (frame.body.case !== 'welcome')
      throw new Error(`refused: ${JSON.stringify(frame.body.value)}`);
    return frame.body.value;
  }

  open(body: MessageInitShape<typeof FrameSchema>['body'] & { case: 'open' }): number {
    const id = this.nextStream;
    this.nextStream += 2;
    this.send(id, body);
    return id;
  }

  async until(stream: number, match: (frame: Frame) => boolean, timeoutMs = 5000): Promise<Frame> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const found = (this.frames.get(stream) ?? []).find(match);
      if (found) return found;
      if (this.ended && stream !== 0) throw new Error('session ended');
      if (Date.now() > deadline) throw new Error(`timed out on stream ${stream}`);
      await new Promise<void>((resolve) => {
        this.waiters.push(resolve);
        setTimeout(resolve, 50);
      });
    }
  }

  /** Sends one file request and waits for its response. */
  async fs(
    stream: number,
    body: MessageInitShape<typeof FsRequestSchema>['body'],
  ): Promise<FsResponse['body']> {
    const id = this.nextId;
    this.nextId += 1n;
    const request: FsRequest = create(FsRequestSchema, { body, id });
    this.send(stream, { case: 'fsRequest', value: request });
    const frame = await this.until(
      stream,
      (f) => (f.body.case === 'fsResponse' && f.body.value.id === id) || f.body.case === 'close',
    );
    if (frame.body.case !== 'fsResponse')
      throw new Error(`stream closed: ${JSON.stringify(frame.body.value)}`);
    return frame.body.value.body;
  }

  output(stream: number): string {
    return (this.frames.get(stream) ?? [])
      .flatMap((f) =>
        f.body.case === 'execOutput' &&
        (f.body.value.body.case === 'stdout' || f.body.value.body.case === 'stderr')
          ? [Buffer.from(f.body.value.body.value).toString()]
          : [],
      )
      .join('');
  }
}
