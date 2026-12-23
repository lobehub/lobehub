import { ClipboardSyncOutdatedError, type PublisherClipboardSync } from './sync';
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
 * source being streamed, and sends that clipboard back when asked. Nothing moves on its own unless
 * the viewer switched sync on.
 */
export class ClipboardServer {
  private readonly receiver = new ClipboardReceiver();

  constructor(
    private readonly deps: {
      /** The clipboard of the current source; undefined while nothing is streamed. */
      backend: () => ClipboardBackend | undefined;
      send: (wire: ClipboardWire) => void;
      sync?: PublisherClipboardSync;
    },
  ) {}

  close() {
    this.deps.sync?.close();
  }

  async onMessage(raw: ArrayBuffer | ClipboardWire) {
    const received = this.receiver.push(raw);
    if (!received || received.kind === 'invalid') return;
    if (received.kind === 'content')
      await this.write(received.id, received.content, received.visit !== undefined);
    else if (received.message.t === 'get') await this.read(received.message.id);
    else if (received.message.t === 'sync')
      this.switchSync(received.message.id, received.message.active, received.message.visit);
  }

  private switchSync(id: number, active: boolean, visit: number) {
    const { send, sync } = this.deps;
    if (!sync) return;
    try {
      sync.setActive(active, visit);
      send(encodeMessage({ id, t: 'ok' }));
    } catch (error) {
      send(encodeMessage({ id, message: errorText(error), t: 'error' }));
    }
  }

  private currentBackend() {
    const backend = this.deps.backend();
    if (!backend) throw new Error('Nothing is being streamed yet.');
    return backend;
  }

  private async write(id: number, content: ClipboardContent, bySync: boolean) {
    try {
      if (bySync && this.deps.sync) this.deps.sync.write(content);
      else await this.currentBackend().write(content);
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
/** Beginning a visit is a message each way; a Mac that knows sync answers at once. */
const SYNC_TIMEOUT_MS = 10_000;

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

  constructor(
    private readonly deps: {
      /** Something the streamed Mac says was copied there during `visit`; undefined: too large. */
      onSynced?: (content: ClipboardContent | undefined, visit: number) => void;
      send: (wire: ClipboardWire) => void;
      timeoutMs?: number;
    },
  ) {}

  /** Puts `content` on the clipboard of what is streamed; resolves once it is there. */
  async put(content: ClipboardContent, options?: { visit: number }): Promise<void> {
    if (content.bytes.length > CLIPBOARD_MAX_BYTES) {
      throw new Error(
        `Clipboard contents over ${CLIPBOARD_MAX_BYTES / 1024 / 1024} MB cannot be sent.`,
      );
    }
    const id = this.nextId++;
    const done = this.wait(id);
    for (const wire of encodeContent(id, content, options)) this.deps.send(wire);
    await done;
  }

  /**
   * Asks the streamed Mac to send what is copied there during `visit`, or to stop. Once stopping
   * resolves, everything it sent for that visit has arrived.
   */
  async setSync(active: boolean, visit: number): Promise<void> {
    const id = this.nextId++;
    // The answer to stopping comes behind the last contents, which may take a while.
    const done = active
      ? this.wait(id, {
          error: new ClipboardSyncOutdatedError('The streamed Mac does not sync its clipboard.'),
          ms: SYNC_TIMEOUT_MS,
        })
      : this.wait(id);
    this.deps.send(encodeMessage({ active, id, t: 'sync', visit }));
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
      if (received.visit !== undefined) this.deps.onSynced?.(received.content, received.visit);
      else this.settle(received.id, (waiting) => waiting.resolve(received.content));
      return;
    }
    const { message } = received;
    if (message.t === 'ok' || message.t === 'empty') {
      this.settle(message.id, (waiting) => waiting.resolve(undefined));
    } else if (message.t === 'error') {
      this.settle(message.id, (waiting) => waiting.reject(new Error(message.message)));
    } else if (message.t === 'too-large') {
      this.deps.onSynced?.(undefined, message.visit);
    }
  }

  /** The session ended: whatever is pending fails. */
  close() {
    // A Map tolerates deleting the entry being visited.
    for (const id of this.waiting.keys()) {
      this.settle(id, (waiting) => waiting.reject(new Error('The stream ended.')));
    }
  }

  private wait(
    id: number,
    timeout = {
      error: new Error('The streamed device did not answer.'),
      ms: this.deps.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    },
  ) {
    return new Promise<ClipboardContent | undefined>((resolve, reject) => {
      const timer = setTimeout(
        () => this.settle(id, (waiting) => waiting.reject(timeout.error)),
        timeout.ms,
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
