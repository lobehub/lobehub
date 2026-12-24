/**
 * Which model request of a Go turn is shown. A snapshot and the stream both
 * name requests, and neither says how the two compare. The order does: a
 * request that starts in the stream is newer than all that started there
 * before. One that a snapshot named, and whose start did not arrive yet, is
 * newer than whatever the gateway replays until it has replayed everything.
 */
export class LoopAttempts {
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
  start(attempt: string): boolean {
    if (this.#started.has(attempt)) return attempt === this.#current;
    const isAhead =
      this.#current !== undefined && this.#current !== attempt && !this.#started.has(this.#current);
    this.#started.add(attempt);
    this.#lastStarted = attempt;
    if (isAhead && this.isReplaying()) return false;
    this.#show(attempt);
    return true;
  }

  /** A snapshot names a request. False when a newer one is shown already. */
  see(attempt: string): boolean {
    if (attempt === this.#current) return true;
    if (this.#left.has(attempt)) return false;
    if (this.#started.has(attempt) && attempt !== this.#lastStarted) return false;
    this.#show(attempt);
    return true;
  }

  /** Whether a request came before the one that is shown. */
  isPast(attempt: string): boolean {
    return attempt !== this.#current && (this.#left.has(attempt) || this.#started.has(attempt));
  }

  #show(attempt: string) {
    if (this.#current !== undefined && this.#current !== attempt) this.#left.add(this.#current);
    this.#left.delete(attempt);
    this.#current = attempt;
  }
}
