/**
 * Which model request of a Go turn is shown. A snapshot and the stream both
 * name requests, and neither says how the two compare. The order does: a
 * request that starts in the stream is newer than all that started there
 * before. One that a snapshot named, and whose start did not arrive yet, is
 * newer than whatever the gateway replays until it has replayed everything.
 */
export class LoopLlmCalls {
  #current?: string;
  #lastStarted?: string;
  /** Requests whose start arrived. */
  readonly #started = new Set<string>();
  /** Requests that were shown, and then another one. */
  readonly #left = new Set<string>();

  constructor(private readonly isReplaying: () => boolean = () => false) {}

  get current(): string | undefined {
    return this.#current;
  }

  /** The stream starts a request. False when that one is not to be shown. */
  start(llmCallId: string): boolean {
    if (this.#started.has(llmCallId)) return llmCallId === this.#current;
    const isAhead =
      this.#current !== undefined &&
      this.#current !== llmCallId &&
      !this.#started.has(this.#current);
    this.#started.add(llmCallId);
    this.#lastStarted = llmCallId;
    if (isAhead && this.isReplaying()) return false;
    this.#show(llmCallId);
    return true;
  }

  /** A snapshot names a request. False when a newer one is shown already. */
  see(llmCallId: string): boolean {
    if (llmCallId === this.#current) return true;
    if (this.#left.has(llmCallId)) return false;
    if (this.#started.has(llmCallId) && llmCallId !== this.#lastStarted) return false;
    this.#show(llmCallId);
    return true;
  }

  /** Whether a request came before the one that is shown. */
  isPast(llmCallId: string): boolean {
    return (
      llmCallId !== this.#current && (this.#left.has(llmCallId) || this.#started.has(llmCallId))
    );
  }

  #show(llmCallId: string) {
    if (this.#current !== undefined && this.#current !== llmCallId) this.#left.add(this.#current);
    this.#left.delete(llmCallId);
    this.#current = llmCallId;
  }
}
