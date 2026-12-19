import {
  CLIPBOARD_MAX_BYTES,
  type ClipboardContent,
  ClipboardReceiver,
  type ClipboardWire,
  encodeContent,
  encodeMessage,
} from './transfer';

/** A clipboard the publisher can read and write: the Mac's own, or a Simulator's. */
export interface ClipboardBackend {
  /** Undefined when it holds nothing that can be sent. */
  read: () => Promise<ClipboardContent | undefined>;
  write: (content: ClipboardContent) => Promise<void>;
}

const MAX_ERROR_LENGTH = 500;
const errorText = (error: unknown) =>
  String((error as Error)?.message ?? error).slice(0, MAX_ERROR_LENGTH);

/**
 * The publisher's end of the clipboard channel: puts what the viewer sends on the clipboard of the
 * source being streamed, and sends that clipboard back when asked. Nothing moves on its own.
 */
export class ClipboardServer {
  private readonly receiver = new ClipboardReceiver();

  constructor(
    private readonly deps: {
      /** The clipboard of the current source; undefined while nothing is streamed. */
      backend: () => ClipboardBackend | undefined;
      send: (wire: ClipboardWire) => void;
    },
  ) {}

  async onMessage(raw: ArrayBuffer | ClipboardWire) {
    const received = this.receiver.push(raw);
    if (!received || received.kind === 'invalid') return;
    if (received.kind === 'content') await this.write(received.id, received.content);
    else if (received.message.t === 'get') await this.read(received.message.id);
  }

  private currentBackend() {
    const backend = this.deps.backend();
    if (!backend) throw new Error('Nothing is being streamed yet.');
    return backend;
  }

  private async write(id: number, content: ClipboardContent) {
    try {
      await this.currentBackend().write(content);
      this.deps.send(encodeMessage({ id, t: 'ok' }));
    } catch (error) {
      this.deps.send(encodeMessage({ id, message: errorText(error), t: 'error' }));
    }
  }

  private async read(id: number) {
    let wires: ClipboardWire[];
    try {
      const content = await this.currentBackend().read();
      if (!content) {
        this.deps.send(encodeMessage({ id, t: 'empty' }));
        return;
      }
      wires = encodeContent(id, content);
    } catch (error) {
      this.deps.send(encodeMessage({ id, message: errorText(error), t: 'error' }));
      return;
    }
    for (const wire of wires) this.deps.send(wire);
  }
}

/** Long enough for 10 MB over a slow relayed link. */
const DEFAULT_TIMEOUT_MS = 60_000;

interface Waiting {
  reject: (error: Error) => void;
  resolve: (content: ClipboardContent | undefined) => void;
  timer: ReturnType<typeof setTimeout>;
}

/** The viewer's end of the clipboard channel: sends this device's clipboard, or fetches the other's. */
export class ClipboardClient {
  private readonly receiver = new ClipboardReceiver();
  private readonly waiting = new Map<number, Waiting>();
  private nextId = 1;

  constructor(private readonly deps: { send: (wire: ClipboardWire) => void; timeoutMs?: number }) {}

  /** Puts `content` on the clipboard of what is streamed; resolves once it is there. */
  async put(content: ClipboardContent): Promise<void> {
    if (content.bytes.length > CLIPBOARD_MAX_BYTES) {
      throw new Error(
        `Clipboard contents over ${CLIPBOARD_MAX_BYTES / 1024 / 1024} MB cannot be sent.`,
      );
    }
    const id = this.nextId++;
    const done = this.wait(id);
    for (const wire of encodeContent(id, content)) this.deps.send(wire);
    await done;
  }

  /** The clipboard of what is streamed; undefined when it holds nothing that can be sent. */
  get(): Promise<ClipboardContent | undefined> {
    const id = this.nextId++;
    const done = this.wait(id);
    this.deps.send(encodeMessage({ id, t: 'get' }));
    return done;
  }

  onMessage(raw: ArrayBuffer | ClipboardWire) {
    const received = this.receiver.push(raw);
    if (!received || received.kind === 'invalid') return;
    if (received.kind === 'content') {
      this.settle(received.id, (waiting) => waiting.resolve(received.content));
      return;
    }
    const { message } = received;
    if (message.t === 'ok' || message.t === 'empty') {
      this.settle(message.id, (waiting) => waiting.resolve(undefined));
    } else if (message.t === 'error') {
      this.settle(message.id, (waiting) => waiting.reject(new Error(message.message)));
    }
  }

  /** The session ended: whatever is pending fails. */
  close() {
    // A Map tolerates deleting the entry being visited.
    for (const id of this.waiting.keys()) {
      this.settle(id, (waiting) => waiting.reject(new Error('The stream ended.')));
    }
  }

  private wait(id: number) {
    return new Promise<ClipboardContent | undefined>((resolve, reject) => {
      const timer = setTimeout(
        () =>
          this.settle(id, (waiting) =>
            waiting.reject(new Error('The streamed device did not answer.')),
          ),
        this.deps.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      );
      this.waiting.set(id, { reject, resolve, timer });
    });
  }

  private settle(id: number, action: (waiting: Waiting) => void) {
    const waiting = this.waiting.get(id);
    if (!waiting) return;
    this.waiting.delete(id);
    clearTimeout(waiting.timer);
    action(waiting);
  }
}
