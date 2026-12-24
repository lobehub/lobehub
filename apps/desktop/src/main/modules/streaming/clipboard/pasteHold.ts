import type { ViewerInput } from '@lobechat/electron-client-ipc/streaming';

/** A large image over a slow link is not waited for: the keyboard would seem dead. */
const MAX_HOLD_MS = 3000;

const isMeta = (code: string) => code === 'MetaLeft' || code === 'MetaRight';

/**
 * Input and clipboard travel on separate channels, so ⌘V pressed right after entering the stream
 * could overtake the clipboard being delivered and paste what was there before. A ⌘ shortcut waits
 * for that delivery, and everything after it waits behind it to keep its order.
 */
export class PasteHold {
  private readonly metaDown = new Set<string>();
  private held?: ViewerInput[];

  constructor(
    private readonly deps: {
      /** The clipboard delivery under way; it never rejects. */
      delivery: () => Promise<void> | undefined;
      send: (input: ViewerInput) => void;
    },
  ) {}

  push(input: ViewerInput) {
    if (this.held) {
      this.held.push(input);
      return;
    }
    if (this.isShortcut(input)) {
      const delivery = this.deps.delivery();
      if (delivery) {
        this.hold(input, delivery);
        return;
      }
    }
    this.deliver(input);
  }

  /** The session ended: what is held goes nowhere. */
  close() {
    this.held = undefined;
  }

  private isShortcut(input: ViewerInput) {
    return (
      input.t === 'key' && input.phase === 'down' && this.metaDown.size > 0 && !isMeta(input.code)
    );
  }

  private hold(input: ViewerInput, delivery: Promise<void>) {
    this.held = [input];
    const { promise: tooLong, resolve } = Promise.withResolvers<void>();
    const timer = setTimeout(resolve, MAX_HOLD_MS);
    void Promise.race([delivery, tooLong]).then(() => {
      clearTimeout(timer);
      const held = this.held ?? [];
      this.held = undefined;
      for (const item of held) this.deliver(item);
    });
  }

  private deliver(input: ViewerInput) {
    if (input.t === 'key' && isMeta(input.code)) {
      if (input.phase === 'down') this.metaDown.add(input.code);
      else this.metaDown.delete(input.code);
    }
    this.deps.send(input);
  }
}
