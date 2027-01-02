import type { ViewerInput } from '@lobechat/electron-client-ipc/streaming';

/** A large image over a slow link is not waited for: the keyboard would seem dead. */
const MAX_HOLD_MS = 3000;

const META = new Set(['MetaLeft', 'MetaRight']);
/** A Windows PC pastes with Ctrl+V, and the viewer sends ⌘ there as Ctrl (keyMapping.ts). */
const CONTROL = new Set(['ControlLeft', 'ControlRight']);

interface PendingInput {
  cancelled?: boolean;
  input: ViewerInput;
  paste: boolean;
  prepare?: () => Promise<void>;
  ready?: Promise<boolean>;
}

/**
 * Input and clipboard travel on separate channels, so ⌘V pressed right after entering the stream
 * could overtake the clipboard being delivered and paste what was there before. A ⌘ shortcut waits
 * for that delivery, and everything after it waits behind it to keep its order. A paste snapshots
 * the clipboard immediately and only goes through on success. Overlapping pastes are refused:
 * another clipboard transfer could overtake the first paste on the separate input channel.
 */
export class PasteHold {
  private readonly metaDown = new Set<string>();
  /** The keys a shortcut is held with on the publisher's system: ⌘ on a Mac, Ctrl on a PC. */
  private shortcutKeys = META;
  private held?: PendingInput[];
  private pastePending = false;

  constructor(
    private readonly deps: {
      /** The clipboard delivery under way; it never rejects. */
      delivery: () => Promise<void> | undefined;
      onPasteTimeout?: () => void;
      onPasteBusy?: () => void;
      preparePaste?: () => (() => Promise<void>) | undefined;
      send: (input: ViewerInput) => void;
    },
  ) {}

  push(input: ViewerInput) {
    const shortcut = this.isShortcut(input);
    const paste = shortcut && input.t === 'key' && input.code === 'KeyV';
    const cancelled = paste && this.pastePending;
    if (cancelled) this.deps.onPasteBusy?.();
    const prepare = paste && !cancelled ? this.deps.preparePaste?.() : undefined;
    const delivery = !prepare && shortcut ? this.deps.delivery() : undefined;
    // Observe rejection now, including a paste waiting behind another delivery.
    const pending: PendingInput = {
      cancelled,
      input,
      paste,
      prepare,
      ready: delivery?.then(
        () => true,
        () => false,
      ),
    };
    if (paste && !cancelled && (prepare || delivery)) this.pastePending = true;
    if (input.t === 'key' && this.shortcutKeys.has(input.code)) {
      if (input.phase === 'down') this.metaDown.add(input.code);
      else this.metaDown.delete(input.code);
    }
    this.pushPrepared(pending);
  }

  private pushPrepared(pending: PendingInput) {
    if (pending.cancelled) return;
    if (this.held) {
      this.held.push(pending);
      return;
    }
    if (pending.prepare || pending.ready) {
      this.hold(pending);
      return;
    }
    this.deps.send(pending.input);
  }

  /** The publisher's platform, from its sources (`win32` for a PC; none from a Mac). */
  setRemotePlatform(platform: string | undefined) {
    const keys = platform === 'win32' ? CONTROL : META;
    if (keys === this.shortcutKeys) return;
    this.shortcutKeys = keys;
    this.metaDown.clear();
  }

  /** The session ended: what is held goes nowhere. */
  close() {
    this.held = undefined;
    this.metaDown.clear();
    this.pastePending = false;
  }

  private isShortcut(input: ViewerInput) {
    return (
      input.t === 'key' &&
      input.phase === 'down' &&
      this.metaDown.size > 0 &&
      !this.shortcutKeys.has(input.code)
    );
  }

  private hold(pending: PendingInput) {
    const queue: PendingInput[] = [];
    this.held = queue;
    const { promise: tooLong, resolve } = Promise.withResolvers<false>();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      resolve(false);
    }, MAX_HOLD_MS);
    const delivery = pending.prepare
      ? pending.prepare().then(
          () => true,
          () => false,
        )
      : pending.ready!;
    void Promise.race([delivery, tooLong]).then((ready) => {
      clearTimeout(timer);
      if (this.held !== queue) return;
      this.held = undefined;
      if (ready || !pending.paste) this.deps.send(pending.input);
      else if (timedOut) this.deps.onPasteTimeout?.();
      if (pending.paste) this.pastePending = false;
      for (const item of queue) this.pushPrepared(item);
    });
  }
}
