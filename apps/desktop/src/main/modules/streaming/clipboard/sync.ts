import {
  CLIPBOARD_MAX_BYTES,
  type ClipboardContent,
  type ClipboardWire,
  encodeContent,
  encodeMessage,
} from './transfer';

/** How often the streamed Mac looks for something newly copied; only a counter is read each time. */
const POLL_MS = 250;

/** A Mac's clipboard as sync uses it. */
export interface SyncPasteboard {
  /** Grows with every change, whoever made it. */
  changeCount: () => number;
  /** Undefined when it holds nothing that may be passed on without anyone asking. */
  read: () => ClipboardContent | undefined;
  /** False when macOS would ask the user about every read. */
  readsSilently: () => boolean;
  write: (content: ClipboardContent) => void;
}

/** Tells what was copied on a clipboard since the last look, never what sync itself put there. */
class CopyTracker {
  private seen?: number;

  constructor(private readonly pasteboard: SyncPasteboard) {}

  skipCurrent() {
    this.seen = this.pasteboard.changeCount();
  }

  /** Offers the current contents again, e.g. after they could not be delivered. */
  forget() {
    this.seen = undefined;
  }

  take(): ClipboardContent | undefined {
    const count = this.pasteboard.changeCount();
    if (count === this.seen) return undefined;
    this.seen = count;
    return this.pasteboard.read();
  }

  write(content: ClipboardContent) {
    this.pasteboard.write(content);
    this.skipCurrent();
  }
}

const isTooLarge = (content: ClipboardContent) => content.bytes.length > CLIPBOARD_MAX_BYTES;

/**
 * The streamed Mac's half of clipboard sync: while the viewer is in the stream, what is copied here
 * goes to it. What was copied before, or while nobody was in the stream, stays here.
 */
export class PublisherClipboardSync {
  private readonly copies: CopyTracker;
  private nextId = 1;
  private timer?: ReturnType<typeof setInterval>;

  constructor(
    private readonly deps: {
      /** Whether the viewer is being shown this Mac's desktop, the only source that is synced. */
      allowed: () => boolean;
      pasteboard: SyncPasteboard;
      send: (wire: ClipboardWire) => void;
    },
  ) {
    this.copies = new CopyTracker(deps.pasteboard);
  }

  setActive(active: boolean) {
    if (!active) {
      // Something copied right before leaving is what the viewer left with.
      if (this.timer) this.check();
      this.close();
      return;
    }
    if (!this.deps.pasteboard.readsSilently()) {
      throw new Error('macOS does not let LobeHub read the clipboard of the streamed Mac.');
    }
    if (this.timer) return;
    this.copies.skipCurrent();
    this.timer = setInterval(() => this.check(), POLL_MS);
  }

  /** Puts what the viewer copied on this Mac's clipboard. */
  write(content: ClipboardContent) {
    if (!this.deps.allowed()) throw new Error('Only the clipboard of a desktop is synced.');
    this.copies.write(content);
  }

  close() {
    clearInterval(this.timer);
    this.timer = undefined;
  }

  private check() {
    if (!this.deps.allowed()) {
      this.copies.skipCurrent();
      return;
    }
    const content = this.copies.take();
    if (!content) return;
    const id = this.nextId++;
    if (isTooLarge(content)) {
      this.deps.send(encodeMessage({ id, t: 'too-large' }));
      return;
    }
    for (const wire of encodeContent(id, content, { sync: true })) this.deps.send(wire);
  }
}

export type ClipboardSyncFailure = 'failed' | 'outdated' | 'too-large';

/** The streamed Mac did not answer: it runs a version without clipboard sync. */
export class ClipboardSyncOutdatedError extends Error {}

/**
 * The viewer's half of clipboard sync. Entering the stream brings along what was copied on this Mac;
 * while in it, what is copied there arrives here.
 */
export class ViewerClipboardSync {
  /** The delivery under way, for a paste that must not overtake it. */
  delivery?: Promise<void>;

  private active = false;
  private readonly copies: CopyTracker;
  /** This Mac's change count when the viewer left the stream; undefined while in it. */
  private countOnLeaving?: number;
  private readonly reported = new Set<ClipboardSyncFailure>();

  constructor(
    private readonly deps: {
      client: {
        put: (content: ClipboardContent, options: { sync: boolean }) => Promise<void>;
        setSync: (active: boolean) => Promise<void>;
      };
      onFailed: (reason: ClipboardSyncFailure, message?: string) => void;
      pasteboard: SyncPasteboard;
    },
  ) {
    this.copies = new CopyTracker(deps.pasteboard);
  }

  /** Whether the viewer is in the stream, with sync switched on. */
  setActive(active: boolean) {
    if (active === this.active) return;
    this.active = active;
    if (!active) {
      this.countOnLeaving = this.deps.pasteboard.changeCount();
      this.deps.client.setSync(false).catch(() => {});
      return;
    }
    this.countOnLeaving = undefined;
    this.deps.client.setSync(true).catch((error: Error) => {
      if (error instanceof ClipboardSyncOutdatedError) this.reportOnce('outdated');
      else this.reportOnce('failed', error.message);
    });
    this.deliverCopied();
  }

  /** Something copied on the streamed Mac. */
  receive(content: ClipboardContent) {
    // It may land after the viewer left; what was copied here since then is newer.
    const { countOnLeaving } = this;
    if (countOnLeaving !== undefined && countOnLeaving !== this.deps.pasteboard.changeCount())
      return;
    try {
      this.copies.write(content);
    } catch (error) {
      this.deps.onFailed('failed', (error as Error).message);
    }
    if (countOnLeaving !== undefined) this.countOnLeaving = this.deps.pasteboard.changeCount();
  }

  receiveTooLarge() {
    this.deps.onFailed('too-large');
  }

  private deliverCopied() {
    if (!this.deps.pasteboard.readsSilently()) {
      this.reportOnce('failed', 'macOS does not let LobeHub read the clipboard of this Mac.');
      return;
    }
    const content = this.copies.take();
    if (!content) return;
    if (isTooLarge(content)) {
      this.deps.onFailed('too-large');
      return;
    }
    const delivery = this.deps.client
      .put(content, { sync: true })
      .catch((error: Error) => {
        this.copies.forget();
        this.reportOnce('failed', error.message);
      })
      .finally(() => {
        if (this.delivery === delivery) this.delivery = undefined;
      });
    this.delivery = delivery;
  }

  /** Each entry into the stream tries again, so a lasting failure is told once. */
  private reportOnce(reason: ClipboardSyncFailure, message?: string) {
    if (this.reported.has(reason)) return;
    this.reported.add(reason);
    this.deps.onFailed(reason, message);
  }
}
