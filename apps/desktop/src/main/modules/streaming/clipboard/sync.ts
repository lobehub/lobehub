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
  private visit = 0;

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

  setActive(active: boolean, visit: number) {
    if (!active) {
      // Something copied right before leaving is what the viewer left with.
      if (this.timer) this.check();
      this.close();
      return;
    }
    if (!this.deps.pasteboard.readsSilently()) {
      throw new Error('macOS does not let LobeHub read the clipboard of the streamed Mac.');
    }
    this.visit = visit;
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
      this.deps.send(encodeMessage({ id, t: 'too-large', visit: this.visit }));
      return;
    }
    for (const wire of encodeContent(id, content, { visit: this.visit })) this.deps.send(wire);
  }
}

export type ClipboardSyncFailure = 'failed' | 'outdated' | 'too-large';

/** The streamed Mac did not answer: it runs a version without clipboard sync. */
export class ClipboardSyncOutdatedError extends Error {}

/**
 * The viewer's half of clipboard sync. Entering the stream brings along what was copied on this Mac;
 * while in it, what is copied there arrives here.
 *
 * The streamed Mac decides what it sends, so each time in the stream is a numbered visit, and only
 * contents of a visit that began here, with nothing newer copied here since, are written.
 */
export class ViewerClipboardSync {
  /** The delivery under way, for a paste that must not overtake it. */
  delivery?: Promise<void>;

  private active = false;
  private readonly copies: CopyTracker;
  /** This Mac's change count when the viewer last left the stream. */
  private countOnLeaving?: number;
  /** Last local contents already delivered, or received from the streamed Mac. */
  private localCount?: number;
  /** The earliest visit whose contents may still arrive; past `visit` when none may. */
  private oldestExpected = 1;
  private readonly reported = new Set<ClipboardSyncFailure>();
  /** The current or latest visit; 0 before the first. */
  private visit = 0;

  constructor(
    private readonly deps: {
      client: {
        put: (content: ClipboardContent, options: { visit: number }) => Promise<void>;
        setSync: (active: boolean, visit: number) => Promise<void>;
      };
      onFailed: (reason: ClipboardSyncFailure, message?: string) => void;
      pasteboard: SyncPasteboard;
      /** An explicit paste also takes temporary contents used by dictation tools. */
      readForPaste: () => ClipboardContent | undefined;
    },
  ) {
    this.copies = new CopyTracker(deps.pasteboard);
  }

  /** Snapshot at ⌘V, before a dictation tool restores the local clipboard. */
  preparePaste(): (() => Promise<void>) | undefined {
    if (!this.active) return undefined;
    const count = this.deps.pasteboard.changeCount();
    // Remote ⌘C→⌘V must use the remote clipboard even before its next sync poll reaches us.
    if (count === this.localCount) return undefined;
    try {
      if (!this.deps.pasteboard.readsSilently()) {
        throw new Error('macOS does not let LobeHub read the clipboard of this Mac.');
      }
      const content = this.deps.readForPaste();
      if (!content) return undefined;
      if (isTooLarge(content)) {
        this.deps.onFailed('too-large');
        return () => Promise.reject(new Error('Clipboard contents are too large to paste.'));
      }
      this.copies.skipCurrent();
      this.localCount = count;
      const { visit } = this;
      return () =>
        this.deps.client.put(content, { visit }).catch((error: Error) => {
          this.copies.forget();
          if (this.localCount === count) this.localCount = undefined;
          this.deps.onFailed('failed', error.message);
          throw error;
        });
    } catch (error) {
      this.deps.onFailed('failed', (error as Error).message);
      return () => Promise.reject(error);
    }
  }

  /** Whether the viewer is in the stream, with sync switched on. */
  setActive(active: boolean) {
    if (active === this.active) return;
    this.active = active;
    if (!active) {
      this.countOnLeaving = this.deps.pasteboard.changeCount();
      const { visit } = this;
      const finish = () => {
        if (visit === this.visit) this.oldestExpected = visit + 1;
      };
      this.deps.client.setSync(false, visit).then(finish, finish);
      return;
    }
    this.visit++;
    // Copied here while away: newer than anything still on its way from an earlier visit.
    if (this.copiedSinceLeaving()) this.oldestExpected = this.visit;
    this.deps.client.setSync(true, this.visit).catch((error: Error) => {
      if (error instanceof ClipboardSyncOutdatedError) this.reportOnce('outdated');
      else this.reportOnce('failed', error.message);
    });
    this.deliverCopied();
  }

  /** Something copied on the streamed Mac during `visit`; undefined: it was too large to send. */
  receive(content: ClipboardContent | undefined, visit: number) {
    if (visit < this.oldestExpected || visit > this.visit) return;
    if (!this.active && this.copiedSinceLeaving()) return;
    if (!content) {
      this.deps.onFailed('too-large');
      return;
    }
    try {
      this.copies.write(content);
      this.localCount = this.deps.pasteboard.changeCount();
    } catch (error) {
      this.deps.onFailed('failed', (error as Error).message);
    }
    if (!this.active) this.countOnLeaving = this.deps.pasteboard.changeCount();
  }

  private copiedSinceLeaving() {
    return this.countOnLeaving !== this.deps.pasteboard.changeCount();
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
    const count = this.deps.pasteboard.changeCount();
    this.localCount = count;
    const delivery = this.deps.client
      .put(content, { visit: this.visit })
      .catch((error: Error) => {
        this.copies.forget();
        if (this.localCount === count) this.localCount = undefined;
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
